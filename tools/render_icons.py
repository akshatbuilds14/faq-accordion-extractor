#!/usr/bin/env python3
"""Render the extension icons (PNG) and the editable SVG source.

Usage: python3 tools/render_icons.py
Outputs icons/icon{16,32,48,128}.png and icons/icon.svg next to the
extension manifest. Requires Pillow (pip install pillow).
"""
import os
from PIL import Image, ImageDraw, ImageFont

S, SS = 512, 4
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")

def font(size):
    for path in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                 "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()

def base(color):
    im = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([16 * SS, 16 * SS, 496 * SS, 496 * SS],
                        radius=104 * SS, fill=color)
    return im, d

def save(im, svg):
    os.makedirs(OUT, exist_ok=True)
    im = im.resize((S, S), Image.LANCZOS)
    for size in (16, 32, 48, 128):
        im.resize((size, size), Image.LANCZOS).save(
            os.path.join(OUT, f"icon{size}.png"))
    with open(os.path.join(OUT, "icon.svg"), "w", encoding="utf-8") as fh:
        fh.write(svg)
    print("Wrote icons to", OUT)

def main():
    # Blue (#1a73e8, the popup accent) rounded square, white question
    # mark, green dot.
    im, d = base((26, 115, 232, 255))
    d.text((256 * SS, 238 * SS), "?", font=font(380 * SS),
           fill=(255, 255, 255, 255), anchor="mm")
    d.rectangle([210 * SS, 285 * SS, 302 * SS, 410 * SS],
                fill=(26, 115, 232, 255))
    d.ellipse([222 * SS, 322 * SS, 290 * SS, 390 * SS],
              fill=(52, 199, 123, 255))
    save(im, SVG)

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="16" y="16" width="480" height="480" rx="104" fill="#1a73e8"/>
  <text x="256" y="330" font-family="Arial, sans-serif" font-size="380"
        font-weight="bold" fill="#ffffff" text-anchor="middle">?</text>
  <rect x="210" y="285" width="92" height="125" fill="#1a73e8"/>
  <circle cx="256" cy="356" r="34" fill="#34c77b"/>
</svg>
"""

if __name__ == "__main__":
    main()
