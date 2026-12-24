#!/usr/bin/env python3
"""Animate an HQ poster still into a truly seamless 10s loop.

1080x1920 native render (no 720p upscale), 24fps, 240 frames, yuv420p
limited-range bt709, crf19. Every motion term is periodic with an INTEGER
number of cycles per loop (zoom/pan Lissajous, 20-cycle beat pulse, glow /
saturation / vignette breathing, light sweep and scanline that wrap
off-screen, twinkle/float/bounce overlays, static grain), so
frame 239 -> frame 0 is an ordinary adjacent step: no crossfade ghosting
and no ping-pong reversal needed. Verified seam SSIM > 0.95 (see
docs/audits or the loop-seam fix report); mid-loop adjacent SSIM likewise.

Motion animates the poster itself (Ken Burns + beat pulse + bloom glow +
sweep) with theme-matched overlays (halftone/splatter for grunge/punk,
rotating sunburst for gold, scanline+rings for cyber-grid, bokeh/sparkle
for neon/vaporwave) kept out of the lower-center performer zone.

Usage: animate-poster-backgrounds.py <still.jpg> <out.mp4> [frames]
Streams raw frames to ffmpeg (low memory)."""
import sys, os, math, subprocess, hashlib
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H, FPS, N = 1080, 1920, 24, 240

# theme: glow, sweep tint strength, saturation pulse, rgb-shift px,
#        halftone, splat, bokeh, sparkles, scanline, rays, rings
THEMES = {
    'grunge':    dict(glow=.06, sweep=.5, sat=.02, rgb=2, halftone=1, splat=1, bokeh=0, sparkle=6,  scan=0, rays=0, rings=0),
    'pink-punk': dict(glow=.06, sweep=.5, sat=.03, rgb=2, halftone=1, splat=1, bokeh=0, sparkle=8,  scan=0, rays=0, rings=0),
    'neon':      dict(glow=.22, sweep=.8, sat=.06, rgb=0, halftone=0, splat=0, bokeh=6, sparkle=10, scan=0, rays=0, rings=1),
    'cyber':     dict(glow=.20, sweep=.7, sat=.05, rgb=0, halftone=0, splat=0, bokeh=3, sparkle=8,  scan=1, rays=0, rings=1),
    'gold':      dict(glow=.14, sweep=1.0, sat=.04, rgb=0, halftone=0, splat=0, bokeh=7, sparkle=10, scan=0, rays=1, rings=0),
    'vaporwave': dict(glow=.18, sweep=.8, sat=.07, rgb=0, halftone=0, splat=0, bokeh=5, sparkle=10, scan=1, rays=0, rings=1),
}
DEFAULT_THEME = dict(glow=.14, sweep=.7, sat=.04, rgb=0, halftone=0, splat=0,
                     bokeh=5, sparkle=8, scan=0, rays=0, rings=0)


def theme_for(name):
    for key, th in THEMES.items():
        if key in name:
            return th
    return DEFAULT_THEME


def palette(img):
    q = img.resize((90, 160)).convert('RGB').quantize(colors=8, method=Image.MEDIANCUT).convert('RGB')
    cols = {}
    for px in q.getdata():
        if max(px) - min(px) > 40 and 40 < sum(px) < 680:
            cols[px] = cols.get(px, 0) + 1
    top = sorted(cols, key=cols.get, reverse=True)
    while len(top) < 4:
        top.append((0, 194, 209))
    return top[:4]


def ring_sprite(color, size=760):
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(im); c = size // 2
    for i, r in enumerate(range(c - 10, 80, -62)):
        for k in range(6):  # 6-fold symmetric: 60deg rotation == identity
            a0 = k * 60 + i * 13
            d.arc([c - r, c - r, c + r, c + r], start=a0, end=a0 + 38,
                  fill=color + (max(150 - i * 20, 36),), width=16)
            x, y = c + r * math.cos(math.radians(a0)), c + r * math.sin(math.radians(a0))
            d.ellipse([x - 14, y - 14, x + 14, y + 14], fill=color + (180,))
    return im


def star_sprite(color, size=150):
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(im); c = size / 2; pts = []
    for i in range(8):
        ang = i * math.pi / 4; r = c - 4 if i % 2 == 0 else c * 0.22
        pts.append((c + r * math.cos(ang), c + r * math.sin(ang)))
    d.polygon(pts, fill=color + (255,))
    return im.filter(ImageFilter.GaussianBlur(1.2))


def splat_sprite(color, size=560, seed=3):
    r = np.random.default_rng(seed)
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(im); c = size / 2
    for _ in range(26):
        ang = r.uniform(0, 2 * math.pi); dist = r.uniform(0, c * 0.72); rad = r.uniform(18, 84)
        x, y = c + dist * math.cos(ang), c + dist * math.sin(ang)
        d.ellipse([x - rad, y - rad, x + rad, y + rad], fill=color + (130,))
    return im.filter(ImageFilter.GaussianBlur(2))


def bokeh_sprite(color, size=340):
    y, x = np.mgrid[0:size, 0:size]
    dist = np.sqrt((x - size / 2) ** 2 + (y - size / 2) ** 2) / (size / 2)
    arr = np.zeros((size, size, 4), dtype=np.uint8); arr[..., :3] = color
    arr[..., 3] = (np.clip(1 - dist, 0, 1) ** 2 * 105).astype(np.uint8)
    return Image.fromarray(arr)


def halftone_patch(color, w=1180, h=620):
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    for gy in range(24, h, 48):
        for gx in range(24, w, 48):
            r = 5 + 12 * (0.5 + 0.5 * math.sin(gx / 180.0 + gy / 120.0))
            d.ellipse([gx - r, gy - r, gx + r, gy + r], fill=color + (86,))
    return im


def rays_sprite(color, size=1700, rays=24):
    """Translucent sunburst; rotating by 360/rays over the loop is seamless."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    ang = np.arctan2(y - size / 2, x - size / 2)
    dist = np.sqrt((x - size / 2) ** 2 + (y - size / 2) ** 2) / (size / 2)
    wedge = (0.5 + 0.5 * np.cos(ang * rays)) ** 3
    alpha = wedge * np.clip(1 - dist, 0, 1) ** 1.5 * 120
    arr = np.zeros((size, size, 4), dtype=np.uint8); arr[..., :3] = color
    arr[..., 3] = alpha.astype(np.uint8)
    return Image.fromarray(arr)


_cache = {}
def paste(base, spr, cx, cy, scale=1.0, angle=0.0, alpha=1.0):
    angle = round(angle / 0.25) * 0.25
    key = (id(spr), round(scale, 3), round(angle * 4) % 1440, round(alpha, 3))
    s = _cache.get(key)
    if s is None:
        s = spr
        if scale != 1.0:
            s = s.resize((max(2, int(s.width * scale)), max(2, int(s.height * scale))), Image.BILINEAR)
        if angle:
            s = s.rotate(angle, resample=Image.BICUBIC)
        if alpha < 1.0:
            s = s.copy(); s.putalpha(s.getchannel('A').point(lambda v: int(v * alpha)))
        if len(_cache) > 900:
            _cache.clear()
        _cache[key] = s
    base.paste(s, (int(cx - s.width / 2), int(cy - s.height / 2)), s)


def animate(src, out, frames=N):
    _cache.clear()
    name = os.path.basename(src)
    th = theme_for(name)
    seed = int(hashlib.md5(name.encode()).hexdigest()[:6], 16)
    rng = np.random.default_rng(seed)
    still = Image.open(src).convert('RGB')
    if still.size != (W, H):  # cover-crop any still to 1080x1920
        s = max(W / still.width, H / still.height)
        still = still.resize((round(still.width * s), round(still.height * s)), Image.LANCZOS)
        x, y = (still.width - W) // 2, (still.height - H) // 2
        still = still.crop((x, y, x + W, y + H))
    pal = palette(still)
    # 1.25x overscan so the affine zoom/pan resamples down, not up
    base_img = still.resize((1350, 2400), Image.LANCZOS)

    # static bloom layer: blurred bright-pass of the still
    small = np.asarray(still.resize((270, 480)), dtype=np.float32)
    glow_img = Image.fromarray(np.clip(small - 95, 0, 255).astype(np.uint8)) \
        .filter(ImageFilter.GaussianBlur(9)).resize((W, H), Image.BILINEAR)
    glow = np.asarray(glow_img, dtype=np.float32)

    # precomputed maps: vignette, diagonal sweep bins, grain cycle
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    vign = np.clip(((xx - W / 2) / (W * 0.72)) ** 2 + ((yy - H / 2) / (H * 0.72)) ** 2, 0, 1)
    diag = (xx / W * 0.72 + yy / H * 0.28)
    diag_bin = np.clip((diag * 511).astype(np.int32), 0, 511)
    bin_centers = (np.arange(512, dtype=np.float32) + 0.5) / 512.0
    # Static grain: a per-frame grain cycle decorrelates the two IDR frames
    # at the seam (SSIM ~0.90 despite ~1 gray-level mean diff) and burns
    # bitrate; one fixed pattern is predicted perfectly and seams cleanly.
    grain = np.random.default_rng(7000).normal(0, 0.7, (H // 2, W // 2)).astype(np.float32)
    sweep_tint = np.array(pal[0], dtype=np.float32) * 0.35 + 165.0

    ring = ring_sprite(pal[0]) if th['rings'] else None
    rays = rays_sprite(pal[0]) if th['rays'] else None
    splat = splat_sprite(pal[0], seed=seed % 97) if th['splat'] else None
    halftone = halftone_patch(pal[1]) if th['halftone'] else None
    star, star_c = star_sprite((255, 255, 255)), star_sprite(pal[2], 130)
    bokehs = [bokeh_sprite(pal[i % 4], int(rng.uniform(240, 460))) for i in range(th['bokeh'])]
    bpos = [(rng.uniform(60, 1020), rng.uniform(80, 1150), rng.uniform(0, 6.28),
             int(rng.integers(1, 3))) for _ in bokehs]
    stars = []
    while len(stars) < th['sparkle']:  # keep clear of lower-center performer zone
        sx, sy = rng.uniform(50, 1030), rng.uniform(50, 1250)
        if 250 < sx < 830 and sy > 620:
            continue
        stars.append((sx, sy, math.pi / 2 + rng.uniform(-0.35, 0.35), int(rng.integers(2, 4))))

    proc = subprocess.Popen(
        ['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
         '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
         '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p',
         '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '19',
         '-maxrate', '7M', '-bufsize', '14M', '-g', '48', '-profile:v', 'high',
         '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
         '-color_range', 'tv', '-movflags', '+faststart', '-threads', '2', out],
        stdin=subprocess.PIPE)
    tmp = np.empty((H, W, 3), dtype=np.float32)
    factor = np.empty((H, W), dtype=np.float32)
    try:
        for f in range(frames):
            t = f / N; ph = 2 * math.pi * t  # period is N even for smoke tests
            beat = (0.5 + 0.5 * math.sin(2 * math.pi * 20 * t - math.pi / 2)) ** 2
            mag = 1.057 - 0.015 * math.cos(ph) + 0.0035 * beat  # magnification vs still
            s = 1.25 / mag  # affine step in overscan pixels
            panx, pany = 7 - 7 * math.cos(ph), 17 * math.cos(ph)
            cx, cy = 1350 / 2 + panx * 1.25, 2400 / 2 + pany * 1.25
            # Lanczos box-resize (area-aware) instead of affine bicubic:
            # affine downsampling aliases halftone/texture into per-frame
            # shimmer that wrecks seam SSIM and burns bitrate.
            frame = base_img.resize(
                (W, H), Image.LANCZOS,
                box=(cx - s * W / 2, cy - s * H / 2, cx + s * W / 2, cy + s * H / 2))
            if halftone is not None:
                off = int(12 * (1 - math.cos(ph)))
                ht = halftone.crop((off, 0, off + W, 620)); frame.paste(ht, (0, 0), ht)
            if rays is not None:  # one ray period (15 deg) per loop
                paste(frame, rays, 540, 620, 1.0, angle=7.5 + 15 * t,
                      alpha=0.55 - 0.25 * math.cos(2 * ph))
            if ring is not None:
                paste(frame, ring, 940, 300, 1.0, angle=30 + 60 * t, alpha=0.42)
                paste(frame, ring, 110, 1080, 0.62, angle=30 - 60 * t, alpha=0.34)
            if splat is not None:
                paste(frame, splat, 900, 430, 1.0 + 0.07 * (0.5 - 0.5 * math.cos(2 * ph)),
                      angle=12 * (0.5 - 0.5 * math.cos(2 * ph)) - 6, alpha=0.55)
            for spr, (bx, by, bp, bc) in zip(bokehs, bpos):
                paste(frame, spr, bx + 26 * math.sin(ph * bc + bp),
                      by + 32 * math.cos(ph * bc + bp), 1.0, alpha=0.65)
            for i, (sx, sy, sp, sc) in enumerate(stars):
                tw = 0.5 + 0.5 * math.sin(ph * sc + sp)
                paste(frame, star if i % 2 else star_c, sx, sy,
                      0.5 + 0.45 * tw, angle=30 * math.sin(ph * sc + sp),
                      alpha=0.25 + 0.75 * tw)
            arr = np.asarray(frame)
            a = arr.astype(np.float32)
            if th['rgb']:  # periodic sub-pixel chromatic pulse, integer cycles
                sh = -0.8 * th['rgb'] * math.cos(4 * ph)
                whole, frac = int(math.floor(abs(sh))), abs(sh) % 1.0
                for ch, sgn in ((0, 1), (2, -1)):
                    d = sgn * (1 if sh >= 0 else -1)
                    base = np.roll(a[..., ch], d * whole, axis=1)
                    a[..., ch] = base * (1 - frac) + np.roll(base, d, axis=1) * frac
            if th['glow']:
                np.multiply(glow, th['glow'] * (0.75 - 0.45 * math.cos(2 * ph)), out=tmp)
                a += tmp
            if th['sweep']:  # wraps off-screen: gaussian ~0 at both ends
                pos = -0.42 + 1.84 * ((2 * t) % 1.0)
                lut = np.exp(-((bin_centers - pos) ** 2) / (2 * 0.075 ** 2)) * (30 * th['sweep'])
                np.take(lut, diag_bin, out=factor)
                for ch in range(3):
                    a[..., ch] += factor * (sweep_tint[ch] / 255.0)
            if th['scan']:  # horizontal scanline, wraps off-screen
                ypos = -90 + (H + 180) * ((2 * t) % 1.0)
                rows = np.exp(-((np.arange(H, dtype=np.float32) - ypos) ** 2) / (2 * 42.0 ** 2)) * 16
                a += rows[:, None, None] * (sweep_tint / 255.0)
            if th['sat']:
                np.mean(a, axis=2, out=factor)
                a -= factor[..., None]
                a *= 1.0 - th['sat'] * math.cos(2 * ph)
                a += factor[..., None]
            bright = 1.0 - 0.018 * math.cos(ph)
            np.multiply(vign, -bright * (0.10 - 0.03 * math.cos(ph)), out=factor)
            factor += bright
            a *= factor[..., None]
            gr = grain
            a[0::2, 0::2] += gr[..., None]; a[0::2, 1::2] += gr[..., None]
            a[1::2, 0::2] += gr[..., None]; a[1::2, 1::2] += gr[..., None]
            proc.stdin.write(np.clip(a, 0, 255).astype(np.uint8).tobytes())
    finally:
        proc.stdin.close(); proc.wait()
    if proc.returncode != 0:
        raise SystemExit(f'ffmpeg failed {proc.returncode}')


if __name__ == '__main__':
    animate(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else N)
    print('done', sys.argv[2], os.path.getsize(sys.argv[2]))
