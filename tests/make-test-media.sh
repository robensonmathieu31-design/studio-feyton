#!/usr/bin/env bash
# Generates the synthetic test videos used by e2e.js and long.js (requires ffmpeg).
set -e
cd "$(dirname "$0")"
mkdir -p test-media && cd test-media
# 10 s, 1280x720, H.264 + AAC 48 kHz, 440 Hz tone
ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=30:duration=10 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=10 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest scene1.mp4
# 8 s, 720x1280 (vertical), VP9 + Opus 44.1 kHz, 880 Hz tone
ffmpeg -loglevel error -y -f lavfi -i "smptebars=size=720x1280:rate=30:duration=8" -f lavfi -i sine=frequency=880:sample_rate=44100:duration=8 -c:v libvpx-vp9 -b:v 1M -c:a libopus -shortest scene2.webm
# 6 s, 640x480, H.264, NO audio track
ffmpeg -loglevel error -y -f lavfi -i "mandelbrot=size=640x480:rate=25" -t 6 -c:v libx264 -pix_fmt yuv420p scene3-noaudio.mp4
# 6 s, 1280x720: audio (660 Hz) starts at 0 s, the green picture only at 0.5 s (late video track)
ffmpeg -loglevel error -y -f lavfi -i color=c=green:size=1280x720:rate=30:duration=5.5 -f lavfi -i sine=frequency=660:sample_rate=48000:duration=6 -map 0:v -map 1:a -c:v libx264 -pix_fmt yuv420p -c:a aac -output_ts_offset 0 -shortest late-src.mp4
ffmpeg -loglevel error -y -itsoffset 0.5 -i late-src.mp4 -i late-src.mp4 -map 0:v -map 1:a -c copy late-video.mp4 && rm late-src.mp4
# 12 s music (audio only, AAC 48 kHz stereo, two tones) for the backup tests
ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=220:sample_rate=48000:duration=12" -f lavfi -i "sine=frequency=330:sample_rate=48000:duration=12" -filter_complex "[0:a][1:a]amerge=inputs=2[a]" -map "[a]" -c:a aac -b:a 128k music.m4a
if [ "$1" = "--long" ]; then
  # 30 min, 640x360, H.264 + AAC (about 190 MB) for long.js
  ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=640x360:rate=30:duration=1800 -f lavfi -i "sine=frequency=330:sample_rate=48000:duration=1800" -c:v libx264 -preset ultrafast -crf 35 -g 60 -pix_fmt yuv420p -c:a aac -b:a 64k -shortest long30min.mp4
fi
ls -la
