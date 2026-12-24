#!/usr/bin/env python3
"""Fix yuvj420p (full-range, bt470bg-tagged) animated poster loops.

The catalogued animated-poster-hq loops were encoded full-range
(yuvj420p, color_range=pc) with color_space=bt470bg and unknown
transfer/primaries — inconsistent with the sRGB poster stills they
animate and with every other plate (limited-range BT.709). Through
AVAssetImageGenerator -> CIImage(cgImage:) that risks a matrix/range
misread (washed blacks / hue shift vs the still).

This converts each catalogued loop to H.264 High yuv420p,
limited range, BT.709 tagged, converting range+matrix properly
(scale in_range=full in_color_matrix=bt470 -> out limited/bt709,
preserving the decoded RGB), crf 17. Originals are archived to
~/workspace/mvmt-archive-backgrounds/animated-yuvj420p-2026-12-24/.
Files already yuv420p/tv are skipped. ffprobe-verified.
"""
import json, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(ROOT, "assets/backgrounds/animated-poster-hq")
ARCHIVE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/animated-yuvj420p-2026-12-24")
# Catalogued in src/lib/backgrounds.ts ANIMATED_POSTER_BACKGROUNDS.
FILES = [
    "grunge-halftone-splatter-loop.mp4",
    "purple-neon-graffiti-loop.mp4",
    "cyan-cyber-grid-loop.mp4",
    "gold-luxury-hiphop-loop.mp4",
    "pink-punk-zine-loop.mp4",
    "purple-vaporwave-loop.mp4",
]


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries",
         "stream=codec_name,profile,width,height,pix_fmt,color_range,"
         "color_space,nb_frames",
         "-of", "json", path], capture_output=True, text=True)
    return json.loads(out.stdout)["streams"][0] if not out.returncode else None


def main():
    os.makedirs(ARCHIVE, exist_ok=True)
    for name in FILES:
        path = os.path.join(DIR, name)
        s = probe(path)
        if s["pix_fmt"] == "yuv420p" and s["color_range"] == "tv":
            print(f"{name}: already yuv420p/tv, skip")
            continue
        print(f"{name}: {s['pix_fmt']}/{s['color_range']}/"
              f"{s['color_space']} -> yuv420p/tv/bt709", flush=True)
        tmp = path + ".rangefix.mp4"
        cmd = ["ffmpeg", "-v", "error", "-y", "-threads", "1", "-i", path,
               "-vf", "scale=in_range=full:in_color_matrix=bt470:"
                      "out_range=limited:out_color_matrix=bt709,"
                      "format=yuv420p",
               "-an", "-c:v", "libx264", "-preset", "fast",
               "-profile:v", "high", "-crf", "17",
               "-color_primaries", "bt709", "-color_trc", "bt709",
               "-colorspace", "bt709", "-color_range", "tv",
               "-movflags", "+faststart", "-threads", "1", tmp]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError(f"{name}: {r.stderr[-400:]}")
        v = probe(tmp)
        assert (v["pix_fmt"], v["color_range"], v["color_space"]) == \
            ("yuv420p", "tv", "bt709"), v
        assert (v["width"], v["height"], v["nb_frames"]) == \
            (s["width"], s["height"], s["nb_frames"]), (s, v)
        arc = os.path.join(ARCHIVE, name)
        if not os.path.exists(arc):
            os.rename(path, arc)
        else:
            os.remove(path)
        os.rename(tmp, path)
        print(f"  {os.path.getsize(arc)/1e6:.2f} MB -> "
              f"{os.path.getsize(path)/1e6:.2f} MB verified", flush=True)


if __name__ == "__main__":
    main()
