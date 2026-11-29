"""URL 분류/정규화 단위 테스트:  python -m pytest test_classify.py  (또는 python test_classify.py)"""

from discord_media_crawler import classify, decode_external, gif_variants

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
