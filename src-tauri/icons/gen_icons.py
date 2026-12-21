"""Generate Lanread's Markdown-mark app icons.

Draws the classic Markdown glyph (rounded dark square, white "M" + down
arrow) at 1024px, then exports every file Tauri expects in this directory:

- 32x32.png / 128x128.png / 128x128@2x.png / icon.png / Square*.png / StoreLogo.png
- icon.ico (multi-size, Windows)
- icon.icns (hand-rolled container with embedded PNGs, macOS)

Re-run after tweaking the drawing:

    python src-tauri/icons/gen_icons.py
"""

import io
import os
import struct

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))

CANVAS = 1024
BG = (23, 27, 33, 255)       # deep ink #171B21
FG = (255, 255, 255, 255)    # white glyph
RADIUS = 200                  # rounded-square corner radius


def rounded_bg(size: int) -> Image.Image:
    scale = size / CANVAS
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    m = round(32 * scale)  # outer margin
    d.rounded_rectangle(
        (m, m, size - m, size - m),
        radius=round(RADIUS * scale),
        fill=BG,
    )
    return im


def draw_mark(size: int) -> Image.Image:
    """Dark rounded square + white M↓ glyph, drawn at `size` px."""
    im = rounded_bg(size)
    d = ImageDraw.Draw(im)
    s = size / CANVAS  # scale factor from the 1024 design grid

    stroke = round(56 * s)

    # Content box (design grid @1024): glyph band 380..644 vertically.
    y0, y1 = round(388 * s), round(636 * s)

    # "M" polyline: left bar → down to mid → up to right → right bar.
    mx0, mx1 = round(196 * s), round(600 * s)
    mid_x, mid_y = (mx0 + mx1) // 2, round(y0 + (y1 - y0) * 0.74)
    d.line([(mx0 + stroke // 2, y1), (mx0 + stroke // 2, y0 + stroke // 2)], fill=FG, width=stroke)
    d.line([(mx0 + stroke // 2, y0 + stroke // 2), (mid_x, mid_y)], fill=FG, width=stroke)
    d.line([(mid_x, mid_y), (mx1 - stroke // 2, y0 + stroke // 2)], fill=FG, width=stroke)
    d.line([(mx1 - stroke // 2, y0 + stroke // 2), (mx1 - stroke // 2, y1)], fill=FG, width=stroke)
    # Round the M's top corners a touch.
    r = stroke // 2
    d.ellipse((mx0, y0, mx0 + stroke, y0 + stroke), fill=FG)
    d.ellipse((mx1 - stroke, y0, mx1, y0 + stroke), fill=FG)

    # Down arrow: vertical bar + solid triangle head.
    ax = round(780 * s)
    head_h = round(96 * s)
    head_w = round(216 * s)
    bar_bottom = y1 - head_h + stroke // 2
    d.line([(ax, y0 + r), (ax, bar_bottom)], fill=FG, width=stroke)
    d.polygon(
        [
            (ax - head_w // 2, y1 - head_h),
            (ax + head_w // 2, y1 - head_h),
            (ax, y1),
        ],
        fill=FG,
    )
    return im


def save_png(master: Image.Image, name: str, size: int) -> None:
    img = master.resize((size, size), Image.LANCZOS) if master.size != (size, size) else master
    img.save(os.path.join(HERE, name))


def save_ico(master: Image.Image) -> None:
    master.save(
        os.path.join(HERE, "icon.ico"),
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )


def save_icns(master: Image.Image) -> None:
    """Minimal ICNS writer: modern types embed PNG directly (macOS 10.7+)."""
    png = {s: io.BytesIO() for s in (16, 32, 64, 128, 256, 512, 1024)}
    for s, buf in png.items():
        master.resize((s, s), Image.LANCZOS).save(buf, format="PNG")

    chunks = b""
    for type_code, s in [
        ("icp4", 16), ("icp5", 32),          # small sizes: legacy PNG-in-icns
        ("ic07", 128), ("ic08", 256), ("ic09", 512), ("ic10", 1024),
        ("ic11", 32), ("ic12", 64),          # 16pt@2x / 32pt@2x
        ("ic13", 256), ("ic14", 512),        # 128pt@2x / 256pt@2x
    ]:
        data = png[s].getvalue()
        chunks += type_code.encode("ascii") + struct.pack(">I", len(data) + 8) + data

    out = b"icns" + struct.pack(">I", len(chunks) + 8) + chunks
    with open(os.path.join(HERE, "icon.icns"), "wb") as f:
        f.write(out)


def main() -> None:
    master = draw_mark(CANVAS)

    save_png(master, "32x32.png", 32)
    save_png(master, "128x128.png", 128)
    save_png(master, "128x128@2x.png", 256)
    save_png(master, "icon.png", 512)
    for name, size in [
        ("Square30x30Logo.png", 30),
        ("Square44x44Logo.png", 44),
        ("Square71x71Logo.png", 71),
        ("Square89x89Logo.png", 89),
        ("Square107x107Logo.png", 107),
        ("Square142x142Logo.png", 142),
        ("Square150x150Logo.png", 150),
        ("Square284x284Logo.png", 284),
        ("Square310x310Logo.png", 310),
        ("StoreLogo.png", 50),
    ]:
        save_png(master, name, size)

    save_ico(master)
    save_icns(master)
    print("icons written:", len(os.listdir(HERE)), "files in", HERE)


if __name__ == "__main__":
    main()
