#!/usr/bin/env python3
"""Re-encode the catalogued assets/backgrounds/animated/ 10s loops to HEVC.

52 loops, 1080x1920 / 1920x1080, 24fps, 240 frames, originally H.264
Constrained Baseline (no B-frames) yuvj420p full-range bt470bg at
~5.1 Mbps avg (328.7 MB total). This converts range+matrix properly to
limited-range BT.709 yuv420p (same conversion as
fix-animated-loop-range.py) and encodes HEVC Main, hvc1 tag (iOS
hardware decode), single GOP per loop (keyint=240, scenecut off) so
frame 239 -> frame 0 stays an ordinary adjacent step.

Encodes land in a staging dir outside the repo and are ffprobe-verified
(codec/profile/pix_fmt/range/dims/fps/frames/duration) before any swap.
On --swap, originals move to the archive dir outside the repo and the
staged file takes the same filename, so catalog requires are untouched.
Re-running skips files already HEVC in place or already staged+verified.

Usage:
  optimize-animated-loops.py [--preset faster] [--crf 23] [--workers 1]
                             [--maxrate 3600k] [--swap] [--only NAME...]
"""
import argparse, concurrent.futures, json, os, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARCHIVE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/animated-hevc-2026-12-24")
STAGE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/animated-hevc-staging-2026-12-24")
VF = ("scale=in_range=full:in_color_matrix=bt470:"
      "out_range=limited:out_color_matrix=bt709,format=yuv420p")


def catalogued():
    txt = open(os.path.join(ROOT, "src/lib/backgrounds.ts")).read()
    out = []
    for r in re.findall(r"require\('([^']+\.mp4)'\)", txt):
        p = os.path.normpath(os.path.join(ROOT, "src/lib", r))
        rel = os.path.relpath(p, ROOT)
        if rel.startswith("assets/backgrounds/animated/") and rel not in out:
            out.append(rel)
    return sorted(out)


def probe(path):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries",
         "stream=codec_name,profile,codec_tag_string,width,height,"
         "avg_frame_rate,pix_fmt,color_range,color_space,nb_frames",
         "-show_entries", "format=duration,bit_rate,size",
         "-of", "json", path], capture_output=True, text=True)
    if r.returncode:
        return None
    d = json.loads(r.stdout)
    return d["streams"][0], d["format"]


def verify(path, ref):
    got = probe(path)
    if not got:
        return "probe failed"
    s, fmt = got
    checks = [
        (s["codec_name"], "hevc"), (s["profile"], "Main"),
        (s["codec_tag_string"], "hvc1"), (s["pix_fmt"], "yuv420p"),
        (s["color_range"], "tv"), (s["color_space"], "bt709"),
        (s["width"], ref["width"]), (s["height"], ref["height"]),
        (s["avg_frame_rate"], ref["avg_frame_rate"]),
        (s["nb_frames"], ref["nb_frames"]),
    ]
    for a, b in checks:
        if a != b:
            return f"{a!r} != {b!r}"
    if abs(float(fmt["duration"]) - 10.0) > 0.05:
        return f"duration {fmt['duration']}"
    return None


def encode(rel, args):
    src = os.path.join(ROOT, rel)
    name = os.path.basename(rel)
    dst = os.path.join(STAGE, name)
    ref, _ = probe(src)
    if ref["codec_name"] == "hevc":
        return rel, "already-hevc", os.path.getsize(src), os.path.getsize(src), 0
    if os.path.exists(dst) and verify(dst, ref) is None:
        return rel, "staged", os.path.getsize(src), os.path.getsize(dst), 0
    tmp = dst + ".tmp.mp4"
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", VF, "-an",
           "-c:v", "libx265", "-preset", args.preset, "-crf", str(args.crf),
           "-maxrate", args.maxrate, "-bufsize", "7200k",
           "-profile:v", "main", "-tag:v", "hvc1",
           "-x265-params", "keyint=240:min-keyint=240:scenecut=0:log-level=error:pools=2",
           "-color_primaries", "bt709", "-color_trc", "bt709",
           "-colorspace", "bt709", "-color_range", "tv",
           "-movflags", "+faststart", tmp]
    t0 = time.time()
    r = None
    for attempt in range(2):
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode == 0 and verify(tmp, ref) is None:
            break
        if os.path.exists(tmp):
            os.remove(tmp)
    if r.returncode:
        return rel, f"FAIL rc={r.returncode} {r.stderr[-300:]}", os.path.getsize(src), 0, 0
    err = verify(tmp, ref)
    if err:
        return rel, f"VERIFY-FAIL {err}", os.path.getsize(src), 0, 0
    os.rename(tmp, dst)
    return (rel, "encoded", os.path.getsize(src), os.path.getsize(dst),
            round(time.time() - t0, 1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", default="faster")
    ap.add_argument("--crf", type=float, default=23)
    ap.add_argument("--maxrate", default="3600k")
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--swap", action="store_true")
    ap.add_argument("--only", nargs="*", default=None)
    args = ap.parse_args()

    os.makedirs(STAGE, exist_ok=True)
    os.makedirs(ARCHIVE, exist_ok=True)
    files = catalogued()
    if args.only:
        files = [f for f in files if os.path.basename(f) in args.only]
    print(f"{len(files)} catalogued animated loops, preset={args.preset} "
          f"crf={args.crf} maxrate={args.maxrate} workers={args.workers}",
          flush=True)
    results = []
    with concurrent.futures.ThreadPoolExecutor(args.workers) as ex:
        futs = {ex.submit(encode, f, args): f for f in files}
        for fut in concurrent.futures.as_completed(futs):
            rel, status, before, after, secs = fut.result()
            results.append((rel, status, before, after, secs))
            print(f"[{len(results)}/{len(files)}] {os.path.basename(rel)} "
                  f"{status} {before/1e6:.2f}->{after/1e6:.2f}MB {secs}s",
                  flush=True)
    bad = [r for r in results if "FAIL" in r[1]]
    ok = [r for r in results if r[1] in ("encoded", "staged", "already-hevc")]
    print(f"before {sum(r[2] for r in results)/1e6:.2f}MB "
          f"after {sum(r[3] for r in ok)/1e6:.2f}MB ok={len(ok)} bad={len(bad)}",
          flush=True)
    json.dump(results, open(os.path.join(STAGE, "results.json"), "w"), indent=1)
    if bad:
        sys.exit(1)
    if args.swap:
        for rel, status, before, after, _ in results:
            if status == "already-hevc":
                continue
            src = os.path.join(ROOT, rel)
            name = os.path.basename(rel)
            arc = os.path.join(ARCHIVE, name)
            if not os.path.exists(arc):
                os.rename(src, arc)
            else:
                os.remove(src)
            os.rename(os.path.join(STAGE, name), src)
        print(f"swapped {len(ok)} files; originals in {ARCHIVE}", flush=True)


if __name__ == "__main__":
    main()
