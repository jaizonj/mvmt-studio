# Animated loop seam fix (2026-12-24)

52 `animated/` loops regenerated procedurally from catalog stills (`-detailed` variants) with periodic integer-cycle motion (Ken Burns cosine, 20-cycle beat pulse, glow/sweep wrap, theme overlays, performer zone clear); no crossfade salvage needed — every loop had a source still. Encode: HEVC Main `hvc1` yuv420p tv bt709 crf21, VBV maxrate 3.6M, single GOP, 24fps/240f/10s (preset faster for the first 10, veryfast for the rest — seam margin was 0.978+). Plus 3 `animated-poster-hq` loops (acid/bokeh/bw) at batch spec H.264 crf18 GOP48 1080x1920. Originals: `~/workspace/mvmt-archive-backgrounds/animated-seamfix-2026-12-24/`. Seam = SSIM frame239 vs frame0; mid = frame119 vs 120, full res.

## animated (52)

Seam SSIM before min/median 0.714/0.927 -> after min/median/max 0.971/0.982/0.990. Size 188.1MB -> 137.6MB.

| id | dims | seam before | seam after | mid | MB before | MB after |
|---|---|---|---|---|---|---|
| poster-art-acid-green-rave-flyer-horizontal | 1920x1080 | 0.828 | 0.979 | 1.000 | 2.88 | 3.65 |
| poster-art-acid-green-rave-flyer-vertical | 1080x1920 | 0.956 | 0.979 | 0.999 | 4.66 | 3.95 |
| poster-art-black-red-street-poster-horizontal | 1920x1080 | 0.964 | 0.982 | 0.997 | 2.50 | 3.57 |
| poster-art-black-red-street-poster-vertical | 1080x1920 | 0.882 | 0.982 | 0.998 | 4.68 | 3.60 |
| poster-art-blue-jazz-poster-horizontal | 1920x1080 | 0.869 | 0.980 | 1.000 | 4.66 | 2.45 |
| poster-art-blue-jazz-poster-vertical | 1080x1920 | 0.845 | 0.980 | 1.000 | 4.68 | 2.61 |
| poster-art-bokeh-party-speakers-stars-horizontal | 1920x1080 | 0.977 | 0.984 | 0.999 | 1.35 | 1.55 |
| poster-art-bokeh-party-speakers-stars-vertical | 1080x1920 | 0.970 | 0.984 | 0.999 | 1.27 | 1.69 |
| poster-art-bw-graffiti-boombox-city-horizontal | 1920x1080 | 0.924 | 0.986 | 0.997 | 2.92 | 2.41 |
| poster-art-bw-graffiti-boombox-city-vertical | 1080x1920 | 0.990 | 0.987 | 0.997 | 2.73 | 2.46 |
| poster-art-cyan-cyber-grid-horizontal | 1920x1080 | 0.931 | 0.987 | 1.000 | 4.71 | 2.05 |
| poster-art-cyan-cyber-grid-vertical | 1080x1920 | 0.809 | 0.986 | 1.000 | 4.71 | 2.16 |
| poster-art-gold-luxury-hiphop-horizontal | 1920x1080 | 0.837 | 0.976 | 1.000 | 4.68 | 3.90 |
| poster-art-gold-luxury-hiphop-vertical | 1080x1920 | 0.869 | 0.977 | 1.000 | 4.69 | 4.08 |
| poster-art-grunge-halftone-splatter-horizontal | 1920x1080 | 0.945 | 0.988 | 0.997 | 2.37 | 2.39 |
| poster-art-grunge-halftone-splatter-vertical | 1080x1920 | 0.953 | 0.988 | 0.998 | 2.41 | 2.43 |
| poster-art-mint-retro-arcade-horizontal | 1920x1080 | 0.891 | 0.986 | 1.000 | 4.72 | 2.31 |
| poster-art-mint-retro-arcade-vertical | 1080x1920 | 0.909 | 0.986 | 1.000 | 4.70 | 2.38 |
| poster-art-monochrome-ink-splatter-horizontal | 1920x1080 | 0.948 | 0.990 | 0.998 | 2.25 | 1.54 |
| poster-art-monochrome-ink-splatter-vertical | 1080x1920 | 0.949 | 0.990 | 0.999 | 2.45 | 1.65 |
| poster-art-monochrome-newspaper-collage-horizontal | 1920x1080 | 0.933 | 0.983 | 0.999 | 4.71 | 2.63 |
| poster-art-monochrome-newspaper-collage-vertical | 1080x1920 | 0.865 | 0.982 | 0.999 | 4.72 | 2.71 |
| poster-art-orange-sunset-funk-horizontal | 1920x1080 | 0.888 | 0.979 | 1.000 | 4.67 | 2.55 |
| poster-art-orange-sunset-funk-vertical | 1080x1920 | 0.866 | 0.979 | 1.000 | 4.67 | 2.67 |
| poster-art-pink-punk-zine-horizontal | 1920x1080 | 0.899 | 0.983 | 0.997 | 4.70 | 3.74 |
| poster-art-pink-punk-zine-vertical | 1080x1920 | 0.888 | 0.983 | 0.997 | 4.71 | 3.75 |
| poster-art-purple-neon-graffiti-horizontal | 1920x1080 | 0.941 | 0.983 | 0.999 | 2.38 | 1.89 |
| poster-art-purple-neon-graffiti-vertical | 1080x1920 | 0.963 | 0.983 | 0.999 | 2.32 | 2.01 |
| poster-art-purple-vaporwave-horizontal | 1920x1080 | 0.915 | 0.975 | 1.000 | 4.68 | 3.21 |
| poster-art-purple-vaporwave-vertical | 1080x1920 | 0.854 | 0.974 | 0.999 | 4.69 | 3.46 |
| poster-art-red-black-stencil-poster-horizontal | 1920x1080 | 0.979 | 0.986 | 0.998 | 3.66 | 2.57 |
| poster-art-red-black-stencil-poster-vertical | 1080x1920 | 0.938 | 0.987 | 0.999 | 3.56 | 2.63 |
| poster-art-teal-duotone-collage-horizontal | 1920x1080 | 0.946 | 0.988 | 0.999 | 2.21 | 1.86 |
| poster-art-teal-duotone-collage-vertical | 1080x1920 | 0.964 | 0.987 | 0.999 | 2.19 | 1.91 |
| poster-art-yellow-pop-art-halftone-horizontal | 1920x1080 | 0.943 | 0.990 | 0.999 | 2.84 | 1.93 |
| poster-art-yellow-pop-art-halftone-vertical | 1080x1920 | 0.952 | 0.990 | 0.999 | 2.79 | 1.98 |
| poster-aurora-sky | 1080x1920 | 0.850 | 0.978 | 0.999 | 4.70 | 3.97 |
| poster-basketball-court | 1080x1920 | 0.907 | 0.982 | 0.999 | 4.34 | 2.47 |
| poster-beach-sunset | 1080x1920 | 0.876 | 0.984 | 0.999 | 4.12 | 2.04 |
| poster-cherry-blossom | 1080x1920 | 0.714 | 0.977 | 1.000 | 4.81 | 4.09 |
| poster-city-bokeh | 1080x1920 | 0.990 | 0.984 | 0.999 | 0.86 | 1.31 |
| poster-desert-dunes | 1080x1920 | 0.947 | 0.976 | 0.998 | 3.93 | 2.49 |
| poster-foggy-forest | 1080x1920 | 0.918 | 0.981 | 0.999 | 2.82 | 2.04 |
| poster-gradient-poster | 1080x1920 | 0.992 | 0.982 | 0.999 | 0.78 | 1.49 |
| poster-graffiti-wall | 1080x1920 | 0.950 | 0.976 | 0.999 | 4.34 | 2.95 |
| poster-mountain-lake | 1080x1920 | 0.785 | 0.979 | 0.999 | 4.70 | 4.02 |
| poster-neon-alley | 1080x1920 | 0.940 | 0.982 | 1.000 | 4.70 | 3.42 |
| poster-neon-arcade | 1080x1920 | 0.839 | 0.981 | 0.999 | 4.69 | 2.41 |
| poster-retro-diner | 1080x1920 | 0.799 | 0.972 | 0.999 | 4.70 | 3.64 |
| poster-rooftop-skyline | 1080x1920 | 0.939 | 0.977 | 0.999 | 2.45 | 2.07 |
| poster-studio-orange | 1080x1920 | 0.908 | 0.971 | 0.997 | 4.01 | 2.54 |
| poster-subway-platform | 1080x1920 | 0.933 | 0.972 | 0.998 | 2.63 | 2.29 |

## animated-poster-hq (3)

Seam SSIM before min/median 0.964/0.969 -> after min/median/max 0.981/0.984/0.991. Size 7.1MB -> 22.2MB.

| id | dims | seam before | seam after | mid | MB before | MB after |
|---|---|---|---|---|---|---|
| hq-acid-green-rave-flyer | 1080x1920 | 0.969 | 0.984 | 0.999 | 2.30 | 9.58 |
| hq-bokeh-party-speakers-stars | 1080x1920 | 0.964 | 0.991 | 0.999 | 2.52 | 5.38 |
| hq-bw-graffiti-boombox-city | 1080x1920 | 0.970 | 0.981 | 0.996 | 2.23 | 7.26 |
