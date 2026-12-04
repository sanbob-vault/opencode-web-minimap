#!/usr/bin/env sh
# Encodes the frames captured by record.mjs into docs/demo.gif.
# Requires ffmpeg, and the gifsicle binary on PATH or in $GIFSICLE
# (npm's gifsicle wrapper is unusable when install scripts are blocked).
set -eu

FRAMES=${FRAMES:-/tmp/opencode/demo-live-frames}
FPS=20
OUT="$(cd "$(dirname "$0")/../.." && pwd)/docs/demo.gif"

command -v ffmpeg >/dev/null 2>&1 || { echo "ffmpeg not found on PATH" >&2; exit 1; }
GIFSICLE=${GIFSICLE:-$(command -v gifsicle || true)}
[ -n "$GIFSICLE" ] || { echo "gifsicle not found (set GIFSICLE=/path/to/gifsicle)" >&2; exit 1; }

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cd "$FRAMES"
# frames are already resampled to $FPS by record.mjs — keep them 1:1.
# dither=none and no lossy: bayer dithering and gifsicle lossy both break up
# the flat near-black UI background into visible vertical banding.
ffmpeg -y -loglevel error -framerate $FPS -i f%04d.png -vf "
  scale=1200:750:flags=lanczos,
  split[a][b];
  [a]palettegen=max_colors=256:stats_mode=diff[p];
  [b][p]paletteuse=dither=none:diff_mode=rectangle
" -loop 0 "$STAGE/demo.gif"

"$GIFSICLE" -O3 -o "$OUT" "$STAGE/demo.gif"
ls -la "$OUT"
