#!/bin/bash
# Regenerate poster-hq loops with the seamless periodic generator
# (1080x1920, 24fps, 240 frames, yuv420p tv-range; see
# animate-poster-backgrounds.py). Skips loops already at that spec, so
# stale 720p/yuvj AI loops are replaced and finished ones are kept.
# Writes via .tmp.mp4 + mv so a killed render never leaves a half loop.
cd ~/workspace/mvmt-studio
mkdir -p assets/backgrounds/animated-poster-hq
for src in assets/backgrounds/poster-hq/*-vertical.jpg; do
  name=$(basename "$src" -vertical.jpg)
  out="assets/backgrounds/animated-poster-hq/${name}-loop.mp4"
  if ffprobe -v error -select_streams v:0 -show_entries stream=width,height,nb_frames,pix_fmt -of json "$out" 2>/dev/null \
      | python3 -c "import json,sys; st=json.load(sys.stdin)['streams'][0]; sys.exit(0 if (st['width'],st['height'],st['pix_fmt'],int(st['nb_frames']))==(1080,1920,'yuv420p',240) else 1)"; then
    echo "skip $name"; continue
  fi
  echo "animating $name $(date +%T)"
  python3 scripts/animate-poster-backgrounds.py "$src" "$out.tmp.mp4" \
    && mv "$out.tmp.mp4" "$out" || echo "FAILED $name"
done
python3 - <<'PY'
import json,os,subprocess,glob
entries=[]
for f in sorted(glob.glob('assets/backgrounds/animated-poster-hq/*-loop.mp4')):
    name=os.path.basename(f)[:-9]
    probe=subprocess.check_output(['ffprobe','-v','error','-show_entries','stream=width,height,avg_frame_rate,nb_frames,pix_fmt,color_range','-show_entries','format=duration,size','-of','json',f])
    d=json.loads(probe); st=d['streams'][0]
    num,den=st['avg_frame_rate'].split('/')
    entries.append({'id':name,'file':os.path.basename(f),'source':f'poster-hq/{name}-vertical.jpg',
      'codec':'h264','width':st['width'],'height':st['height'],
      'fps':f"{num}/{den}",'frames':int(st.get('nb_frames',0)),
      'pix_fmt':st['pix_fmt'],'color_range':st.get('color_range'),
      'duration':round(float(d['format']['duration']),3),'bytes':int(d['format']['size']),
      'loop':'seamless-periodic-10s','generator':'scripts/animate-poster-backgrounds.py',
      'motion':'periodic integer-cycle zoom/pan, beat pulse, glow, sweep, theme overlays'})
manifest={'version':1,'count':len(entries),'loops':entries}
try:  # preserve bookkeeping fields from the previous manifest
    old=json.load(open('assets/backgrounds/animated-poster-hq/manifest.json'))
    for k in ('totalPosters','pending','aiHero','notes'):
        if k in old: manifest[k]=old[k]
    done={e['id'] for e in entries}
    if 'pending' in manifest:
        manifest['pending']=[p for p in manifest['pending'] if p not in done]
except Exception:
    pass
json.dump(manifest,open('assets/backgrounds/animated-poster-hq/manifest.json','w'),indent=2)
print('manifest',len(entries))
PY
echo BATCH_DONE
