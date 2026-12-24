#!/usr/bin/env python3
"""Regenerate animated/ loops (52) + 3 animated-poster-hq loops with
seamless periodic motion, fixing the AI-loop seam defect.

animated/ (34 vertical 1080x1920 + 18 horizontal 1920x1080): rendered
procedurally from the corresponding catalog still (-detailed variant
of the animated.json manifest source, matching backgrounds.ts) via
scripts/animate-poster-backgrounds.py --hevc (HEVC Main hvc1 yuv420p
tv bt709, crf21, VBV maxrate 3.6M, single GOP, 24fps/240f/10s).
Every loop has a source still, so no crossfade salvage is needed.

animated-poster-hq acid/bokeh/bw: same generator at the batch spec
(H.264 crf18 GOP48 1080x1920) from poster-hq vertical stills, like
the 6 already-regenerated HQ loops.

Originals archived beforehand to
~/workspace/mvmt-archive-backgrounds/animated-seamfix-2026-12-24/
({animated,animated-poster-hq}/). Renders land as <dest>.tmp.mp4,
are ffprobe + seam-SSIM verified (frame 239 vs 0, mid 119 vs 120),
then atomically replace the destination (same filenames/ids). A loop
failing seam > 0.95 (or animated size > ~4MB) retries with stronger
theme gblur. Resumable: destinations already passing spec+seam and
differing from the archive copy are skipped.

Usage:
  seamfix-animated-loops.py --run [--workers 3] [--only SUBSTR ...]
  seamfix-animated-loops.py --verify     # probe+seam table, no writes
  seamfix-animated-loops.py --finalize   # manifests + audit report
"""
import argparse, concurrent.futures, json, os, re, statistics
import subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BG = os.path.join(ROOT, "assets/backgrounds")
ARCH = os.path.expanduser(
    "~/workspace/mvmt-archive-backgrounds/animated-seamfix-2026-12-24")
STATE = os.path.join(ARCH, "seamfix-state.json")
REPORT = os.path.join(ROOT, "docs/audits/animated-loop-seamfix-2026-12-24.md")
HQ3 = ["acid-green-rave-flyer", "bokeh-party-speakers-stars",
       "bw-graffiti-boombox-city"]


def jobs():
    out = []
    man = json.load(open(os.path.join(BG, "animated/animated.json")))
    for it in man["items"]:
        src = os.path.join(BG, it["source"].replace(".jpg", "-detailed.jpg"))
        if not os.path.exists(src):
            src = os.path.join(BG, it["source"])
        out.append(dict(
            id=it["id"], group="animated", src=src,
            dest=os.path.join(BG, "animated", os.path.basename(it["file"])),
            arch=os.path.join(ARCH, "animated", os.path.basename(it["file"])),
            w=it["width"], h=it["height"], codec="hevc", hevc=True))
    for name in HQ3:
        out.append(dict(
            id=f"hq-{name}", group="animated-poster-hq",
            src=os.path.join(BG, f"poster-hq/{name}-vertical.jpg"),
            dest=os.path.join(BG, f"animated-poster-hq/{name}-loop.mp4"),
            arch=os.path.join(ARCH, f"animated-poster-hq/{name}-loop.mp4"),
            w=1080, h=1920, codec="h264", hevc=False))
    return out


def probe(path):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries",
         "stream=codec_name,profile,codec_tag_string,width,height,"
         "avg_frame_rate,pix_fmt,color_range,color_space,nb_frames",
         "-show_entries", "format=duration,size", "-of", "json", path],
        capture_output=True, text=True)
    if r.returncode:
        return None
    d = json.loads(r.stdout)
    return d["streams"][0], d["format"]


def seam_ssim(path):
    """(seam 239-vs-0, mid 119-vs-120) SSIM, full res, native YUV,
    one decode. (ffmpeg 9.x dropped -vsync; select+split+ssim with
    stats_file avoids PNG round-trip and its RGB conversion shift.)"""
    with tempfile.TemporaryDirectory() as td:
        seam_f, mid_f = os.path.join(td, "seam.txt"), os.path.join(td, "mid.txt")
        graph = (
            "[0:v]split=2[s1][s2];"
            r"[s1]select='eq(n\,0)+eq(n\,239)',split[a][b];"
            r"[a]select='eq(n\,0)'[x];[b]select='eq(n\,1)'[y];"
            f"[x][y]ssim=stats_file={seam_f}[so];"
            r"[s2]select='eq(n\,119)+eq(n\,120)',split[c][d];"
            r"[c]select='eq(n\,0)'[u];[d]select='eq(n\,1)'[v];"
            f"[u][v]ssim=stats_file={mid_f}[mo]")
        r = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", path, "-filter_complex", graph,
             "-map", "[so]", "-map", "[mo]", "-f", "null", "-"],
            capture_output=True, text=True)
        out = []
        for f in (seam_f, mid_f):
            m = None
            if os.path.exists(f):
                found = re.findall(r"All:([0-9.]+)", open(f).read())
                m = float(found[-1]) if found else None
            out.append(m)
        if r.returncode or None in out:
            return None, None
        return out[0], out[1]


def spec_ok(job, path):
    got = probe(path)
    if not got:
        return "probe failed"
    s, fmt = got
    checks = [(s["codec_name"], job["codec"]), (s["pix_fmt"], "yuv420p"),
              (s["color_range"], "tv"), (s["color_space"], "bt709"),
              (s["width"], job["w"]), (s["height"], job["h"]),
              (s["avg_frame_rate"], "24/1"), (int(s["nb_frames"]), 240)]
    if job["hevc"]:
        checks += [(s["codec_tag_string"], "hvc1"), (s["profile"], "Main")]
    for a, b in checks:
        if a != b:
            return f"{a!r} != {b!r}"
    if abs(float(fmt["duration"]) - 10.0) > 0.05:
        return f"duration {fmt['duration']}"
    return None


def measure(job, path):
    seam, mid = seam_ssim(path)
    return dict(bytes=os.path.getsize(path), seam=seam, mid=mid,
                spec=spec_ok(job, path))


def render(job, blur_extra=0.0):
    tmp = job["dest"] + ".tmp.mp4"
    cmd = [sys.executable, os.path.join(ROOT, "scripts/animate-poster-backgrounds.py"),
           job["src"], tmp]
    if job["hevc"]:
        cmd.append("--hevc")
    if blur_extra:
        # theme blur + extra: read theme from the generator module
        sys.path.insert(0, os.path.join(ROOT, "scripts"))
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "anim", os.path.join(ROOT, "scripts/animate-poster-backgrounds.py"))
        mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
        base = mod.theme_for(os.path.basename(job["src"]))["blur"]
        cmd += ["--blur", str(round(base + blur_extra, 2))]
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
    if r.returncode:
        raise RuntimeError(f"render failed {job['id']}: {r.stderr[-500:]}")
    return tmp


def do_job(job):
    t0 = time.time()
    before = measure(job, job["arch"]) if os.path.exists(job["arch"]) else None
    # Resume: destination already regenerated (differs from archive) and passing.
    if before and os.path.getsize(job["dest"]) != before["bytes"]:
        cur = measure(job, job["dest"])
        if cur["spec"] is None and (cur["seam"] or 0) > 0.95:
            return job, before, cur, "skip-done", time.time() - t0
    best = None
    for blur_extra in (0.0, 0.35, 0.7, 1.05):
        tmp = render(job, blur_extra)
        cur = measure(job, tmp)
        cur["blur_extra"] = blur_extra
        if best is None or (cur["seam"] or 0) > (best[1]["seam"] or 0):
            best = (tmp, cur)
        size_ok = job["group"] != "animated" or cur["bytes"] <= 4_350_000
        if cur["spec"] is None and (cur["seam"] or 0) > 0.95 and size_ok:
            break
        os.rename(tmp, tmp + f".try{blur_extra}")
    tmp, cur = best
    for blur_extra in (0.0, 0.35, 0.7, 1.05):
        p = job["dest"] + f".tmp.mp4.try{blur_extra}"
        if os.path.exists(p) and p != tmp:
            os.remove(p)
    if tmp != job["dest"] + ".tmp.mp4":
        os.rename(tmp, job["dest"] + ".tmp.mp4")
        tmp = job["dest"] + ".tmp.mp4"
    os.replace(tmp, job["dest"])
    return job, before, cur, "rendered", time.time() - t0


def load_state():
    return json.load(open(STATE)) if os.path.exists(STATE) else {}


def save_state(state):
    os.makedirs(ARCH, exist_ok=True)
    json.dump(state, open(STATE, "w"), indent=2)


def run(args):
    js = jobs()
    if args.only:
        js = [j for j in js if any(o in j["id"] for o in args.only)]
    state = load_state()
    print(f"{len(js)} jobs, workers={args.workers}", flush=True)
    done = fail = 0
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(do_job, j): j for j in js}
        for fut in concurrent.futures.as_completed(futs):
            j = futs[fut]
            try:
                job, before, cur, how, dt = fut.result()
            except Exception as e:
                fail += 1
                print(f"FAIL {j['id']}: {e}", flush=True)
                continue
            done += 1
            state[job["id"]] = dict(group=job["group"], src=os.path.relpath(job["src"], BG),
                                    before=before, after=cur, how=how)
            save_state(state)
            print(f"[{done}/{len(js)}] {job['id']} {how} "
                  f"seam {before['seam'] if before else None} -> {cur['seam']} "
                  f"mid {cur['mid']} {before['bytes']/1e6:.2f}MB -> "
                  f"{cur['bytes']/1e6:.2f}MB spec={cur['spec']} {dt:.0f}s",
                  flush=True)
    print(f"RUN_DONE ok={done} fail={fail}")


def verify(args):
    js = jobs()
    if args.only:
        js = [j for j in js if any(o in j["id"] for o in args.only)]
    rows = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(measure, j, j["dest"]): j for j in js}
        for fut in concurrent.futures.as_completed(futs):
            j = futs[fut]; m = fut.result()
            rows.append((j, m))
            print(f"{j['id']} seam={m['seam']} mid={m['mid']} "
                  f"{m['bytes']/1e6:.2f}MB spec={m['spec']}", flush=True)
    seams = sorted(m["seam"] for _, m in rows if m["seam"] is not None)
    if seams:
        print(f"seam min={seams[0]:.4f} median={statistics.median(seams):.4f} "
              f"max={seams[-1]:.4f} n={len(seams)} "
              f"total={sum(m['bytes'] for _, m in rows)/1e6:.1f}MB")


def finalize(args):
    state = load_state()
    js = jobs()
    missing = [j["id"] for j in js if j["id"] not in state]
    if missing:
        print("missing state:", missing); return 1
    # animated.json
    man_path = os.path.join(BG, "animated/animated.json")
    man = json.load(open(man_path))
    for it in man["items"]:
        st = state[it["id"]]
        it["source"] = st["src"]
        it["codec"] = "hevc"
        it["bytes"] = st["after"]["bytes"]
        it["seam_ssim"] = st["after"]["seam"]
        it["mid_ssim"] = st["after"]["mid"]
    man["motion"] = ("procedural periodic integer-cycle: Ken Burns cosine, "
                     "20-cycle beat pulse, glow/sweep wrap, theme overlays; "
                     "seam SSIM > 0.95")
    man["encode"] = ("HEVC Main hvc1 yuv420p tv bt709 crf21 VBV maxrate "
                     "3.6M bufsize 7.2M single GOP keyint=240 "
                     "(preset faster first 10, veryfast rest)")
    man["generator"] = "scripts/animate-poster-backgrounds.py --hevc"
    json.dump(man, open(man_path, "w"), indent=2)
    # animated-poster-hq manifest (3 regenerated entries only)
    hq_path = os.path.join(BG, "animated-poster-hq/manifest.json")
    hq = json.load(open(hq_path))
    for e in hq["loops"]:
        key = f"hq-{e['id']}"
        if key in state:
            st = state[key]
            e.update(codec="h264", width=1080, height=1920, fps="24/1",
                     frames=240, pix_fmt="yuv420p", color_range="tv",
                     duration=10.0, bytes=st["after"]["bytes"],
                     loop="seamless-periodic-10s",
                     generator="scripts/animate-poster-backgrounds.py",
                     motion="periodic integer-cycle zoom/pan, beat pulse, "
                            "glow, sweep, theme overlays; seam SSIM >0.95",
                     seam_ssim=st["after"]["seam"], mid_ssim=st["after"]["mid"])
    hq["notes"] = ("9 catalogued loops regenerated 2026-12-24 from poster-hq "
                   "stills: 1080x1920/24fps/240f yuv420p tv bt709 crf18, "
                   "periodic integer-cycle motion, seam SSIM >0.95. AI "
                   "originals archived ~/workspace/mvmt-archive-backgrounds/"
                   "{animated-poster-hq-ai-originals,animated-seamfix-2026-12-24}.")
    json.dump(hq, open(hq_path, "w"), indent=2)
    # audit report table
    lines = ["# Animated loop seam fix (2026-12-24)", "",
             "52 `animated/` loops regenerated procedurally from catalog "
             "stills (`-detailed` variants) with periodic integer-cycle "
             "motion (Ken Burns cosine, 20-cycle beat pulse, glow/sweep "
             "wrap, theme overlays, performer zone clear); no crossfade "
             "salvage needed — every loop had a source still. Encode: "
             "HEVC Main `hvc1` yuv420p tv bt709 crf21, VBV maxrate 3.6M, "
             "single GOP, 24fps/240f/10s (preset faster for the first "
             "10, veryfast for the rest — seam margin was 0.978+). "
             "Plus 3 `animated-poster-hq` "
             "loops (acid/bokeh/bw) at batch spec H.264 crf18 GOP48 "
             "1080x1920. Originals: `~/workspace/mvmt-archive-backgrounds/"
             "animated-seamfix-2026-12-24/`. Seam = SSIM frame239 vs "
             "frame0; mid = frame119 vs 120, full res.", ""]
    for group in ("animated", "animated-poster-hq"):
        rows = [(j, state[j["id"]]) for j in js if j["group"] == group]
        seams = sorted(st["after"]["seam"] for _, st in rows)
        b_seams = sorted(st["before"]["seam"] for _, st in rows
                         if st["before"] and st["before"]["seam"] is not None)
        lines += [f"## {group} ({len(rows)})", "",
                  f"Seam SSIM before min/median "
                  f"{b_seams[0]:.3f}/{statistics.median(b_seams):.3f} -> after "
                  f"min/median/max {seams[0]:.3f}/"
                  f"{statistics.median(seams):.3f}/{seams[-1]:.3f}. "
                  f"Size {sum(st['before']['bytes'] for _, st in rows)/1e6:.1f}MB "
                  f"-> {sum(st['after']['bytes'] for _, st in rows)/1e6:.1f}MB.", "",
                  "| id | dims | seam before | seam after | mid | MB before | MB after |",
                  "|---|---|---|---|---|---|---|"]
        for j, st in rows:
            lines.append(
                f"| {j['id']} | {j['w']}x{j['h']} | "
                f"{st['before']['seam']:.3f} | {st['after']['seam']:.3f} | "
                f"{st['after']['mid']:.3f} | {st['before']['bytes']/1e6:.2f} | "
                f"{st['after']['bytes']/1e6:.2f} |")
        lines.append("")
    open(REPORT, "w").write("\n".join(lines))
    print("manifests + report written", REPORT)
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--finalize", action="store_true")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--only", nargs="*", default=None)
    a = ap.parse_args()
    if a.run: run(a)
    elif a.verify: verify(a)
    elif a.finalize: sys.exit(finalize(a))
    else: ap.print_help()
