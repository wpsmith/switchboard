#!/usr/bin/env bash
# Generates the Corner Café sound clips from the approved mockup's WebAudio tones
# (docs/designs/cafe/cafe-scene.js:437-447). Each is OGG Vorbis, mono, 44.1 kHz, under 50 KB.
# CC0-1.0, generated from the mockup's synthesis parameters.

set -euo pipefail

OUT_DIR="$(cd "$(dirname "$0")/../src/renderer/cafe/themes/corner-cafe/assets/sounds" && pwd)"
mkdir -p "$OUT_DIR"

# Envelope: fast attack (0.01s exponential) then exponential decay over duration d.
# The mockup's gains are tiny (0.012-0.06), so we scale up for audible output (~-6 dBFS peak).
# Relative levels are preserved.

# door (chime): 1318.5 Hz at t=0, d=0.6, gain=0.06; then 1046.5 Hz at t=0.16, d=0.8, gain=0.05; sine
ffmpeg -y -f lavfi -i "aevalsrc='if(lt(t,0.6),sin(2*PI*1318.5*t)*0.06*exp(-5*t),0)+if(between(t,0.16,0.96),sin(2*PI*1046.5*t)*0.05*exp(-5*(t-0.16)),0)':sample_rate=44100:duration=1.0" -af "volume=18dB" -ac 1 -c:a libvorbis -q:a 4 "$OUT_DIR/door.ogg"

# blip: 784 Hz triangle at t=0, d=0.14, gain=0.04; then 1175 Hz at t=0.07, d=0.16, gain=0.035; triangle
ffmpeg -y -f lavfi -i "aevalsrc='if(lt(t,0.14),(2/PI)*asin(sin(2*PI*784*t))*0.04*exp(-5*t),0)+if(between(t,0.07,0.23),(2/PI)*asin(sin(2*PI*1175*t))*0.035*exp(-5*(t-0.07)),0)':sample_rate=44100:duration=0.25" -af "volume=20dB" -ac 1 -c:a libvorbis -q:a 4 "$OUT_DIR/blip.ogg"

# bell: 1568 Hz at t=0, then 2093 Hz at t=0.09, sine, d=0.5, gain=0.05
ffmpeg -y -f lavfi -i "aevalsrc='if(lt(t,0.5),sin(2*PI*1568*t)*0.05*exp(-5*t),0)+if(between(t,0.09,0.59),sin(2*PI*2093*t)*0.05*exp(-5*(t-0.09)),0)':sample_rate=44100:duration=0.6" -af "volume=18dB" -ac 1 -c:a libvorbis -q:a 4 "$OUT_DIR/bell.ogg"

# thanks: 659.3 Hz, then 880 Hz at t=0.12, triangle, d=0.35, gain=0.05
ffmpeg -y -f lavfi -i "aevalsrc='if(lt(t,0.35),(2/PI)*asin(sin(2*PI*659.3*t))*0.05*exp(-5*t),0)+if(between(t,0.12,0.47),(2/PI)*asin(sin(2*PI*880*t))*0.05*exp(-5*(t-0.12)),0)':sample_rate=44100:duration=0.5" -af "volume=18dB" -ac 1 -c:a libvorbis -q:a 4 "$OUT_DIR/thanks.ogg"

echo "Generated 4 sound clips in $OUT_DIR"
ls -lh "$OUT_DIR"/*.ogg
