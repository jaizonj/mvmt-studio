#!/usr/bin/env python3
"""Original procedural poster backgrounds for MVMT Studio Poster Mode.

All artwork is drawn from scratch with Pillow primitives (shapes, dots,
splatter, skyline, boombox, bokeh) — no reference image is copied or
traced. Deterministic (fixed seeds) so re-running reproduces the exact
assets. Centre of each frame is kept comparatively clear: the masked
subject stands there.

HI-RES RE-RENDER (docs/HQ-EXPORT.md): the design space stays
1080x1920 logical units, but every variant is DRAWN at final pixel
scale (S = output/design), never upscaled from the 1080 file:
  - vertical   2160x3840 (S=3 supersample, Lanczos to 2160 wide)
  - horizontal 3840x2160 (S=3840/1080 drawn full-height, then a
    centre-band crop at a per-poster anchor — true procedural
    pixels across the whole 3840 width, composition = the band
    that carries the poster's hero elements)
A deterministic detail pass (fine grain, edge sparkles, micro
halftone) runs at final resolution, so detail density scales with
the output instead of being stretched. The old 1080x1920 plain +
detailed files are archived under
assets/backgrounds/archive/posters-graphic-1080/ (unreferenced).

Output: assets/backgrounds/posters-graphic/*-hires-detailed-{vertical,horizontal}.jpg
        + hires-manifest.json (dims/bytes/sha256 per variant)
Run:    python3 scripts/generate-poster-backgrounds.py
"""
import hashlib
import json
import math
import os
import random

from PIL import Image, ImageDraw, ImageFilter

W, H = 1080, 1920  # design space (logical units)
S = 3  # draw scale: canvas is W*S x H*S, set per variant in render()
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "backgrounds", "posters-graphic")


def canvas(top, bottom):
    """Vertical gradient canvas at supersampled size."""
    img = Image.new("RGB", (round(W * S), round(H * S)), top)
    d = ImageDraw.Draw(img, "RGBA")
    for y in range(round(H * S)):
        t = y / (H * S - 1)
        d.line([(0, y), (W * S, y)], fill=tuple(
            round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,))
    return img


MANIFEST = []


def detail_pass(img, seed):
    """Final-resolution detail: fine grain everywhere (low alpha),
    sparkles + micro-halftone toward the edges so the subject zone
    stays comparatively clear. Counts scale with megapixels."""
    rng = random.Random(seed)
    w, h = img.size
    mp = w * h / 1_000_000
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for _ in range(int(7000 * mp)):
        x, y = rng.uniform(0, w), rng.uniform(0, h)
        v = rng.choice([0, 255])
        d.point((x, y), fill=(v, v, v, rng.randint(8, 34)))
    for _ in range(int(260 * mp)):
        # Edge-biased sparkles: reject the central subject ellipse.
        for _try in range(8):
            x, y = rng.uniform(0, w), rng.uniform(0, h)
            if ((x - w / 2) / (w * 0.34)) ** 2 + ((y - h / 2) / (h * 0.36)) ** 2 > 1:
                break
        r = rng.uniform(1.5, 4.5) * (w / 2160)
        a = rng.randint(50, 150)
        d.line([(x - r * 2.4, y), (x + r * 2.4, y)], fill=(255, 255, 255, a), width=max(1, int(r * 0.5)))
        d.line([(x, y - r * 2.4), (x, y + r * 2.4)], fill=(255, 255, 255, a), width=max(1, int(r * 0.5)))
    pitch = max(18, int(w * 0.021))
    for (ox, oy) in [(0, 0), (w, 0), (0, h), (w, h)]:
        for row in range(7):
            for col in range(7):
                x = ox + (col - 3) * pitch * (1 if ox == 0 else -1) + (pitch if ox == 0 else -pitch)
                y = oy + (row - 3) * pitch * (1 if oy == 0 else -1) + (pitch if oy == 0 else -pitch)
                r = pitch * 0.16 * (1 - (row + col) / 16)
                if r > 1:
                    d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, 46))
    return Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")


def save(img, name, out_w, out_h, crop_anchor=0.5, seed=0):
    """Resize drawn canvas to out_w wide (Lanczos), crop the
    out_h band at crop_anchor of the excess height, detail, save."""
    os.makedirs(OUT, exist_ok=True)
    scaled_h = round(img.height * out_w / img.width)
    img = img.resize((out_w, scaled_h), Image.LANCZOS)
    if scaled_h > out_h:
        top = round((scaled_h - out_h) * crop_anchor)
        img = img.crop((0, top, out_w, top + out_h))
    img = detail_pass(img, seed)
    path = os.path.join(OUT, name)
    img.save(path, "JPEG", quality=90)
    data = open(path, "rb").read()
    MANIFEST.append({
        "file": name, "width": out_w, "height": out_h, "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "source": "procedural re-render at final scale (no upscale)",
    })
    print(path, out_w, out_h, len(data))


def splatter(d, rng, cx, cy, radius, color, drops=90):
    """Paint splatter: blobby core + radiating droplets + speckles."""
    for _ in range(14):
        a, r = rng.uniform(0, math.tau), rng.uniform(0, radius * 0.45)
        x, y = cx + math.cos(a) * r, cy + math.sin(a) * r * 0.8
        rr = rng.uniform(radius * 0.18, radius * 0.42)
        d.ellipse([x - rr, y - rr * 0.8, x + rr, y + rr * 0.8], fill=color)
    for _ in range(drops):
        a, r = rng.uniform(0, math.tau), radius * rng.uniform(0.35, 1.35) ** 1.4
        x, y = cx + math.cos(a) * r, cy + math.sin(a) * r * 0.82
        rr = max(2.0, radius * 0.05 * (1.25 - r / (radius * 1.4)) * rng.uniform(0.4, 1.3))
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=color)


def halftone(d, x0, y0, cols, rows, pitch, max_r, color, phase=0.0):
    """Halftone dot field, radius swelling diagonally."""
    for row in range(rows):
        for col in range(cols):
            t = (col / max(cols - 1, 1) + row / max(rows - 1, 1)) / 2
            r = max_r * (0.15 + 0.85 * abs(math.sin(t * math.pi + phase)))
            x = x0 + col * pitch + (pitch / 2 if row % 2 else 0)
            y = y0 + row * pitch
            d.ellipse([x - r, y - r, x + r, y + r], fill=color)


def grunge_halftone():
    rng = random.Random(20261224)
    img = canvas((243, 234, 216), (226, 208, 178))  # warm paper
    d = ImageDraw.Draw(img, "RGBA")
    ink, magenta, teal, mustard = (24, 22, 26, 255), (224, 42, 110, 235), (0, 160, 175, 235), (240, 178, 40, 235)
    # Torn diagonal colour bands top + bottom (centre stays paper-clear).
    d.polygon([(0, 0), (W * S, 0), (W * S, 300 * S), (0, 520 * S)], fill=ink)
    d.polygon([(0, 470 * S), (W * S, 260 * S), (W * S, 330 * S), (0, 545 * S)], fill=magenta)
    d.polygon([(0, H * S), (W * S, H * S), (W * S, 1560 * S), (0, 1740 * S)], fill=teal)
    d.polygon([(0, 1700 * S), (W * S, 1525 * S), (W * S, 1595 * S), (0, 1775 * S)], fill=mustard)
    # Halftone fields bleeding in from the corners.
    halftone(d, -20 * S, 40 * S, 15, 11, 46 * S, 15 * S, (243, 234, 216, 200))
    halftone(d, 430 * S, 1330 * S, 16, 9, 46 * S, 14 * S, (24, 22, 26, 170), phase=0.6)
    halftone(d, -30 * S, 980 * S, 9, 12, 44 * S, 12 * S, (224, 42, 110, 150), phase=1.2)
    # Splatter clusters at the edges.
    splatter(d, rng, 120 * S, 640 * S, 150 * S, magenta)
    splatter(d, rng, 980 * S, 1180 * S, 165 * S, ink)
    splatter(d, rng, 920 * S, 420 * S, 105 * S, mustard, drops=60)
    splatter(d, rng, 150 * S, 1500 * S, 95 * S, teal, drops=55)
    # Scratch strokes + paper grain.
    for _ in range(46):
        x, y = rng.uniform(0, W * S), rng.choice([rng.uniform(0, 520 * S), rng.uniform(1400 * S, H * S)])
        ln, a = rng.uniform(30, 190) * S, rng.uniform(-0.5, 0.5)
        d.line([(x, y), (x + math.cos(a) * ln, y + math.sin(a) * ln)],
               fill=(255, 255, 255, rng.randint(28, 80)), width=int(rng.randint(2, 5) * S))
    for _ in range(9000):
        x, y = rng.uniform(0, W * S), rng.uniform(0, H * S)
        v = rng.randint(0, 60)
        d.point((x, y), fill=(v, v, v, rng.randint(10, 42)))
    return img


def boombox(d, cx, cy, w):
    """Flat original boombox: body, handle, antenna, speakers, deck."""
    h = w * 0.62
    x0, y0, x1, y1 = cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2
    ink, body, accent, cream = (16, 14, 24, 255), (238, 84, 44, 255), (0, 194, 209, 255), (246, 238, 220, 255)
    # Antenna + handle behind the body.
    d.line([(x1 - w * 0.10, y0), (x1 + w * 0.22, y0 - h * 0.85)], fill=cream, width=int(10 * S))
    d.ellipse([x1 + w * 0.22 - 16 * S, y0 - h * 0.85 - 16 * S,
               x1 + w * 0.22 + 16 * S, y0 - h * 0.85 + 16 * S], fill=accent)
    d.rounded_rectangle([cx - w * 0.30, y0 - h * 0.30, cx + w * 0.30, y0 + h * 0.06],
                        radius=int(26 * S), outline=cream, width=int(14 * S))
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(34 * S), fill=body, outline=ink, width=int(12 * S))
    d.rectangle([x0, y0, x1, y0 + h * 0.20], fill=ink)  # tuner strip
    for i in range(9):  # tuner ticks
        x = x0 + w * (0.08 + i * 0.105)
        d.line([(x, y0 + h * 0.05), (x, y0 + h * 0.15)], fill=cream, width=int(5 * S))
    d.line([(cx + w * 0.12, y0 + h * 0.03), (cx + w * 0.12, y0 + h * 0.17)], fill=accent, width=int(9 * S))
    for sx in (cx - w * 0.30, cx + w * 0.30):  # speakers
        for r, fill in ((0.185, ink), (0.145, cream), (0.095, ink), (0.045, accent)):
            rr = w * r
            d.ellipse([sx - rr, cy + h * 0.08 - rr, sx + rr, cy + h * 0.08 + rr], fill=fill)
    # Cassette deck + reels.
    dw, dh = w * 0.26, h * 0.34
    d.rounded_rectangle([cx - dw / 2, cy - h * 0.02, cx + dw / 2, cy - h * 0.02 + dh],
                        radius=int(16 * S), fill=cream, outline=ink, width=int(9 * S))
    for rx in (cx - dw * 0.24, cx + dw * 0.24):
        rr = dw * 0.13
        d.ellipse([rx - rr, cy + h * 0.15 - rr, rx + rr, cy + h * 0.15 + rr], outline=ink, width=int(8 * S))
        for k in range(3):
            a = k * math.tau / 3
            d.line([(rx, cy + h * 0.15), (rx + math.cos(a) * rr, cy + h * 0.15 + math.sin(a) * rr)],
                   fill=ink, width=int(6 * S))
    for i in range(5):  # buttons
        bx = cx - w * 0.16 + i * w * 0.08
        d.rounded_rectangle([bx - w * 0.028, y1 - h * 0.13, bx + w * 0.028, y1 - h * 0.04],
                            radius=int(8 * S), fill=ink)


def graffiti_boombox_city():
    rng = random.Random(19870914)
    img = canvas((38, 24, 78), (12, 10, 34))  # dusk violet
    d = ImageDraw.Draw(img, "RGBA")
    for _ in range(260):  # stars
        x, y, r = rng.uniform(0, W * S), rng.uniform(0, 900 * S), rng.uniform(1.5, 4) * S
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, rng.randint(70, 220)))
    # Spray-paint arcs + drips behind the skyline.
    for (cx, cy, r, col) in [(180, 430, 300, (224, 42, 110, 120)), (920, 360, 260, (0, 194, 209, 110)),
                             (560, 240, 200, (240, 178, 40, 90))]:
        d.arc([(cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S], start=200, end=520, fill=col, width=int(46 * S))
    for _ in range(60):
        x, y = rng.uniform(0, W * S), rng.uniform(120 * S, 700 * S)
        ln = rng.uniform(20, 130) * S
        d.line([(x, y), (x, y + ln)], fill=rng.choice([(224, 42, 110, 90), (0, 194, 209, 90), (255, 255, 255, 60)]),
               width=int(rng.randint(3, 7) * S))
    # Skyline silhouettes, two depths, lit windows.
    for base, col, lo, hi in [(1330, (30, 22, 58, 255), 260, 620), (1520, (16, 13, 36, 255), 180, 460)]:
        x = -40
        while x < W + 40:
            bw, bh = rng.uniform(90, 190), rng.uniform(lo, hi)
            d.rectangle([x * S, (base - bh) * S, (x + bw) * S, base * S], fill=col)
            if rng.random() < 0.4:  # water tower / antenna nub
                d.rectangle([(x + bw * 0.4) * S, (base - bh - 46) * S, (x + bw * 0.6) * S, (base - bh) * S], fill=col)
            for _ in range(int(bw * bh / 5200)):
                wx, wy = x + rng.uniform(10, bw - 22), base - rng.uniform(24, bh - 24)
                d.rectangle([wx * S, wy * S, (wx + 11) * S, (wy + 15) * S],
                            fill=rng.choice([(255, 205, 92, 235), (160, 235, 245, 200), (255, 255, 255, 150)]))
            x += bw + rng.uniform(4, 26)
    # Ground band + boombox hero low-centre (subject stands above it).
    d.rectangle([0, 1500 * S, W * S, H * S], fill=(10, 8, 26, 255))
    d.ellipse([140 * S, 1690 * S, 940 * S, 1830 * S], fill=(0, 0, 0, 140))
    boombox(d, W * S / 2, 1625 * S, 700 * S)
    # Music notes as plain shapes (stem + head), spray colours.
    for (x, y, col) in [(150, 900, (0, 194, 209, 255)), (905, 820, (224, 42, 110, 255)), (840, 1080, (240, 178, 40, 255))]:
        d.ellipse([(x - 34) * S, (y - 24) * S, (x + 34) * S, (y + 24) * S], fill=col)
        d.line([((x + 30) * S, y * S), ((x + 30) * S, (y - 130) * S)], fill=col, width=int(13 * S))
        d.polygon([((x + 30) * S, (y - 130) * S), ((x + 96) * S, (y - 96) * S), ((x + 30) * S, (y - 58) * S)], fill=col)
    return img


def bokeh_dj_party():
    rng = random.Random(20140607)
    img = canvas((26, 10, 48), (6, 4, 18))  # club dark
    # Light beams from the top corners, softened.
    beams = Image.new("RGBA", (round(W * S), round(H * S)), (0, 0, 0, 0))
    bd = ImageDraw.Draw(beams)
    for (x, col) in [(60, (0, 194, 209, 66)), (W - 60, (224, 42, 110, 66)), (W // 2, (140, 90, 255, 44))]:
        bd.polygon([(x * S, 0), ((x - 330) * S, 1250 * S), ((x + 330) * S, 1250 * S)], fill=col)
    img.paste(Image.alpha_composite(img.convert("RGBA"), beams.filter(ImageFilter.GaussianBlur(30 * S))).convert("RGB"), (0, 0))
    # Bokeh: blurred translucent discs, denser at edges/top.
    layer = Image.new("RGBA", (round(W * S), round(H * S)), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    palette = [(0, 194, 209), (224, 42, 110), (240, 178, 40), (150, 100, 255), (255, 255, 255)]
    for _ in range(150):
        edge = rng.random() < 0.72
        x = rng.choice([rng.uniform(-60, 300), rng.uniform(W - 300, W + 60)]) if edge else rng.uniform(0, W)
        y = rng.uniform(-40, 1350)
        r = rng.uniform(14, 92)
        col = rng.choice(palette)
        ld.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S],
                   fill=col + (rng.randint(26, 96),), outline=col + (rng.randint(60, 140),), width=int(3 * S))
    img.paste(Image.alpha_composite(img.convert("RGBA"), layer.filter(ImageFilter.GaussianBlur(7 * S))).convert("RGB"), (0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    # Confetti specks.
    for _ in range(340):
        x, y = rng.uniform(0, W * S), rng.uniform(0, 1400 * S)
        col = rng.choice(palette) + (rng.randint(90, 210),)
        d.rectangle([x, y, x + rng.uniform(4, 11) * S, y + rng.uniform(2, 5) * S], fill=col)
    # DJ deck silhouette along the bottom: two platters + mixer.
    d.rectangle([0, 1580 * S, W * S, H * S], fill=(8, 6, 20, 255))
    d.rectangle([0, 1580 * S, W * S, 1592 * S], fill=(0, 194, 209, 200))
    for cx in (255, 825):
        for r, col in [(168, (22, 18, 42, 255)), (128, (34, 28, 64, 255)), (52, (224, 42, 110, 255)), (16, (246, 238, 220, 255))]:
            d.ellipse([(cx - r) * S, (1735 - r * 0.42) * S, (cx + r) * S, (1735 + r * 0.42) * S], fill=col)
        d.arc([(cx - 150) * S, (1735 - 63) * S, (cx + 150) * S, (1735 + 63) * S], 200, 330,
              fill=(255, 255, 255, 170), width=int(6 * S))
    d.rounded_rectangle([445 * S, 1635 * S, 635 * S, 1835 * S], radius=int(18 * S), fill=(22, 18, 42, 255))
    for i in range(4):  # mixer faders + glowing knobs
        x = 478 + i * 42
        d.line([(x * S, 1690 * S), (x * S, 1790 * S)], fill=(120, 130, 160, 255), width=int(5 * S))
        fy = 1690 + rng.uniform(10, 90)
        d.rectangle([(x - 13) * S, fy * S, (x + 13) * S, (fy + 12) * S], fill=(246, 238, 220, 255))
        d.ellipse([(x - 9) * S, 1652 * S, (x + 9) * S, 1670 * S],
                  fill=rng.choice([(0, 194, 209, 255), (240, 178, 40, 255), (224, 42, 110, 255)]))
    # Headphones resting centre-top of the deck (band + cups).
    d.arc([440 * S, 1390 * S, 640 * S, 1620 * S], 180, 360, fill=(246, 238, 220, 255), width=int(17 * S))
    for cx in (440, 640):
        d.rounded_rectangle([(cx - 34) * S, 1485 * S, (cx + 34) * S, 1605 * S], radius=int(26 * S), fill=(224, 42, 110, 255))
    return img


POSTERS = [
    ("grunge-halftone-splatter", grunge_halftone, 0.5, 101),
    ("graffiti-boombox-city", graffiti_boombox_city, 0.90, 202),
    ("bokeh-dj-party", bokeh_dj_party, 0.95, 303),
]


def render():
    global S
    for name, fn, anchor, seed in POSTERS:
        S = 3  # 3240x5760 drawn, Lanczos to 2160x3840
        save(fn(), f"{name}-hires-detailed-vertical.jpg", 2160, 3840, seed=seed)
        S = 3840 / W  # drawn at full 3840 width, band-cropped
        save(fn(), f"{name}-hires-detailed-horizontal.jpg", 3840, 2160,
             crop_anchor=anchor, seed=seed + 1)
    manifest = {
        "set": "posters-graphic",
        "kind": "graphic-procedural-hires",
        "note": "True re-render at final scale; centre kept clear for masked subject. "
                "1080 plain/detailed predecessors archived in ../archive/posters-graphic-1080/.",
        "variants": MANIFEST,
    }
    with open(os.path.join(OUT, "hires-manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    print("manifest", len(MANIFEST), "variants")


if __name__ == "__main__":
    render()
