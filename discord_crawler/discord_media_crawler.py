#!/usr/bin/env python3
"""
디스코드 이미지 / GIF 크롤러 (Selenium, 봇 토큰 불필요)

실제 크롬 브라우저로 디스코드 웹(discord.com)을 열고, 채널 메시지 목록을
맨 위(가장 오래된 메시지)까지 자동으로 스크롤하면서 화면에 렌더링된
이미지·GIF 주소를 모아 원본 화질로 내려받는다.

  - 처음 한 번만 브라우저 창에서 직접 로그인하면, 로그인 상태가
    --profile 폴더에 저장되어 다음부터는 자동으로 진행된다.
  - 서버 URL을 주면 사이드바 순서대로 모든 채널을 돌면서
      서버이름/01_카테고리/01_채널/images|gifs ...
    처럼 폴더를 만들어 정리한다. (스레드·포럼 게시글은 채널 폴더 안에 날짜별로)
  - 이미 받은 파일은 manifest.jsonl 에 기록되어 다시 실행해도 건너뛰고,
    채널 순서/이름이 바뀌었으면 기존 파일을 새 폴더로 옮긴다.

사용 예:
  python discord_media_crawler.py https://discord.com/channels/111          # 서버 전체
  python discord_media_crawler.py https://discord.com/channels/111/222      # 채널 하나
  python discord_media_crawler.py --headless https://discord.com/channels/111
"""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import sys
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Callable, Iterable
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import requests
from selenium import webdriver
from selenium.common.exceptions import (JavascriptException, StaleElementReferenceException,
                                        WebDriverException)
from selenium.webdriver.chrome.service import Service

DISCORD_BASE = "https://discord.com"
CHANNEL_URL_RE = re.compile(r"/channels/(@me|\d+)(?:/(\d+))?/?$")

DISCORD_MEDIA_HOSTS = {
    "cdn.discordapp.com",
    "media.discordapp.net",
    "images-ext-1.discordapp.net",
    "images-ext-2.discordapp.net",
}
# 아바타, 이모지, 스티커, 서버 아이콘 등은 "게시된 이미지"가 아니므로 제외
EXCLUDED_PATH_PREFIXES = (
    "/avatars/", "/guilds/", "/emojis/", "/stickers/", "/icons/", "/banners/",
    "/role-icons/", "/app-icons/", "/app-assets/", "/splashes/",
    "/avatar-decoration-presets/", "/clan-badges/", "/discovery-splashes/",
    "/assets/", "/badge-icons/",
)
# 첨부파일 URL 서명(ex/is/hm)은 유지하고, 리사이즈 파라미터만 제거해서 원본을 받는다
RESIZE_PARAMS = {"width", "height", "format", "quality", "animated", "size"}

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".avif", ".tif", ".tiff", ".heic", ".jfif"}
GIF_EXTS = {".gif"}
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".mkv"}

# 폴더 구조
NO_CATEGORY_DIR = "00_카테고리 없음"
THREADS_DIR = "스레드"
OTHER_DIR = "기타"
INDEX_FILE = "_채널목록.txt"
NAME_TOKEN = "<<name>>"          # 채널 페이지를 열어본 뒤 이름으로 바뀌는 자리표시자
FOLDER_NAME_LIMIT = 50           # 윈도우 경로 길이(260자) 제한을 고려
WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                    *(f"LPT{i}" for i in range(1, 10))}


def channel_url(guild_id: str, channel_id: str | None = None) -> str:
    return f"{DISCORD_BASE}/channels/{guild_id}" + (f"/{channel_id}" if channel_id else "")


# --------------------------------------------------------------------------
# URL 분류 / 정규화
# --------------------------------------------------------------------------

@dataclass
class MediaItem:
    key: str                    # 중복 제거용 키
    kind: str                   # images | gifs | embeds | videos
    candidates: list[str]       # 순서대로 시도할 다운로드 URL
    filename: str
    channel_id: str
    guild_id: str
    message_id: str | None = None
    timestamp: str | None = None
    source_url: str | None = None
    folder: str = ""            # 저장 폴더 (out 기준 상대경로)


def _ext_of(path: str) -> str:
    return os.path.splitext(unquote(path).lower())[1]


def _strip_resize(query: str) -> str:
    kept = [(k, v) for k, v in parse_qsl(query, keep_blank_values=True)
            if k not in RESIZE_PARAMS and k != ""]
    return urlencode(kept)


def decode_external(path: str) -> str | None:
    """
    /external/<서명>/[%3F쿼리/]https/host/path  ->  https://host/path?쿼리
    (디스코드가 외부 이미지를 프록시할 때 쓰는 URL 형식)
    """
    parts = path.split("/")
    # ['', 'external', sig, ...]
    if len(parts) < 5 or parts[1] != "external":
        return None
    rest = parts[3:]
    query = ""
    if rest and rest[0].lower().startswith("%3f"):
        query = unquote(rest[0])[1:]
        rest = rest[1:]
    if len(rest) < 2 or rest[0] not in ("http", "https"):
        return None
    url = f"{rest[0]}://" + "/".join(rest[1:])
    if query:
        url += "?" + query
    return url


TENOR_PATH_RE = re.compile(r"^/([A-Za-z0-9_-]+?)(AAA[A-Za-z0-9_-]{2})/([^/]+)$")
GIF_SERVICE_HOSTS = ("tenor.com", "giphy.com", "klipy.com", "gfycat.com")
MIN_EMBED_PX = 64  # 이보다 작게 표시되는 임베드 이미지(작성자 아이콘 등)는 무시


def gif_service_key(original: str) -> str | None:
    """같은 Tenor/Giphy GIF의 mp4/png/gif 변형을 하나로 묶기 위한 키."""
    u = urlsplit(original)
    host = u.netloc.lower()
    if host.endswith("tenor.com"):
        m = TENOR_PATH_RE.match(u.path)
        if m:
            return "tenor:" + m.group(1)
    if host.endswith("giphy.com"):
        segs = [x for x in u.path.split("/") if x]
        if len(segs) >= 2:
            return "giphy:" + segs[-2]
    return None


def gif_variants(original: str) -> list[str]:
    """Tenor/Giphy 의 mp4(gifv)·미리보기 주소를 실제 .gif 원본 주소로 바꿔본다."""
    u = urlsplit(original)
    host = u.netloc.lower()
    if host == "media.tenor.com":
        # https://media.tenor.com/<id>AAAPo/<name>.mp4  ->  https://media.tenor.com/<id>AAAAC/<name>.gif
        m = TENOR_PATH_RE.match(u.path)
        if m:
            stem = os.path.splitext(m.group(3))[0]
            return [f"https://media.tenor.com/{m.group(1)}AAAAC/{stem}.gif"]
    elif host.endswith("giphy.com"):
        segs = u.path.rsplit("/", 1)
        if len(segs) == 2:
            return [urlunsplit(("https", host, segs[0] + "/giphy.gif", "", ""))]
    elif _ext_of(u.path) in GIF_EXTS:
        return [original]
    return []


def safe_name(name: str, limit: int = 120) -> str:
    name = unquote(name)
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(" .")
    if not name:
        name = "file"
    stem, ext = os.path.splitext(name)
    if len(name) > limit:
        name = (stem[: limit - len(ext)] + ext).strip(" .")
    if stem.upper() in WINDOWS_RESERVED:
        name = "_" + name
    return name


def folder_name(name: str) -> str:
    name = re.sub(r"\s+", " ", name or "").strip()
    return safe_name(name, FOLDER_NAME_LIMIT) if name else ""


def classify(raw_url: str, tag: str, guild_id: str, channel_id: str,
             include_embeds: bool = True, include_videos: bool = False,
             shown_px: int = 0) -> MediaItem | None:
    """DOM에서 얻은 URL 하나를 다운로드 대상(MediaItem)으로 변환. 대상이 아니면 None."""
    if not raw_url or raw_url.startswith(("data:", "blob:")):
        return None
    u = urlsplit(raw_url)
    host = u.netloc.lower()
    path = u.path

    if host not in DISCORD_MEDIA_HOSTS:
        return None
    if path.startswith(EXCLUDED_PATH_PREFIXES):
        return None

    # 1) 사용자가 업로드한 첨부파일
    m = re.match(r"^/(ephemeral-)?attachments/(\d+)/(\d+)/([^/]+)$", path)
    if m:
        att_id, fname = m.group(3), m.group(4)
        ext = _ext_of(fname)
        if ext in GIF_EXTS:
            kind = "gifs"
        elif ext in IMAGE_EXTS:
            kind = "images"
        elif ext in VIDEO_EXTS:
            if not include_videos:
                return None
            kind = "videos"
        else:
            return None  # pdf, zip 등은 무시
        # 원본은 cdn.discordapp.com, 서명 파라미터만 유지
        clean = urlunsplit(("https", "cdn.discordapp.com", path, _strip_resize(u.query), ""))
        return MediaItem(
            key=f"att:{att_id}",
            kind=kind,
            candidates=[clean, urlunsplit(("https", host, path, u.query, ""))],
            filename=f"{att_id}_{safe_name(fname)}",
            guild_id=guild_id, channel_id=channel_id,
        )

    # 2) 외부 이미지/GIF (링크 미리보기, Tenor/Giphy GIF 등) - 디스코드 프록시 경유
    if path.startswith("/external/"):
        original = decode_external(path) or raw_url
        ou = urlsplit(original)
        ext = _ext_of(ou.path)
        ohost = ou.netloc.lower()
        proxied = urlunsplit(("https", host, path, _strip_resize(u.query), ""))
        svc_key = gif_service_key(original)
        is_gif_service = any(ohost == h or ohost.endswith("." + h) for h in GIF_SERVICE_HOSTS)

        if svc_key or is_gif_service or ext in GIF_EXTS or tag == "gifv":
            kind = "gifs"
            candidates = list(dict.fromkeys(gif_variants(original) + [proxied]))
        elif ext in VIDEO_EXTS:
            if not include_videos:
                return None
            kind, candidates = "videos", [proxied]
        else:
            if not include_embeds or 0 < shown_px < MIN_EMBED_PX:
                return None
            kind, candidates = "embeds", [proxied]

        digest = hashlib.sha1((svc_key or original.split("?")[0]).encode()).hexdigest()[:10]
        base = safe_name(os.path.basename(ou.path) or "embed")
        return MediaItem(
            key=svc_key or f"ext:{digest}",
            kind=kind,
            candidates=candidates,
            filename=f"{digest}_{base}",
            guild_id=guild_id, channel_id=channel_id,
            source_url=original,
        )

    return None


# --------------------------------------------------------------------------
# 서버 채널 구조 -> 폴더 구조
# --------------------------------------------------------------------------

@dataclass
class Place:
    """크롤링할 채널 하나와 그 채널의 저장 폴더."""
    guild_id: str
    channel_id: str
    folder: str                 # out 기준 상대경로 ('/' 구분). NAME_TOKEN 이 있으면 나중에 채움
    kind: str = "channel"       # channel | thread | voice | post
    skip: str | None = None     # 건너뛸 이유


@dataclass
class GuildLayout:
    guild_id: str
    name: str
    folder: str
    places: list[Place]

    def find(self, channel_id: str) -> Place | None:
        return next((p for p in self.places if p.channel_id == channel_id), None)


def snowflake_date(sid: str) -> str:
    """디스코드 ID(스노우플레이크)에 들어 있는 생성 날짜."""
    try:
        return datetime.fromtimestamp(((int(sid) >> 22) + 1420070400000) / 1000).strftime("%Y-%m-%d")
    except (ValueError, OverflowError, OSError):
        return "0000-00-00"


def clean_label(text: str) -> str:
    """'일반 (텍스트 채널)' -> '일반'"""
    text = re.sub(r"\s+", " ", text or "").strip()
    return re.sub(r"\s*\([^()]*\)\s*$", "", text).strip() or text


VOICE_LABEL_RE = re.compile(r"\(([^()]*)\)\s*$")


def is_voice_label(label: str) -> bool:
    m = VOICE_LABEL_RE.search(label or "")
    return bool(m and re.search(r"음성|스테이지|voice|stage", m.group(1), re.I))


def title_name(title: str) -> str:
    """브라우저 탭 제목에서 채널/DM 이름 추출. 예) 'Discord | #일반 | 서버' -> '일반'"""
    t = re.sub(r"^\(\d+\)\s*|^[•●]\s*", "", title or "").strip()
    parts = [p.strip() for p in re.split(r"\s+[|\-–]\s+", t) if p.strip()]
    parts = [p for p in parts if p.lower() != "discord"]
    return parts[0].lstrip("#@").strip() if parts else ""


def merge_ordered(order: list[str], info: dict[str, dict], batch: list) -> None:
    """
    사이드바는 화면에 보이는 부분만 그려지므로 여러 번에 나눠 읽는다.
    새로 보인 항목을 이미 아는 항목 사이 올바른 위치에 끼워 넣어 사이드바 순서를 유지.
    """
    known = [row[1] for row in batch if row[1] in info]
    pos = order.index(known[0]) if known else len(order)
    for typ, sid, name, label in batch:
        if sid in info:
            pos = order.index(sid) + 1
            if name and not info[sid]["name"]:
                info[sid]["name"] = name
        else:
            order.insert(pos, sid)
            info[sid] = {"type": typ, "name": name, "label": label}
            pos += 1


def build_layout(guild_id: str, server_name: str, order: list[str], info: dict[str, dict],
                 include_voice: bool = False) -> GuildLayout:
    root = folder_name(server_name) or guild_id
    groups: list[dict] = []          # [{id, name, channels:[{id, name, label, threads:[...]}]}]
    current: dict | None = None
    last_channel: dict | None = None
    for sid in order:
        it = info[sid]
        name = it["name"] or clean_label(it["label"])
        if it["type"] == "category":
            current = {"id": sid, "name": name, "channels": []}
            groups.append(current)
            last_channel = None
        elif it["type"] == "thread" and last_channel is not None:
            last_channel["threads"].append({"id": sid, "name": name})
        else:
            if current is None:
                current = {"id": None, "name": None, "channels": []}
                groups.append(current)
            last_channel = {"id": sid, "name": name, "label": it["label"], "threads": []}
            current["channels"].append(last_channel)

    places: list[Place] = []
    cat_w = max(2, len(str(sum(1 for g in groups if g["id"] is not None))))
    cat_no = 0
    for g in groups:
        if g["id"] is None:
            gdir = f"{root}/{NO_CATEGORY_DIR}"
        else:
            cat_no += 1
            gdir = f"{root}/{cat_no:0{cat_w}d}_{folder_name(g['name']) or g['id']}"
        ch_w = max(2, len(str(len(g["channels"]))))
        for i, ch in enumerate(g["channels"], 1):
            cdir = f"{gdir}/{i:0{ch_w}d}_{folder_name(ch['name']) or ch['id']}"
            voice = is_voice_label(ch["label"])
            places.append(Place(guild_id, ch["id"], cdir, "voice" if voice else "channel",
                                "음성/스테이지 채널" if voice and not include_voice else None))
            for th in ch["threads"]:
                tname = folder_name(th["name"]) or NAME_TOKEN
                places.append(Place(guild_id, th["id"],
                                    f"{cdir}/{THREADS_DIR}/{snowflake_date(th['id'])}_{tname}", "thread"))
    return GuildLayout(guild_id, server_name, root, places)


def post_places(forum: Place, posts: list[tuple[str, str]]) -> list[Place]:
    """포럼 게시글 -> 포럼 채널 폴더 안의 '날짜_제목' 폴더"""
    out, used = [], set()
    for pid, title in posts:
        base = f"{snowflake_date(pid)}_{folder_name(title) or NAME_TOKEN}"
        if base in used:
            base += f"_{pid[-5:]}"
        used.add(base)
        out.append(Place(forum.guild_id, pid, f"{forum.folder}/{base}", "post"))
    return out


# --------------------------------------------------------------------------
# 브라우저 쪽 JavaScript
# --------------------------------------------------------------------------

JS_COLLECT = r"""
const out = [];
document.querySelectorAll('li[id^="chat-messages-"]').forEach(li => {
  const msgId = li.id.split('-').pop();
  const t = li.querySelector('time[datetime]');
  const ts = t ? t.getAttribute('datetime') : null;
  const push = (url, tag, el) => {
    if (!url) return;
    const px = el ? Math.max(el.clientWidth || 0, el.clientHeight || 0) : 0;
    out.push([url, tag, msgId, ts, px]);
  };
  li.querySelectorAll('a[href]').forEach(a => push(a.href, 'a', null));
  li.querySelectorAll('img').forEach(img => push(img.currentSrc || img.src, 'img', img));
  li.querySelectorAll('video').forEach(v => {
    const src = v.currentSrc || v.src || (v.querySelector('source') || {}).src;
    // GIF(gifv)는 자동재생+반복 비디오로 렌더링된다
    push(src, (v.loop || v.autoplay) ? 'gifv' : 'video', v);
  });
});
return out;
"""

JS_FIND_SCROLLER = r"""
const ol = document.querySelector('ol[data-list-id="chat-messages"]');
if (!ol) return null;
let el = ol.parentElement;
while (el && el !== document.body) {
  const oy = getComputedStyle(el).overflowY;
  if (oy === 'auto' || oy === 'scroll') return el;
  el = el.parentElement;
}
return null;
"""

JS_STATE = r"""
const s = arguments[0];
const first = document.querySelector('li[id^="chat-messages-"]');
return {
  top: s.scrollTop, height: s.scrollHeight, client: s.clientHeight,
  first: first ? first.id : null,
  // 채널 맨 처음에 표시되는 "#채널에 오신 것을 환영합니다" 영역
  atStart: !!s.querySelector('[class*="emptyChannel"], [class*="channelStart"]'),
};
"""

# 공통: 사이드바 / 포럼 목록 찾기
JS_LIB = r"""
function sidebarRoot(gid) {
  const a = document.querySelector('a[href^="/channels/' + gid + '/"]');
  return (a && a.closest('nav')) || document;
}
function scrollableAncestor(el) {
  while (el && el !== document.body) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 2) return el;
    el = el.parentElement;
  }
  return null;
}
function sidebarItems(gid) {
  const root = sidebarRoot(gid);
  const out = [], seen = new Set();
  root.querySelectorAll('[data-list-item-id^="channels___"], a[href^="/channels/' + gid + '/"]').forEach(el => {
    let id, a;
    if (el.tagName === 'A' && !el.hasAttribute('data-list-item-id')) {
      const m = (el.getAttribute('href') || '').match(/^\/channels\/\d+\/(\d+)$/);
      if (!m) return;
      id = m[1]; a = el;
    } else {
      id = el.getAttribute('data-list-item-id').slice(11);
      a = el.tagName === 'A' ? el : el.querySelector('a[href^="/channels/' + gid + '/"]');
    }
    if (!/^\d+$/.test(id) || seen.has(id)) return;
    seen.add(id);
    const li = el.closest('li');
    let name = (li && li.getAttribute('data-dnd-name')) || '';
    let type, label = '';
    if (a) {
      label = a.getAttribute('aria-label') || '';
      const cls = (el.className || '') + ' ' + (li ? li.className : '');
      type = (el.closest('[role="group"]') || /thread/i.test(cls)) ? 'thread' : 'channel';
      if (!name) {
        const n = a.querySelector('[class*="name"]');
        name = (n && n.textContent.trim()) || '';
      }
    } else {
      type = 'category';
      if (!name) name = (el.textContent || '').trim();
    }
    out.push([type, id, name.trim(), label]);
  });
  return out;
}
function forumItems(gid, fid) {
  const res = [], seen = new Set();
  const skip = /^(channels|guildsnav|chat-messages|members|private-channels|people)/;
  const add = (id, el) => {
    if (!/^\d{15,22}$/.test(id) || id === fid || id === gid || seen.has(id)) return;
    if (el.closest('nav, aside')) return;
    seen.add(id);
    const t = el.querySelector('h1, h2, h3, [class*="title" i]');
    res.push([id, ((t && t.textContent) || el.getAttribute('aria-label') || '').trim().slice(0, 150), el]);
  };
  document.querySelectorAll('[data-item-id]').forEach(el => add(el.getAttribute('data-item-id'), el));
  document.querySelectorAll('[data-list-item-id*="___"]').forEach(el => {
    const v = el.getAttribute('data-list-item-id'), i = v.lastIndexOf('___');
    if (!skip.test(v.slice(0, i))) add(v.slice(i + 3), el);
  });
  return res;
}
"""

JS_SIDEBAR_ITEMS = JS_LIB + "return sidebarItems(arguments[0]);"

JS_SIDEBAR_SCROLLER = JS_LIB + r"""
const a = sidebarRoot(arguments[0]).querySelector('a[href^="/channels/' + arguments[0] + '/"]');
return a ? scrollableAncestor(a.parentElement) : null;
"""

# 카테고리 펼치기/접기: aria-expanded 가 state 인 카테고리를 클릭
JS_TOGGLE_CATEGORIES = JS_LIB + r"""
const gid = arguments[0], state = arguments[1], only = arguments[2];
const clicked = [];
sidebarRoot(gid).querySelectorAll('[aria-expanded="' + state + '"]').forEach(el => {
  const idEl = el.matches('[data-list-item-id^="channels___"]') ? el
    : (el.closest('[data-list-item-id^="channels___"]') || el.querySelector('[data-list-item-id^="channels___"]'));
  if (!idEl || idEl.tagName === 'A' || idEl.querySelector('a[href]')) return;
  if (el.querySelectorAll('[data-list-item-id^="channels___"]').length > 1) return;
  const id = idEl.getAttribute('data-list-item-id').slice(11);
  if (!/^\d+$/.test(id) || clicked.includes(id)) return;
  if (only && !only.includes(id)) return;
  clicked.push(id);
  el.click();
});
return clicked;
"""

JS_SERVER_NAME = JS_LIB + r"""
const gid = arguments[0];
const root = sidebarRoot(gid);
if (root !== document) {
  const h = root.querySelector('header h1, header h2, header [class*="name"]');
  if (h && h.textContent.trim()) return h.textContent.trim();
  if (root.getAttribute('aria-label')) return root.getAttribute('aria-label');
}
const g = document.querySelector('[data-list-item-id="guildsnav___' + gid + '"]');
return g ? (g.getAttribute('aria-label') || g.textContent || '').trim() : '';
"""

JS_PAGE_KIND = r"""
if (document.querySelector('ol[data-list-id="chat-messages"]')) return 'chat';
const cand = document.querySelectorAll('[data-item-id], [data-list-item-id^="forum"], [class*="forum" i], [class*="mainCard"]');
for (const el of cand) if (!el.closest('nav, aside')) return 'forum';
return null;
"""

JS_FORUM_POSTS = JS_LIB + "return forumItems(arguments[0], arguments[1]).map(x => [x[0], x[1]]);"

JS_FORUM_SCROLLER = JS_LIB + r"""
const it = forumItems(arguments[0], arguments[1])[0];
return it ? scrollableAncestor(it[2].parentElement) : null;
"""


# --------------------------------------------------------------------------
# 다운로드
# --------------------------------------------------------------------------

class Downloader:
    def __init__(self, out_dir: Path, workers: int, dry_run: bool, user_agent: str):
        self.out_dir = out_dir
        self.dry_run = dry_run
        self.manifest_path = out_dir / "manifest.jsonl"
        self.failed_path = out_dir / "failed.jsonl"
        self.lock = threading.RLock()
        self.done: dict[str, str | None] = {}     # "채널ID/키" -> 저장된 파일 (out 기준)
        self.queued: set[str] = set()
        self.pool = ThreadPoolExecutor(max_workers=max(1, workers))
        self.futures: list[Future] = []
        self.session = requests.Session()
        self.session.headers["User-Agent"] = user_agent
        self.stats = {"ok": 0, "skip": 0, "moved": 0, "fail": 0}
        out_dir.mkdir(parents=True, exist_ok=True)
        if self.manifest_path.exists():
            with self.manifest_path.open(encoding="utf-8") as f:
                for line in f:
                    try:
                        rec = json.loads(line)
                        self.done[f"{rec['channel_id']}/{rec['key']}"] = rec.get("file")
                    except (ValueError, KeyError):
                        pass

    def submit(self, item: MediaItem) -> bool:
        ck = f"{item.channel_id}/{item.key}"
        with self.lock:
            if ck in self.queued:
                return False
            self.queued.add(ck)
            if ck in self.done:
                self.stats["skip"] += 1
                if not self.dry_run:
                    self._relocate(item, ck)
                return False
        if self.dry_run:
            self._record(self.out_dir / "dry_run_urls.jsonl", item, None, item.candidates[0])
            with self.lock:
                self.stats["ok"] += 1
            return True
        self.futures.append(self.pool.submit(self._download, item))
        return True

    def _target_dir(self, item: MediaItem) -> Path:
        if item.folder:
            return self.out_dir.joinpath(*item.folder.split("/"), item.kind)
        guild = "DM" if item.guild_id == "@me" else item.guild_id
        return self.out_dir / guild / item.channel_id / item.kind

    def _relocate(self, item: MediaItem, ck: str) -> None:
        """이미 받은 파일이 예전 폴더 구조에 있으면 새 폴더로 옮긴다."""
        rel = self.done.get(ck)
        if not rel:
            return
        old = self.out_dir / rel
        new_dir = self._target_dir(item)
        if old.parent == new_dir or not old.exists():
            return
        new = new_dir / old.name
        if new.exists():
            return
        try:
            new_dir.mkdir(parents=True, exist_ok=True)
            os.replace(old, new)
        except OSError as e:
            print(f"    [!] 파일 이동 실패 {old} -> {new}: {e}")
            return
        self.done[ck] = new.relative_to(self.out_dir).as_posix()
        self._record(self.manifest_path, item, new, "(moved)")
        self.stats["moved"] += 1
        # 비게 된 예전 폴더 정리
        d = old.parent
        while d != self.out_dir and self.out_dir in d.parents:
            try:
                d.rmdir()
            except OSError:
                break
            d = d.parent

    def _download(self, item: MediaItem) -> None:
        target_dir = self._target_dir(item)
        target_dir.mkdir(parents=True, exist_ok=True)
        last_err = ""
        for url in item.candidates:
            for attempt in range(4):
                try:
                    r = self.session.get(url, timeout=60, stream=True)
                    if r.status_code == 429:
                        wait = float(r.headers.get("Retry-After", 2 ** attempt))
                        time.sleep(min(wait, 60))
                        continue
                    if r.status_code != 200:
                        last_err = f"HTTP {r.status_code}"
                        break  # 다음 후보 URL
                    ctype = r.headers.get("Content-Type", "").split(";")[0].strip()
                    if not (ctype.startswith(("image/", "video/")) or ctype.endswith("octet-stream")):
                        last_err = f"unexpected content-type {ctype!r}"
                        break
                    path = self._final_path(target_dir, item.filename, ctype)
                    tmp = path.with_suffix(path.suffix + ".part")
                    with tmp.open("wb") as f:
                        for chunk in r.iter_content(64 * 1024):
                            f.write(chunk)
                    os.replace(tmp, path)
                    self._record(self.manifest_path, item, path, url)
                    with self.lock:
                        self.done[f"{item.channel_id}/{item.key}"] = path.relative_to(self.out_dir).as_posix()
                        self.stats["ok"] += 1
                    return
                except requests.RequestException as e:
                    last_err = str(e)
                    time.sleep(1.5 * (attempt + 1))
        with self.lock:
            self.stats["fail"] += 1
        self._record(self.failed_path, item, None, item.candidates[0], error=last_err)

    @staticmethod
    def _final_path(target_dir: Path, filename: str, ctype: str) -> Path:
        stem, ext = os.path.splitext(filename)
        real_ext = (None if ctype.endswith("octet-stream") else mimetypes.guess_extension(ctype)) or ext
        if real_ext == ".jpe":
            real_ext = ".jpg"
        # 확장자가 실제 형식과 다르면(예: tenor mp4 -> gif 로 받은 경우) 실제 형식을 따른다
        if ext.lower() not in (real_ext, ".jpeg" if real_ext == ".jpg" else real_ext):
            filename = stem + real_ext
        return target_dir / filename

    def _record(self, path: Path, item: MediaItem, file: Path | None, url: str, error: str | None = None):
        rec = {
            "key": item.key, "kind": item.kind, "guild_id": item.guild_id,
            "channel_id": item.channel_id, "message_id": item.message_id,
            "timestamp": item.timestamp, "url": url, "source_url": item.source_url,
            "file": file.relative_to(self.out_dir).as_posix() if file else None,
        }
        if error:
            rec["error"] = error
        with self.lock, path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    def pending(self) -> int:
        return sum(1 for f in self.futures if not f.done())

    def close(self) -> None:
        self.pool.shutdown(wait=True)


# --------------------------------------------------------------------------
# Selenium 크롤링
# --------------------------------------------------------------------------

@dataclass
class CrawlOptions:
    step_delay: float = 0.6
    stall_timeout: float = 12.0
    max_steps: int = 0
    include_embeds: bool = True
    include_videos: bool = False
    include_voice: bool = False
    expand_categories: bool = True
    forums: bool = True


def make_driver(profile: Path, headless: bool, chrome_binary: str | None, driver_path: str | None):
    opts = webdriver.ChromeOptions()
    opts.add_argument(f"--user-data-dir={profile.resolve()}")
    opts.add_argument("--profile-directory=Default")
    opts.add_argument("--window-size=1400,1000")
    opts.add_argument("--lang=ko-KR")
    opts.add_argument("--mute-audio")
    if headless:
        opts.add_argument("--headless=new")
    if chrome_binary:
        opts.binary_location = chrome_binary
    if sys.platform.startswith("linux") and os.geteuid() == 0:
        opts.add_argument("--no-sandbox")
    service = Service(executable_path=driver_path) if driver_path else Service()
    return webdriver.Chrome(options=opts, service=service)


def ensure_logged_in(driver, headless: bool, timeout: float = 600) -> None:
    driver.get(channel_url("@me"))
    deadline = time.time() + timeout
    warned = False
    while time.time() < deadline:
        url = driver.current_url
        logged_in = "/channels/" in url and driver.execute_script(
            "return !!document.querySelector('a[href^=\"/channels/\"], [data-list-id=\"guildsnav\"]');")
        if logged_in:
            print("[+] 로그인 확인됨")
            return
        if ("/login" in url or "/register" in url) and not warned:
            if headless:
                raise SystemExit("[!] 로그인되어 있지 않습니다. 먼저 --headless 없이 실행해서 브라우저 창에서 로그인하세요.")
            print("[*] 열린 크롬 창에서 디스코드에 로그인하세요 (QR 코드 / 이메일). 로그인하면 자동으로 계속됩니다...")
            warned = True
        time.sleep(2)
    raise SystemExit("[!] 로그인 대기 시간이 초과되었습니다.")


def sweep(driver, scroller_js: str, args: tuple, fn: Callable[[], None], delay: float = 0.35) -> None:
    """스크롤 영역을 위에서 아래로 한 화면씩 훑으면서 화면마다 fn()을 호출."""
    sc = driver.execute_script(scroller_js, *args)
    if not sc:
        fn()
        return
    try:
        driver.execute_script("arguments[0].scrollTop = 0", sc)
        time.sleep(delay)
        for _ in range(5000):
            fn()
            before = driver.execute_script("return arguments[0].scrollTop", sc)
            driver.execute_script("arguments[0].scrollTop += arguments[0].clientHeight * 0.7", sc)
            time.sleep(delay)
            if driver.execute_script("return arguments[0].scrollTop", sc) <= before:
                fn()
                break
    except StaleElementReferenceException:
        fn()


def scan_guild_layout(driver, guild_id: str, opt: CrawlOptions) -> GuildLayout:
    """서버 사이드바를 읽어 카테고리/채널 순서를 알아낸다. 접힌 카테고리는 잠시 펼쳤다가 원래대로 접는다."""
    driver.get(channel_url(guild_id))
    for _ in range(60):
        if driver.execute_script(JS_SIDEBAR_ITEMS, guild_id):
            break
        time.sleep(0.5)
    time.sleep(1.0)
    server_name = clean_label(driver.execute_script(JS_SERVER_NAME, guild_id) or "") or guild_id

    def toggle(state: str, only: list[str] | None) -> list[str]:
        ids = driver.execute_script(JS_TOGGLE_CATEGORIES, guild_id, state, only) or []
        if ids:
            time.sleep(0.6)
        return ids

    expanded: list[str] = []
    order: list[str] = []
    info: dict[str, dict] = {}
    try:
        if opt.expand_categories:
            for _ in range(6):
                clicked: list[str] = []
                sweep(driver, JS_SIDEBAR_SCROLLER, (guild_id,), lambda: clicked.extend(toggle("false", None)))
                expanded.extend(c for c in dict.fromkeys(clicked) if c not in expanded)
                if not clicked:
                    break
            if expanded:
                print(f"[*] 접힌 카테고리 {len(expanded)}개를 잠시 펼쳐서 확인")
        sweep(driver, JS_SIDEBAR_SCROLLER, (guild_id,),
              lambda: merge_ordered(order, info, driver.execute_script(JS_SIDEBAR_ITEMS, guild_id) or []))
    finally:
        if expanded:  # 사용자의 카테고리 접힘 설정을 원래대로
            remaining = set(expanded)
            for _ in range(4):
                done: list[str] = []
                sweep(driver, JS_SIDEBAR_SCROLLER, (guild_id,),
                      lambda: done.extend(toggle("true", sorted(remaining - set(done)))))
                remaining -= set(done)
                if not remaining:
                    break
    return build_layout(guild_id, server_name, order, info, opt.include_voice)


def write_index(out_dir: Path, layout: GuildLayout) -> None:
    d = out_dir.joinpath(*layout.folder.split("/"))
    d.mkdir(parents=True, exist_ok=True)
    lines = [f"# {layout.name}  (서버 ID {layout.guild_id})",
             f"# {datetime.now():%Y-%m-%d %H:%M} 기준 사이드바 순서", ""]
    for p in layout.places:
        rel = p.folder[len(layout.folder) + 1:].replace(NAME_TOKEN, "(이름은 크롤링 때 확인)")
        lines.append(f"{rel}\t{p.kind}\t{p.channel_id}" + (f"\t[건너뜀: {p.skip}]" if p.skip else ""))
    (d / INDEX_FILE).write_text("\n".join(lines) + "\n", encoding="utf-8")


def open_channel(driver, guild_id: str, channel_id: str, timeout: float = 20) -> str | None:
    """채널 페이지를 열고 종류를 판별: 'chat'(메시지 목록) | 'forum'(포럼/미디어 채널) | None"""
    target = channel_url(guild_id, channel_id)
    if driver.current_url.split("?")[0].rstrip("/") != target:
        driver.get(target)
    deadline = time.time() + timeout
    forum_since = None
    while time.time() < deadline:
        try:
            kind = driver.execute_script(JS_PAGE_KIND)
        except WebDriverException:
            kind = None
        if kind == "chat":
            return "chat"
        if kind == "forum":
            forum_since = forum_since or time.time()
            if time.time() - forum_since > 2.0:
                return "forum"
        time.sleep(0.5)
    return "forum" if forum_since else None


def list_forum_posts(driver, guild_id: str, forum_id: str, opt: CrawlOptions) -> list[tuple[str, str]]:
    """포럼/미디어 채널의 게시글 목록을 끝까지 스크롤하며 수집 (보관된 글 포함)."""
    found: dict[str, str] = {}

    def grab():
        for pid, title in driver.execute_script(JS_FORUM_POSTS, guild_id, forum_id) or []:
            if pid not in found or (title and not found[pid]):
                found[pid] = title

    time.sleep(1.5)
    grab()
    sc = driver.execute_script(JS_FORUM_SCROLLER, guild_id, forum_id)
    if not sc:
        return list(found.items())
    stall_since, last_count = None, -1
    try:
        while True:
            grab()
            top, height, client = driver.execute_script(
                "const s=arguments[0]; return [s.scrollTop, s.scrollHeight, s.clientHeight];", sc)
            if top + client < height - 2:
                driver.execute_script("arguments[0].scrollTop += arguments[0].clientHeight * 0.8", sc)
                stall_since = None
                time.sleep(opt.step_delay)
                continue
            # 맨 아래: 보관된 게시글을 더 불러오는지 기다림
            if len(found) != last_count or stall_since is None:
                last_count, stall_since = len(found), time.time()
            elif time.time() - stall_since > min(opt.stall_timeout, 8):
                break
            driver.execute_script("arguments[0].scrollTop -= 40", sc)
            time.sleep(0.15)
            driver.execute_script("arguments[0].scrollTop = arguments[0].scrollHeight", sc)
            time.sleep(0.8)
    except StaleElementReferenceException:
        grab()
    return list(found.items())


def crawl_messages(driver, place: Place, dl: Downloader, opt: CrawlOptions) -> int:
    """열려 있는 채널의 메시지를 맨 위까지 스크롤하며 미디어 수집."""
    guild_id, channel_id = place.guild_id, place.channel_id
    scroller = None
    for _ in range(40):
        try:
            scroller = driver.execute_script(JS_FIND_SCROLLER)
        except JavascriptException:
            scroller = None
        if scroller:
            break
        time.sleep(0.5)
    if not scroller:
        print("    [-] 메시지 목록을 찾지 못해 건너뜀")
        return 0
    time.sleep(1.5)  # 첫 메시지 로딩 대기

    def on_scroller(script: str, *extra):
        """스크롤 영역(arguments[0])에 대해 JS 실행. 디스코드가 DOM을 다시 그리면 다시 찾는다."""
        nonlocal scroller
        for _ in range(10):
            try:
                return driver.execute_script(script, scroller, *extra)
            except (StaleElementReferenceException, JavascriptException):
                time.sleep(0.5)
                scroller = driver.execute_script(JS_FIND_SCROLLER) or scroller
        raise RuntimeError("메시지 스크롤 영역을 다시 찾지 못했습니다")

    found = 0

    def collect() -> int:
        n = 0
        try:
            rows = driver.execute_script(JS_COLLECT) or []
        except WebDriverException:
            return 0
        for raw, tag, msg_id, ts, px in rows:
            item = classify(raw, tag, guild_id, channel_id, opt.include_embeds,
                            opt.include_videos, int(px or 0))
            if item:
                item.message_id, item.timestamp, item.folder = msg_id, ts, place.folder
                if dl.submit(item):
                    n += 1
        return n

    # 1) 최신 메시지까지 내려가기 (안 읽은 위치에서 열리는 경우 대비)
    last_h = -1
    for _ in range(30):
        found += collect()
        on_scroller("arguments[0].scrollTop = arguments[0].scrollHeight")
        time.sleep(opt.step_delay)
        h = on_scroller("return arguments[0].scrollHeight")
        if h == last_h:
            break
        last_h = h

    # 2) 화면 높이만큼씩 위로 스크롤하며 수집 -> 맨 위에서 과거 메시지 로딩 대기
    steps = 0
    stall_since: float | None = None
    last_first = None
    last_report = time.time()
    while True:
        found += collect()
        steps += 1
        if opt.max_steps and steps >= opt.max_steps:
            print("    [i] --max-steps 도달, 중단")
            break

        st = on_scroller(JS_STATE)
        if st["top"] > 2:
            new_top = max(0, st["top"] - st["client"] * 0.8)
            on_scroller("arguments[0].scrollTop = arguments[1]", new_top)
            stall_since = None
            time.sleep(opt.step_delay)
        else:
            # 맨 위: 디스코드가 이전 메시지를 불러올 때까지 기다림
            if st["first"] != last_first:
                last_first = st["first"]
                stall_since = time.time()
            elif stall_since is None:
                stall_since = time.time()
            waited = time.time() - stall_since
            if st["atStart"] and waited > 2.0:
                break
            if waited > opt.stall_timeout:
                break
            # 살짝 내렸다가 다시 올려서 로딩 트리거
            on_scroller("arguments[0].scrollTop = 40")
            time.sleep(0.15)
            on_scroller("arguments[0].scrollTop = 0")
            time.sleep(0.8)

        if time.time() - last_report > 5:
            last_report = time.time()
            s = dl.stats
            print(f"    ... 발견 {found}개 | 완료 {s['ok']} 실패 {s['fail']} 대기 {dl.pending()} "
                  f"| 현재 위치 메시지 {(st['first'] or '').split('-')[-1]}")

    found += collect()
    print(f"    [+] 새로 발견한 미디어 {found}개")
    return found


def crawl_place(driver, place: Place, dl: Downloader, opt: CrawlOptions, depth: int = 0) -> int:
    kind = open_channel(driver, place.guild_id, place.channel_id)
    if NAME_TOKEN in place.folder:
        name = folder_name(title_name(driver.title)) or place.channel_id
        place.folder = place.folder.replace(NAME_TOKEN, name)
        print(f"    폴더: {place.folder}")
    if kind == "chat":
        return crawl_messages(driver, place, dl, opt)
    if kind == "forum" and depth == 0 and opt.forums:
        posts = list_forum_posts(driver, place.guild_id, place.channel_id, opt)
        if not posts:
            print("    [-] 포럼 게시글을 찾지 못해 건너뜀 (게시글 URL을 직접 넣어 주세요)")
            return 0
        print(f"    [*] 포럼/미디어 채널: 게시글 {len(posts)}개")
        total = 0
        subs = post_places(place, posts)
        for j, sub in enumerate(subs, 1):
            print(f"\n  ({j}/{len(subs)}) {sub.folder}")
            total += crawl_place(driver, sub, dl, opt, depth + 1)
        return total
    print("    [-] 메시지 목록을 찾지 못해 건너뜀 (권한 없음 / 음성 채널 등)")
    return 0


def parse_targets(urls: Iterable[str]) -> list[tuple[str, str | None]]:
    targets = []
    for raw in urls:
        m = CHANNEL_URL_RE.search(urlsplit(raw.strip()).path)
        if not m:
            raise SystemExit(f"[!] 디스코드 채널/서버 URL이 아닙니다: {raw}\n"
                             "    예) https://discord.com/channels/<서버ID>/<채널ID>")
        targets.append((m.group(1), m.group(2)))
    return targets


def run_targets(driver, targets: list[tuple[str, str | None]], dl: Downloader, opt: CrawlOptions) -> None:
    layouts: dict[str, GuildLayout] = {}
    for guild_id, channel_id in targets:
        if guild_id == "@me":
            if not channel_id:
                print("[-] DM은 채널 URL(.../channels/@me/<DM ID>)로 지정하세요.")
                continue
            print(f"\n[*] DM {channel_id}")
            crawl_place(driver, Place("@me", channel_id, f"DM/{NAME_TOKEN}"), dl, opt)
            continue

        if guild_id not in layouts:
            print(f"\n[*] 서버 {guild_id}: 채널 구조 읽는 중...")
            layouts[guild_id] = scan_guild_layout(driver, guild_id, opt)
            layout = layouts[guild_id]
            write_index(dl.out_dir, layout)
            print(f"[*] 서버 '{layout.name}': 채널 {len(layout.places)}개 "
                  f"(목록: {(dl.out_dir / layout.folder / INDEX_FILE).as_posix()})")
        layout = layouts[guild_id]

        if channel_id:
            place = layout.find(channel_id) or Place(guild_id, channel_id,
                                                     f"{layout.folder}/{OTHER_DIR}/{NAME_TOKEN}")
            print(f"\n[*] {place.folder}")
            crawl_place(driver, place, dl, opt)
            continue

        for i, place in enumerate(layout.places, 1):
            print(f"\n[{i}/{len(layout.places)}] {place.folder}")
            if place.skip:
                print(f"    [-] 건너뜀: {place.skip} (--include-voice 로 포함 가능)")
                continue
            crawl_place(driver, place, dl, opt)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="디스코드 채널의 이미지/GIF를 Selenium으로 자동 수집합니다 (봇 아님).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    p.add_argument("urls", nargs="*", help="서버 URL(.../channels/서버ID) 또는 채널 URL(.../channels/서버ID/채널ID)")
    p.add_argument("-f", "--url-file", help="URL 목록 파일 (한 줄에 하나)")
    p.add_argument("-o", "--out", default="discord_downloads", help="저장 폴더")
    p.add_argument("--profile", default="chrome_profile", help="로그인 상태를 저장할 크롬 프로필 폴더")
    p.add_argument("--headless", action="store_true", help="창 없이 실행 (최초 로그인 후에만 사용)")
    p.add_argument("--workers", type=int, default=6, help="동시 다운로드 수")
    p.add_argument("--step-delay", type=float, default=0.6, help="스크롤 한 번마다 대기(초)")
    p.add_argument("--stall-timeout", type=float, default=12.0,
                   help="맨 위에서 새 메시지가 이만큼(초) 안 나오면 채널 끝으로 판단")
    p.add_argument("--max-steps", type=int, default=0, help="채널당 최대 스크롤 횟수 (0=무제한)")
    p.add_argument("--no-embeds", action="store_true", help="링크 미리보기 썸네일 등 외부 임베드 이미지는 제외")
    p.add_argument("--include-videos", action="store_true", help="일반 동영상 첨부파일도 받기")
    p.add_argument("--include-voice", action="store_true", help="음성/스테이지 채널의 채팅도 크롤링")
    p.add_argument("--no-expand", action="store_true", help="접힌 카테고리를 자동으로 펼치지 않음")
    p.add_argument("--no-forums", action="store_true", help="포럼/미디어 채널의 게시글은 건너뜀")
    p.add_argument("--dry-run", action="store_true", help="다운로드하지 않고 URL만 dry_run_urls.jsonl 에 기록")
    p.add_argument("--chrome-binary", help="크롬 실행파일 경로 (보통 불필요)")
    p.add_argument("--driver", help="chromedriver 경로 (보통 불필요, Selenium이 자동 설치)")
    args = p.parse_args(argv)

    urls = list(args.urls)
    if args.url_file:
        urls += [l.strip() for l in Path(args.url_file).read_text(encoding="utf-8").splitlines()
                 if l.strip() and not l.lstrip().startswith("#")]
    if not urls:
        p.error("서버 또는 채널 URL을 하나 이상 지정하세요.")
    targets = parse_targets(urls)

    out_dir = Path(args.out)
    driver = make_driver(Path(args.profile), args.headless, args.chrome_binary, args.driver)
    ua = driver.execute_script("return navigator.userAgent")
    dl = Downloader(out_dir, args.workers, args.dry_run, ua)
    opt = CrawlOptions(step_delay=args.step_delay, stall_timeout=args.stall_timeout,
                       max_steps=args.max_steps, include_embeds=not args.no_embeds,
                       include_videos=args.include_videos, include_voice=args.include_voice,
                       expand_categories=not args.no_expand, forums=not args.no_forums)
    interrupted = False
    try:
        ensure_logged_in(driver, args.headless)
        run_targets(driver, targets, dl, opt)
    except KeyboardInterrupt:
        interrupted = True
        print("\n[!] 중단 요청됨 - 진행 중인 다운로드를 마무리합니다...")
    finally:
        try:
            driver.quit()
        except Exception:
            pass
        if not args.dry_run and dl.pending():
            print(f"[*] 남은 다운로드 {dl.pending()}개 완료 대기 중...")
        dl.close()
        s = dl.stats
        print(f"\n[=] 완료: 새로 저장 {s['ok']}개, 이미 받음 {s['skip']}개 "
              f"(그중 새 폴더로 이동 {s['moved']}개), 실패 {s['fail']}개")
        print(f"    저장 위치: {out_dir.resolve()}")
        if s["fail"]:
            print(f"    실패 목록: {dl.failed_path.resolve()}")
    return 130 if interrupted else 0


if __name__ == "__main__":
    sys.exit(main())
