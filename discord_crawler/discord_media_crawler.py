#!/usr/bin/env python3
"""
디스코드 이미지 / GIF 크롤러 (Selenium, 봇 토큰 불필요)

실제 크롬 브라우저로 디스코드 웹(discord.com)을 열고, 채널 메시지 목록을
맨 위(가장 오래된 메시지)까지 자동으로 스크롤하면서 화면에 렌더링된
이미지·GIF 주소를 모아 원본 화질로 내려받는다.

  - 처음 한 번만 브라우저 창에서 직접 로그인하면, 로그인 상태가
    --profile 폴더에 저장되어 다음부터는 자동으로 진행된다.
  - 채널 URL 여러 개, 또는 서버 URL(서버의 모든 채널)을 줄 수 있다.
  - 이미 받은 파일은 manifest.jsonl 에 기록되어 다시 실행해도 건너뛴다.

사용 예:
  python discord_media_crawler.py https://discord.com/channels/111/222
  python discord_media_crawler.py https://discord.com/channels/111          # 서버 전체
  python discord_media_crawler.py --headless https://discord.com/channels/111/222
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
from pathlib import Path
from typing import Iterable
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import requests
from selenium import webdriver
from selenium.common.exceptions import (JavascriptException, StaleElementReferenceException,
                                        WebDriverException)
from selenium.webdriver.chrome.service import Service

DISCORD_APP = "https://discord.com/channels/@me"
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
        name = stem[: limit - len(ext)] + ext
    return name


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
const lis = document.querySelectorAll('li[id^="chat-messages-"]');
const last = lis.length ? lis[lis.length - 1] : null;
return {
  top: s.scrollTop, height: s.scrollHeight, client: s.clientHeight,
  first: first ? first.id : null, last: last ? last.id : null,
  // 채널 맨 처음에 표시되는 "#채널에 오신 것을 환영합니다" 영역
  atStart: !!s.querySelector('[class*="emptyChannel"], [class*="channelStart"]'),
};
"""

JS_GUILD_CHANNELS = r"""
const gid = arguments[0];
const res = [];
document.querySelectorAll('a[href^="/channels/' + gid + '/"]').forEach(a => {
  res.push([a.getAttribute('href'), (a.getAttribute('aria-label') || a.textContent || '').trim()]);
});
return res;
"""

JS_SIDEBAR_SCROLLER = r"""
const gid = arguments[0];
const a = document.querySelector('a[href^="/channels/' + gid + '/"]');
if (!a) return null;
let el = a.parentElement;
while (el && el !== document.body) {
  const oy = getComputedStyle(el).overflowY;
  if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  el = el.parentElement;
}
return null;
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
        self.lock = threading.Lock()
        self.done_keys: set[str] = set()
        self.queued_keys: set[str] = set()
        self.pool = ThreadPoolExecutor(max_workers=max(1, workers))
        self.futures: list[Future] = []
        self.session = requests.Session()
        self.session.headers["User-Agent"] = user_agent
        self.stats = {"ok": 0, "skip": 0, "fail": 0}
        out_dir.mkdir(parents=True, exist_ok=True)
        if self.manifest_path.exists():
            with self.manifest_path.open(encoding="utf-8") as f:
                for line in f:
                    try:
                        self.done_keys.add(json.loads(line)["key"])
                    except (ValueError, KeyError):
                        pass

    def submit(self, item: MediaItem) -> bool:
        with self.lock:
            if item.key in self.queued_keys:
                return False
            self.queued_keys.add(item.key)
            if item.key in self.done_keys:
                self.stats["skip"] += 1
                return False
        if self.dry_run:
            self._record(self.out_dir / "dry_run_urls.jsonl", item, None, item.candidates[0])
            with self.lock:
                self.stats["ok"] += 1
            return True
        self.futures.append(self.pool.submit(self._download, item))
        return True

    def _target_dir(self, item: MediaItem) -> Path:
        guild = "DM" if item.guild_id == "@me" else item.guild_id
        return self.out_dir / guild / item.channel_id / item.kind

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
                        self.done_keys.add(item.key)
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
            "file": str(file.relative_to(self.out_dir)) if file else None,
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
    stats: dict = field(default_factory=dict)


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
    driver.get(DISCORD_APP)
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


def list_guild_channels(driver, guild_id: str) -> list[tuple[str, str]]:
    """서버 사이드바에 보이는 채널 목록을 스크롤하며 수집 (접힌 카테고리는 제외됨)."""
    driver.get(f"https://discord.com/channels/{guild_id}")
    for _ in range(30):
        if driver.execute_script(JS_GUILD_CHANNELS, guild_id):
            break
        time.sleep(1)
    found: dict[str, str] = {}

    def grab():
        for href, label in driver.execute_script(JS_GUILD_CHANNELS, guild_id) or []:
            m = re.fullmatch(rf"/channels/{guild_id}/(\d+)", href or "")
            if m and m.group(1) not in found:
                found[m.group(1)] = label

    grab()
    scroller = driver.execute_script(JS_SIDEBAR_SCROLLER, guild_id)
    if scroller:
        driver.execute_script("arguments[0].scrollTop = 0", scroller)
        time.sleep(0.5)
        while True:
            grab()
            before = driver.execute_script("return arguments[0].scrollTop", scroller)
            driver.execute_script("arguments[0].scrollTop += arguments[0].clientHeight * 0.8", scroller)
            time.sleep(0.5)
            if driver.execute_script("return arguments[0].scrollTop", scroller) == before:
                grab()
                break
    return list(found.items())


def crawl_channel(driver, url: str, guild_id: str, channel_id: str,
                  dl: Downloader, opt: CrawlOptions) -> int:
    print(f"\n[*] 채널 {guild_id}/{channel_id} 크롤링 시작")
    driver.get(url)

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
        print("    [-] 메시지 목록을 찾지 못해 건너뜀 (권한 없음 / 포럼·음성 채널 등)")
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
                item.message_id, item.timestamp = msg_id, ts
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
    print(f"    [+] 채널 완료: 새로 발견한 미디어 {found}개")
    return found


def parse_targets(urls: Iterable[str]) -> list[tuple[str, str | None]]:
    targets = []
    for raw in urls:
        m = CHANNEL_URL_RE.search(urlsplit(raw.strip()).path)
        if not m:
            raise SystemExit(f"[!] 디스코드 채널/서버 URL이 아닙니다: {raw}\n"
                             "    예) https://discord.com/channels/<서버ID>/<채널ID>")
        targets.append((m.group(1), m.group(2)))
    return targets


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="디스코드 채널의 이미지/GIF를 Selenium으로 자동 수집합니다 (봇 아님).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    p.add_argument("urls", nargs="*", help="채널 URL(.../channels/서버ID/채널ID) 또는 서버 URL(.../channels/서버ID)")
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
    p.add_argument("--dry-run", action="store_true", help="다운로드하지 않고 URL만 dry_run_urls.jsonl 에 기록")
    p.add_argument("--chrome-binary", help="크롬 실행파일 경로 (보통 불필요)")
    p.add_argument("--driver", help="chromedriver 경로 (보통 불필요, Selenium이 자동 설치)")
    args = p.parse_args(argv)

    urls = list(args.urls)
    if args.url_file:
        urls += [l.strip() for l in Path(args.url_file).read_text(encoding="utf-8").splitlines()
                 if l.strip() and not l.lstrip().startswith("#")]
    if not urls:
        p.error("채널 또는 서버 URL을 하나 이상 지정하세요.")
    targets = parse_targets(urls)

    out_dir = Path(args.out)
    driver = make_driver(Path(args.profile), args.headless, args.chrome_binary, args.driver)
    ua = driver.execute_script("return navigator.userAgent")
    dl = Downloader(out_dir, args.workers, args.dry_run, ua)
    opt = CrawlOptions(step_delay=args.step_delay, stall_timeout=args.stall_timeout,
                       max_steps=args.max_steps, include_embeds=not args.no_embeds,
                       include_videos=args.include_videos)
    interrupted = False
    try:
        ensure_logged_in(driver, args.headless)
        for guild_id, channel_id in targets:
            if channel_id:
                channels = [(channel_id, "")]
            else:
                channels = list_guild_channels(driver, guild_id)
                print(f"[*] 서버 {guild_id}: 채널 {len(channels)}개 발견")
                for cid, label in channels:
                    print(f"    - {cid} {label}")
            for cid, _ in channels:
                crawl_channel(driver, f"https://discord.com/channels/{guild_id}/{cid}",
                              guild_id, cid, dl, opt)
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
        print(f"\n[=] 완료: 새로 저장 {s['ok']}개, 이미 받음 {s['skip']}개, 실패 {s['fail']}개")
        print(f"    저장 위치: {out_dir.resolve()}")
        if s["fail"]:
            print(f"    실패 목록: {dl.failed_path.resolve()}")
    return 130 if interrupted else 0


if __name__ == "__main__":
    sys.exit(main())
