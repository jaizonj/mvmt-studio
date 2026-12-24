#!/bin/bash
cd ~/workspace/mvmt-studio/assets/backgrounds/animated-poster-hq
mkdir -p 1080
for f in *-loop.mp4; do
  out="1080/$f"
  frames=$(ffprobe -v error -select_streams v:0 -show_entries stream=nb_frames -of csv=p=0 "$out" 2>/dev/null)
  [ "$frames" = "300" ] && continue
  ffmpeg -y -v error -i "$f" -vf "scale=1080:1920:flags=lanczos,fps=30" -an -c:v libx264 -preset ultrafast -crf 22 -pix_fmt yuv420p -movflags +faststart -threads 2 "$out.tmp.mp4" && mv "$out.tmp.mp4" "$out"
  echo "upscaled $f"
done
echo UPSCALE_DONE
