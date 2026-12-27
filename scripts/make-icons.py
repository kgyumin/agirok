#!/usr/bin/env python3
"""아기록 PWA 아이콘(192·512 PNG)을 PIL로 생성 — public/icons/icon-192.png, icon-512.png"""
from PIL import Image, ImageDraw
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"


def draw_icon(size: int) -> Image.Image:
    s = size
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(s * 0.235)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=(232, 115, 74, 255))
    # 얼굴 원
    cx, cy, cr = s * 0.5, s * 0.56, s * 0.23
    d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 244, 236, 255))
    # 새싹 줄기
    d.line([(cx, s * 0.77), (cx, s * 0.42)], fill=(232, 115, 74, 255), width=max(4, int(s * 0.066)))
    # 잎 두 장
    d.ellipse([cx - s * 0.23, s * 0.30, cx - s * 0.01, s * 0.51], fill=(255, 217, 194, 255))
    d.ellipse([cx + s * 0.01, s * 0.24, cx + s * 0.21, s * 0.45], fill=(255, 255, 255, 255))
    # 얼굴 다시 덮어 잎이 얼굴 위로
    d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 244, 236, 255))
    d.rounded_rectangle([cx - s * 0.012, s * 0.40, cx + s * 0.012, s * 0.62], radius=int(s * 0.01), fill=(232, 115, 74, 255))
    # 눈·입
    er = s * 0.026
    d.ellipse([cx - s * 0.085 - er, cy - er, cx - s * 0.085 + er, cy + er], fill=(232, 115, 74, 255))
    d.ellipse([cx + s * 0.085 - er, cy - er, cx + s * 0.085 + er, cy + er], fill=(232, 115, 74, 255))
    d.arc([cx - s * 0.065, cy + s * 0.02, cx + s * 0.065, cy + s * 0.13], start=20, end=160, fill=(232, 115, 74, 255), width=max(3, int(s * 0.027)))
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        path = OUT / f"icon-{size}.png"
        draw_icon(size).save(path, "PNG")
        print(f"wrote {path.relative_to(ROOT)} ({size}x{size})")


if __name__ == "__main__":
    main()
