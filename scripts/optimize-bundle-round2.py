#!/usr/bin/env python3
"""Bundle optimizer round 2: ambient + animated-poster-hq loops -> HEVC.

Round 1 (optimize-animated-loops.py) took the catalogued animated loops
328.7 -> 188.1 MB. This round re-encodes the two remaining catalogued
H.264 video groups in src/lib/backgrounds.ts:

  assets/backgrounds/ambient/*.mp4            20 files, 1080p, 24/25/30fps,
                                              H.264 High yuv420p tv bt709,
                                              ~4.4-5.2 Mbps, 1s GOP
                                              (plate random access)
  assets/backgrounds/animated-poster-hq/**    10 files, 10s/24fps/240f loops;
                                              six 1080x1920 H.264 High tv
                                              bt709 2s GOP (~5.6-7.3 Mbps),
                                              four 720x1280 tv smpte170m
                                              single GOP (1.8-7.1 Mbps)

Encode: libx265 preset faster (round-1 parity; medium tested +0.008 SSIM
on the cap-bound city-night file at equal size but +53% encode time
on a contended 1.5-CPU cell, so faster kept), Main profile, hvc1 tag (iOS hardware
decode), yuv420p limited-range BT.709. Matrix is converted properly
(scale in_color_matrix=<probed> -> bt709; identity for the bt709 files,
smpte170m -> bt709 for the 720p HQ loops). Dims/fps/frame count/duration
and the existing GOP structure are preserved exactly (ambient keyint=fps,
HQ keyint=48 or 240 single-GOP, scenecut off), so loop seams and plate
random-access behaviour are unchanged. VBV caps: ambient crf 22 /
maxrate 3.2 Mbps, HQ crf 21 / maxrate 4 Mbps.

Coordination: other agents may still be writing these assets. A file
modified <120s ago (or with a fresh sibling *.tmp.mp4, e.g. an in-flight
seamfix) is skipped and reported. Size+mtime are snapshotted before
encode and re-checked before swap; a file that changed under us is not
swapped. Encodes land in a staging dir outside the repo and are
ffprobe-verified before any swap. On --swap, originals move to the
archive dir (subpath preserved) and the staged file takes the same
filename, so catalog requires are untouched. Re-running skips files
already HEVC in place or already staged+verified against the current
source snapshot.

Usage:
  optimize-bundle-round2.py [--workers 3] [--swap] [--only NAME...]
                            [--group ambient|hq|all]
"""
import argparse, concurrent.futures, json, os, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARCHIVE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/bundle-round2-2026-12-24")
STAGE = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/bundle-round2-staging-2026-12-24")
FRESH_S = 120
GROUPS = {
    "ambient": ("assets/backgrounds/ambient/", 22, "3200k", "6400k"),
    "hq": ("assets/backgrounds/animated-poster-hq/", 21, "4000k", "8000k"),
}


def catalogued():
    txt = open(os.path.join(ROOT, "src/lib/backgrounds.ts")).read()
    out = []
    for r in re.findall(r"require\('([^']+\.mp4)'\)", txt):
        p = os.path.normpath(os.path.join(ROOT, "src/lib", r))
        rel = os.path.relpath(p, ROOT)
        for group, (prefix, *_rest) in GROUPS.items():
            if rel.startswith(prefix) and rel not in [x[0] for x in out]:
                out.append((rel, group))
    return sorted(out)


def probe(path):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries",
         "stream=codec_name,profile,codec_tag_string,width,height,"
         "avg_frame_rate,pix_fmt,color_range,color_space,"
         "color_primaries,color_transfer,nb_frames",
         "-show_entries", "format=duration,bit_rate,size",
         "-of", "json", path], capture_output=True, text=True)
    if r.returncode:
        return None
    d = json.loads(r.stdout)
    return d["streams"][0], d["format"]


def keyint_for(path, ref):
    """Existing GOP length in frames (single keyframe -> whole loop)."""
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-skip_frame", "nokey", "-show_entries", "frame=pts_time",
         "-of", "csv=p=0", path], capture_output=True, text=True)
    kfs = [float(x.strip().rstrip(",")) for x in r.stdout.splitlines()
           if x.strip()]
    fps = eval(ref["avg_frame_rate"])  # e.g. "30/1", own probe output
    if len(kfs) < 2:
        return int(ref["nb_frames"]), kfs
    gaps = [round((b - a) * fps) for a, b in zip(kfs, kfs[1:])]
    return max(gaps), kfs


def verify(path, ref, ref_dur):
    got = probe(path)
    if not got:
        return "probe failed"
    s, fmt = got
    checks = [
        (s["codec_name"], "hevc"), (s["profile"], "Main"),
        (s["codec_tag_string"], "hvc1"), (s["pix_fmt"], "yuv420p"),
        (s["color_range"], "tv"), (s["color_space"], "bt709"),
        (s.get("color_primaries"), "bt709"),
        (s.get("color_transfer"), "bt709"),
        (s["width"], ref["width"]), (s["height"], ref["height"]),
        (s["avg_frame_rate"], ref["avg_frame_rate"]),
        (s["nb_frames"], ref["nb_frames"]),
    ]
    for a, b in checks:
        if a != b:
            return f"{a!r} != {b!r}"
    if abs(float(fmt["duration"]) - ref_dur) > 0.05:
        return f"duration {fmt['duration']} != {ref_dur}"
    return None


def fresh_sibling(src):
    d = os.path.dirname(src)
    base = os.path.basename(src)
    for f in os.listdir(d):
        if f.startswith(base) and f != base and ".tmp" in f:
            if time.time() - os.path.getmtime(os.path.join(d, f)) < FRESH_S:
                return f
    return None


def encode(item, args):
    rel, group = item
    _prefix, crf, maxrate, bufsize = GROUPS[group]
    if group == "hq" and args.crf_hq:
        crf = args.crf_hq
    if group == "ambient" and args.crf_ambient:
        crf = args.crf_ambient
    src = os.path.join(ROOT, rel)
    staged = os.path.join(STAGE, rel)
    snap = (os.path.getsize(src), os.stat(src).st_mtime_ns)
    age = time.time() - os.path.getmtime(src)
    if age < FRESH_S:
        return rel, group, f"skip-fresh age={age:.0f}s", snap[0], 0, snap
    sib = fresh_sibling(src)
    if sib:
        return rel, group, f"skip-sibling-tmp {sib}", snap[0], 0, snap
    ref, ref_fmt = probe(src)
    if ref["codec_name"] == "hevc":
        return rel, group, "already-hevc", snap[0], snap[0], snap
    ref_dur = float(ref_fmt["duration"])
    if os.path.exists(staged) and verify(staged, ref, ref_dur) is None:
        return rel, group, "staged", snap[0], os.path.getsize(staged), snap
    keyint, _kfs = keyint_for(src, ref)
    matrix = ref.get("color_space") or "bt709"
    # setparams: the 1080p HQ sources carry unknown primaries/transfer,
    # which libx265 otherwise propagates into the VUI despite the
    # -color_* output options (verify caught this).
    vf = (f"scale=in_range=limited:in_color_matrix={matrix}:"
          "out_range=limited:out_color_matrix=bt709,format=yuv420p,"
          "setparams=range=limited:color_primaries=bt709:"
          "color_trc=bt709:colorspace=bt709")
    os.makedirs(os.path.dirname(staged), exist_ok=True)
    tmp = staged + ".tmp.mp4"
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", vf, "-an",
           "-c:v", "libx265", "-preset", "faster", "-crf", str(crf),
           "-maxrate", maxrate, "-bufsize", bufsize,
           "-profile:v", "main", "-tag:v", "hvc1",
           "-x265-params",
           f"keyint={keyint}:min-keyint={keyint}:scenecut=0:log-level=error",
           "-color_primaries", "bt709", "-color_trc", "bt709",
           "-colorspace", "bt709", "-color_range", "tv",
           "-movflags", "+faststart", tmp]
    t0 = time.time()
    r = None
    err = None
    for _attempt in range(2):
        r = subprocess.run(cmd, capture_output=True, text=True)
        err = verify(tmp, ref, ref_dur) if r.returncode == 0 else None
        if r.returncode == 0 and err is None:
            break
        if os.path.exists(tmp):
            os.remove(tmp)
    if r.returncode:
        return (rel, group, f"FAIL rc={r.returncode} {r.stderr[-300:]}",
                snap[0], 0, snap)
    if err:
        return rel, group, f"VERIFY-FAIL {err}", snap[0], 0, snap
    os.rename(tmp, staged)
    return (rel, group, f"encoded keyint={keyint} {time.time()-t0:.0f}s",
            snap[0], os.path.getsize(staged), snap)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--swap", action="store_true")
    ap.add_argument("--only", nargs="*", default=None)
    ap.add_argument("--group", choices=["ambient", "hq", "all"],
                    default="all")
    ap.add_argument("--crf-hq", type=float, default=None)
    ap.add_argument("--crf-ambient", type=float, default=None)
    args = ap.parse_args()

    os.makedirs(STAGE, exist_ok=True)
    os.makedirs(ARCHIVE, exist_ok=True)
    files = catalogued()
    if args.group != "all":
        files = [f for f in files if f[1] == args.group]
    if args.only:
        files = [f for f in files if os.path.basename(f[0]) in args.only]
    print(f"{len(files)} catalogued targets, workers={args.workers}",
          flush=True)
    results = []
    with concurrent.futures.ThreadPoolExecutor(args.workers) as ex:
        futs = {ex.submit(encode, f, args): f for f in files}
        for fut in concurrent.futures.as_completed(futs):
            rel, group, status, before, after, snap = fut.result()
            results.append((rel, group, status, before, after, snap))
            print(f"[{len(results)}/{len(files)}] {group} "
                  f"{os.path.basename(rel)} {status} "
                  f"{before/1e6:.2f}->{after/1e6:.2f}MB", flush=True)
    for group in GROUPS:
        rs = [r for r in results if r[1] == group]
        if rs:
            ok = [r for r in rs if r[2].startswith(
                ("encoded", "staged", "already-hevc"))]
            print(f"{group}: before {sum(r[3] for r in rs)/1e6:.2f}MB "
                  f"after-ok {sum(r[4] for r in ok)/1e6:.2f}MB "
                  f"ok={len(ok)}/{len(rs)}", flush=True)
    json.dump([r[:5] for r in results],
              open(os.path.join(STAGE, "results.json"), "w"), indent=1)
    bad = [r for r in results if "FAIL" in r[2]]
    if bad:
        sys.exit(1)
    if args.swap:
        swapped, skipped = 0, []
        for rel, group, status, before, after, snap in results:
            if not status.startswith(("encoded", "staged")):
                continue
            src = os.path.join(ROOT, rel)
            now = (os.path.getsize(src), os.stat(src).st_mtime_ns)
            if now != snap or fresh_sibling(src):
                skipped.append(rel)
                print(f"SWAP-SKIP changed-under-us {rel}", flush=True)
                continue
            arc = os.path.join(ARCHIVE, rel)
            os.makedirs(os.path.dirname(arc), exist_ok=True)
            if os.path.exists(arc):
                # Never clobber an archived original; keep both.
                arc = arc + f".{int(time.time())}"
            os.rename(src, arc)
            os.rename(os.path.join(STAGE, rel), src)
            swapped += 1
        print(f"swapped {swapped}; swap-skipped {skipped}; "
              f"originals in {ARCHIVE}", flush=True)


if __name__ == "__main__":
    main()
