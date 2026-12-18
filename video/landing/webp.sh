#!/usr/bin/env bash
# Turns the screenshots from ekrani.js into the landing page's images: landing/assets/images/<name>-<theme>-<1x|2x>.webp.
# Lossless: lossy WebP smears the edges of small (colored) text, and flat UI compresses just as small without loss.
#   bash video/landing/webp.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../../landing/assets/images"
mkdir -p "$out"
rm -f "$out"/*.webp
for png in "$here"/ekrani/*.png; do
  name="$(basename "$png" .png)"
  ffmpeg -v error -y -i "$png" -c:v libwebp -lossless 1 -compression_level 6 "$out/$name.tmp.webp"
  mv "$out/$name.tmp.webp" "$out/$name.webp"
done
ls -l "$out"
