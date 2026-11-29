"""단위 테스트:  python -m pytest test_classify.py  (또는 python test_classify.py)"""

from discord_media_crawler import (Place, build_layout, classify, decode_external, gif_variants,
                                   is_voice_label, merge_ordered, post_places, snowflake_date,
                                   title_name)

G, C = "111", "222"


def test_attachment_image_uses_original_cdn_url():
    url = ("https://media.discordapp.net/attachments/222/333/cat.png"
           "?ex=aa&is=bb&hm=cc&=&format=webp&width=400&height=300")
    it = classify(url, "img", G, C)
    assert it.kind == "images"
    assert it.key == "att:333"
    assert it.candidates[0] == "https://cdn.discordapp.com/attachments/222/333/cat.png?ex=aa&is=bb&hm=cc"
    assert it.filename == "333_cat.png"


def test_anchor_and_img_of_same_attachment_share_key():
    a = classify("https://cdn.discordapp.com/attachments/222/333/cat.png?ex=aa&is=bb&hm=cc&", "a", G, C)
    b = classify("https://media.discordapp.net/attachments/222/333/cat.png?ex=aa&width=10", "img", G, C)
    assert a.key == b.key


def test_gif_attachment():
    it = classify("https://cdn.discordapp.com/attachments/222/444/dance.GIF?ex=1", "a", G, C)
    assert it.kind == "gifs"


def test_video_attachment_skipped_unless_enabled():
    url = "https://cdn.discordapp.com/attachments/222/555/clip.mp4?ex=1"
    assert classify(url, "video", G, C) is None
    assert classify(url, "video", G, C, include_videos=True).kind == "videos"


def test_non_media_and_excluded_paths():
    assert classify("https://cdn.discordapp.com/attachments/222/1/doc.pdf", "a", G, C) is None
    assert classify("https://cdn.discordapp.com/avatars/1/abc.webp?size=80", "img", G, C) is None
    assert classify("https://cdn.discordapp.com/emojis/123.webp?size=48", "img", G, C) is None
    assert classify("https://cdn.discordapp.com/stickers/1.png", "img", G, C) is None
    assert classify("https://example.com/a.png", "img", G, C) is None
    assert classify("data:image/png;base64,xx", "img", G, C) is None


def test_decode_external():
    p = "/external/SIG/%3Fsize%3D48/https/example.com/img/a.png"
    assert decode_external(p) == "https://example.com/img/a.png?size=48"
    assert decode_external("/external/SIG/https/media.tenor.com/x/y.mp4") == "https://media.tenor.com/x/y.mp4"


def test_tenor_gifv_prefers_real_gif_and_dedupes_variants():
    mp4 = "https://media.discordapp.net/external/S1/https/media.tenor.com/Ab_cd-12AAAPo/happy-cat.mp4"
    png = "https://images-ext-1.discordapp.net/external/S2/https/media.tenor.com/Ab_cd-12AAAAe/happy-cat.png?width=300"
    a = classify(mp4, "gifv", G, C)
    b = classify(png, "img", G, C)
    assert a.kind == b.kind == "gifs"
    assert a.key == b.key == "tenor:Ab_cd-12"
    assert a.candidates[0] == "https://media.tenor.com/Ab_cd-12AAAAC/happy-cat.gif"
    assert a.candidates[-1].startswith("https://media.discordapp.net/external/S1/")


def test_giphy_variant():
    assert gif_variants("https://media.giphy.com/media/XYZ/giphy.mp4") == \
        ["https://media.giphy.com/media/XYZ/giphy.gif"]


def test_external_embed_image_and_small_icon_filter():
    url = "https://images-ext-2.discordapp.net/external/S/https/i.imgur.com/abc.jpg?width=500&height=400"
    it = classify(url, "img", G, C, shown_px=400)
    assert it.kind == "embeds"
    assert it.candidates == ["https://images-ext-2.discordapp.net/external/S/https/i.imgur.com/abc.jpg"]
    assert classify(url, "img", G, C, shown_px=20) is None          # 작성자 아이콘 등
    assert classify(url, "img", G, C, include_embeds=False) is None


def test_unsafe_filename_chars():
    it = classify("https://cdn.discordapp.com/attachments/2/9/a%3Ab%3F.png", "a", G, C)
    assert it.filename == "9_a_b_.png"


# ---------------- 서버 구조 -> 폴더 ----------------

def test_merge_keeps_sidebar_order_across_scroll_batches():
    order, info = [], {}
    merge_ordered(order, info, [("category", "A", "A", ""), ("category", "B", "B", ""), ("channel", "b1", "b1", "")])
    # 카테고리 A를 펼쳐서 a1, a2 가 A 와 B 사이에 새로 나타남
    merge_ordered(order, info, [("category", "A", "A", ""), ("channel", "a1", "a1", ""),
                                ("channel", "a2", "a2", ""), ("category", "B", "B", "")])
    # 아래로 스크롤: 화면 위쪽 항목은 사라지고 새 항목이 보임
    merge_ordered(order, info, [("channel", "b1", "b1", ""), ("channel", "b2", "b2", "")])
    # 앞쪽에 겹치는 항목 없이 새 항목만 보이는 경우 -> 끝에 추가
    merge_ordered(order, info, [("category", "C", "C", "")])
    assert order == ["A", "a1", "a2", "B", "b1", "b2", "C"]


def test_build_layout_folders():
    rows = [
        ("channel", "10", "공지", "공지 (텍스트 채널)"),
        ("category", "20", "💬 채팅", ""),
        ("channel", "21", "일반", "일반 (텍스트 채널)"),
        ("thread", "1175928847299117063", "질문 스레드", ""),
        ("channel", "22", "", "짤방 (텍스트 채널)"),
        ("channel", "23", "수다방", "수다방 (음성 채널)"),
        ("category", "30", "자료:모음?", ""),
        ("channel", "31", "포럼", "포럼 (포럼 채널)"),
    ]
    order, info = [], {}
    merge_ordered(order, info, rows)
    lay = build_layout("1", "테스트 서버 (서버)", order, info)
    got = [(p.channel_id, p.folder, p.kind, p.skip) for p in lay.places]
    d = snowflake_date("1175928847299117063")
    assert got == [
        ("10", "테스트 서버 (서버)/00_카테고리 없음/01_공지", "channel", None),
        ("21", "테스트 서버 (서버)/01_💬 채팅/01_일반", "channel", None),
        ("1175928847299117063", f"테스트 서버 (서버)/01_💬 채팅/01_일반/스레드/{d}_질문 스레드", "thread", None),
        ("22", "테스트 서버 (서버)/01_💬 채팅/02_짤방", "channel", None),
        ("23", "테스트 서버 (서버)/01_💬 채팅/03_수다방", "voice", "음성/스테이지 채널"),
        ("31", "테스트 서버 (서버)/02_자료_모음_/01_포럼", "channel", None),
    ]
    assert build_layout("1", "s", order, info, include_voice=True).places[4].skip is None


def test_post_places_dedupes_same_title():
    f = Place("1", "9", "S/01_c/01_포럼")
    a, b, c = post_places(f, [("175928847299117063", "같은 제목"), ("175928847299117064", "같은 제목"),
                              ("175928847299117065", "")])
    assert a.folder.endswith("_같은 제목") and b.folder.endswith("_같은 제목_17064")
    assert c.folder.endswith("_<<name>>")


def test_helpers():
    assert snowflake_date("175928847299117063") == "2016-04-30"
    assert title_name("Discord | #일반 | 테스트 서버") == "일반"
    assert title_name("(3) #짤-방 | 서버 - Discord") == "짤-방"
    assert title_name("Discord | @친구") == "친구"
    assert is_voice_label("수다방 (음성 채널)") and is_voice_label("Stage (stage channel)")
    assert not is_voice_label("voice-chat (텍스트 채널)")


if __name__ == "__main__":
    import sys
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except AssertionError as e:
                fails += 1
                print("FAIL", name, e)
    sys.exit(1 if fails else 0)
