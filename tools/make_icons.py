"""アプリアイコン（濃い紫の地に、白い丸と女性の人型）を作る。他社ロゴは使わない自作の図形。

    python -I tools/make_icons.py icons
"""
import sys

from PIL import Image, ImageDraw

OUT = sys.argv[1]
BG = (122, 31, 92, 255)
WHITE = (255, 255, 255, 255)


def make(size, path, pad_ratio=0.0):
    s = size
    img = Image.new("RGBA", (s, s), BG)
    d = ImageDraw.Draw(img)
    c = s / 2
    # 頭
    r = s * 0.085
    d.ellipse([c - r, s * 0.20 - r, c + r, s * 0.20 + r], fill=WHITE)
    # 胴（スカート型の台形）と脚
    d.polygon([(c - s * 0.07, s * 0.32), (c + s * 0.07, s * 0.32), (c + s * 0.19, s * 0.62), (c - s * 0.19, s * 0.62)], fill=WHITE)
    w = s * 0.045
    d.rectangle([c - s * 0.09, s * 0.62, c - s * 0.09 + w, s * 0.82], fill=WHITE)
    d.rectangle([c + s * 0.09 - w, s * 0.62, c + s * 0.09, s * 0.82], fill=WHITE)
    # 腕
    d.line([(c - s * 0.08, s * 0.34), (c - s * 0.20, s * 0.50)], fill=WHITE, width=int(s * 0.04))
    d.line([(c + s * 0.08, s * 0.34), (c + s * 0.20, s * 0.50)], fill=WHITE, width=int(s * 0.04))
    img.save(path)


make(192, f"{OUT}/icon-192.png")
make(512, f"{OUT}/icon-512.png")
print("ok")
