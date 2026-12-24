#!/usr/bin/env python3
"""Re-export ambient background loops (P0: 720p yuv444p may not decode).

Reads assets/backgrounds/ambient/manifest.json (Pexels source URLs +
seamless loop unit per scene), downloads the best available Pexels
variant (UHD 3840x2160 > UHD 2560x1440 > HD 1920x1080), and exports
ONE seamless loop unit per variant:

  vertical   1080x1920   horizontal 1920x1080
  H.264 High, yuv420p, limited range, BT.709 tagged, native fps
  (29.97->30 / 23.976->24), 1s crossfade seam (tail continuation
  faded into head), 1s GOP for plate random access, crf 23,
  maxrate 4.5 Mbps (bundle-size bound; first crf20/8M test
  file was 12.4 MB for 11s). Frame count is aligned so duration*30 is an
  integer (native plate buckets are 30fps, wrap is bucket-exact).

Outputs land in a staging dir; --install archives the originals to
~/workspace/mvmt-archive-backgrounds/ and moves the new files in,
then rewrites manifest.json. Resumable: verified staged files are
skipped. Verify = ffprobe codec/profile/pix_fmt/range/dims/frames.

Usage:
  python3 scripts/reexport-ambient.py [--install] [--only scene-id]
"""
import argparse, json, os, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AMBIENT = os.path.join(ROOT, "assets/backgrounds/ambient")
SCRATCH = os.path.expanduser("~/workspace/.scratch-ambient")
SRC_DIR = os.path.join(SCRATCH, "ambient-src")
OUT_DIR = os.path.join(SCRATCH, "ambient-out")
ARCHIVE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/ambient-720-yuv444p-2026-12-24")


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries",
         "stream=codec_name,profile,width,height,pix_fmt,color_range,"
         "color_space,r_frame_rate,nb_frames",
         "-show_entries", "format=duration,bit_rate",
         "-of", "json", path],
        capture_output=True, text=True)
    if out.returncode:
        return None
    return json.loads(out.stdout)


def fps_exact(rate):
    num, den = (int(x) for x in rate.split("/"))
    return round(num / den)  # 30000/1001->30, 24000/1001->24


def frame_count(unit_s, fps, source_frames):
    """Loop frames: near unit_s, aligned so duration*30 is integral
    (fps 24 -> multiple of 4, 25 -> multiple of 5, 30 -> any), and
    N + fps (crossfade tail) must fit inside the source."""
    step = {24: 4, 25: 5}.get(fps, 1)
    n = int(round(unit_s * fps / step)) * step
    while n + fps > source_frames and n > fps:
        n -= step
    return n


def download(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 1_000_000:
        return
    print(f"  download {url}", flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=120) as r, \
            open(dest + ".part", "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    os.rename(dest + ".part", dest)


def best_source(scene):
    url = scene["source_file"]
    for variant in ("uhd_3840_2160", "uhd_2560_1440"):
        cand = url.replace("hd_1920_1080", variant)
        try:
            req = urllib.request.Request(
                cand, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                if r.status == 200:
                    return cand
        except Exception:
            pass
    return url


def encode(src, dest, vertical, n_frames, fps):
    dur = n_frames / fps
    crop = "crop=ih*9/16:ih," if vertical else ""
    size = "1080:1920" if vertical else "1920:1080"
    chain = (f"fps={fps},{crop}scale={size}:flags=lanczos,"
             f"format=yuv420p,setsar=1,settb=AVTB,setpts=PTS-STARTPTS")
    cmd = [
        "ffmpeg", "-v", "error", "-y", "-threads", "1",
        "-ss", f"{dur:.6f}", "-t", f"{1 + 2 / fps:.6f}", "-i", src,  # tail +2f
        "-threads", "1", "-t", f"{dur:.6f}", "-i", src,  # main unit
        "-filter_complex",
        f"[0:v]{chain}[tail];"
        f"[1:v]{chain}[main];"
        f"[tail][main]xfade=transition=fade:duration=1:offset=0,format=yuv420p[v]",
        "-map", "[v]", "-frames:v", str(n_frames), "-an",
        "-c:v", "libx264", "-preset", "superfast", "-profile:v", "high",
        "-crf", "23", "-maxrate", "4.5M", "-bufsize", "9M",
        "-g", str(fps), "-keyint_min", str(fps), "-sc_threshold", "0",
        "-color_primaries", "bt709", "-color_trc", "bt709",
        "-colorspace", "bt709", "-color_range", "tv",
        "-threads", "4", dest + ".part.mp4",
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"ffmpeg failed {dest}: {r.stderr[-500:]}")
    os.rename(dest + ".part.mp4", dest)


def poster(src, dest, vertical, at_s):
    crop = "crop=ih*9/16:ih," if vertical else ""
    size = "1080:1920" if vertical else "1920:1080"
    cmd = ["ffmpeg", "-v", "error", "-y", "-threads", "1",
           "-ss", f"{at_s:.3f}", "-i", src, "-frames:v", "1",
           "-vf", f"{crop}scale={size}:flags=lanczos", "-q:v", "3", dest]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(f"poster failed {dest}: {r.stderr[-300:]}")


def verify(path, vertical, n_frames, fps):
    p = probe(path)
    if not p:
        return "unprobeable"
    s = p["streams"][0]
    want = (1080, 1920) if vertical else (1920, 1080)
    checks = [
        (s["codec_name"], "h264"), (s["profile"], "High"),
        ((s["width"], s["height"]), want), (s["pix_fmt"], "yuv420p"),
        (s["color_range"], "tv"), (s["color_space"], "bt709"),
        (int(s["nb_frames"]), n_frames),
        (fps_exact(s["r_frame_rate"]), fps),
    ]
    bad = [f"{a}!={b}" for a, b in checks if a != b]
    return "; ".join(bad) or None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--install", action="store_true")
    ap.add_argument("--only")
    args = ap.parse_args()
    os.makedirs(SRC_DIR, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(os.path.join(OUT_DIR, "posters"), exist_ok=True)
    manifest = json.load(open(os.path.join(AMBIENT, "manifest.json")))
    results = {}
    for scene in manifest["scenes"]:
        sid = scene["id"]
        if args.only and sid != args.only:
            continue
        unit = scene["variants"]["horizontal"]["seamless_loop_unit_s"]
        url = best_source(scene)
        src = os.path.join(SRC_DIR, sid + ".mp4")
        # A cached download from a different variant would poison the
        # encode; key the cache by variant tag.
        tag = url.rsplit("-", 1)[-1].replace(".mp4", "")
        src = os.path.join(SRC_DIR, f"{sid}-{tag}.mp4")
        legacy = os.path.join(SRC_DIR, sid + ".mp4")
        if not os.path.exists(src) and os.path.exists(legacy):
            os.rename(legacy, src)
        download(url, src)
        sp = probe(src)["streams"][0]
        fps = fps_exact(sp["r_frame_rate"])
        n = frame_count(unit, fps, int(sp["nb_frames"]))
        dur = n / fps
        print(f"{sid}: src {sp['width']}x{sp['height']}@{fps} "
              f"unit {unit}s -> {n} frames = {dur:.4f}s", flush=True)
        entry = {"source_file_used": url, "fps": fps, "frames": n,
                 "duration_s": round(dur, 6), "variants": {}, "posters": {}}
        for vertical, name in ((True, "vertical"), (False, "horizontal")):
            dest = os.path.join(OUT_DIR, f"{sid}-{name}.mp4")
            if os.path.exists(dest) and not verify(dest, vertical, n, fps):
                print(f"  {name}: staged ok, skip", flush=True)
            else:
                encode(src, dest, vertical, n, fps)
                err = verify(dest, vertical, n, fps)
                if err:
                    raise RuntimeError(f"verify {dest}: {err}")
                print(f"  {name}: {os.path.getsize(dest)/1e6:.2f} MB "
                      f"verified", flush=True)
            entry["variants"][name] = {
                "file": f"{sid}-{name}.mp4",
                "bytes": os.path.getsize(dest)}
            pdest = os.path.join(OUT_DIR, "posters", f"{sid}-{name}.jpg")
            if not os.path.exists(pdest):
                poster(src, pdest, vertical, dur / 2)
            entry["posters"][name] = {
                "file": f"posters/{sid}-{name}.jpg",
                "bytes": os.path.getsize(pdest)}
        results[sid] = entry
    json.dump(results, open(os.path.join(OUT_DIR, "results.json"), "w"),
              indent=1)
    total = sum(v["bytes"] for e in results.values()
                for v in e["variants"].values())
    print(f"staged {len(results)} scenes, video total {total/1e6:.1f} MB")
    if not args.install:
        print("staging only; rerun with --install to archive + install")
        return
    # Archive originals (once), install staged, rewrite manifest.
    os.makedirs(os.path.join(ARCHIVE, "posters"), exist_ok=True)
    for scene in manifest["scenes"]:
        sid = scene["id"]
        for name in ("vertical", "horizontal"):
            for sub, ext in (("", "mp4"), ("posters/", "jpg")):
                rel = f"{sub}{sid}-{name}.{ext}"
                old, arc = os.path.join(AMBIENT, rel), os.path.join(ARCHIVE, rel)
                if os.path.exists(old) and not os.path.exists(arc):
                    os.rename(old, arc)
                staged = os.path.join(OUT_DIR, rel)
                os.rename(staged, old)
        e = results[sid]
        scene["source_file_used"] = e["source_file_used"]
        for name in ("vertical", "horizontal"):
            v = scene["variants"][name]
            v.update(width=1080 if name == "vertical" else 1920,
                     height=1920 if name == "vertical" else 1080,
                     duration_s=e["duration_s"],
                     bytes=e["variants"][name]["bytes"], codec="h264",
                     profile="High", pix_fmt="yuv420p", color_range="tv",
                     color_space="bt709", fps=e["fps"],
                     frames=e["frames"],
                     seamless_loop_unit_s=e["duration_s"],
                     loop_method="single unit, 1s crossfade seam "
                                 "(tail continuation into head)")
            p = scene["posters"][name]
            p.update(width=v["width"], height=v["height"],
                     bytes=e["posters"][name]["bytes"])
    arc_manifest = os.path.join(ARCHIVE, "manifest.json")
    if not os.path.exists(arc_manifest):
        json.dump(manifest, open(arc_manifest, "w"), indent=2)
    manifest["description"] = (
        "Ambient location background loops (vertical 1080x1920 + "
        "horizontal 1920x1080, single seamless loop unit each, "
        "H.264 High yuv420p limited-range BT.709) with matching "
        "poster stills, derived from Pexels stock video. "
        "Re-exported 2026-12-24 from Pexels sources (best available "
        "variant per scene, see source_file_used); previous 720p "
        "yuv444p 60s-repeat set archived outside the repo.")
    manifest["video_bytes"] = sum(
        s["variants"][n]["bytes"] for s in manifest["scenes"]
        for n in ("vertical", "horizontal"))
    manifest["poster_bytes"] = sum(
        s["posters"][n]["bytes"] for s in manifest["scenes"]
        for n in ("vertical", "horizontal"))
    manifest["total_bytes"] = manifest["video_bytes"] + manifest["poster_bytes"]
    json.dump(manifest, open(os.path.join(AMBIENT, "manifest.json"), "w"),
              indent=2)
    print(f"installed; archive {ARCHIVE}; "
          f"video {manifest['video_bytes']/1e6:.1f} MB, "
          f"posters {manifest['poster_bytes']/1e6:.2f} MB")


if __name__ == "__main__":
    main()
