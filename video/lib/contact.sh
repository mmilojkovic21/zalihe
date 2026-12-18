#!/usr/bin/env bash
# Joins a clip's check frames into one image, for the check before handing it over.
#   contact.sh video/izvestaji/kadrovi out.jpg [columns]
#   PHONE=1 contact.sh video/porudzbina/kadrovi out.jpg [columns]
# Each frame is cut to the app's part of the vertical frame: the 1080x810 shot at y=555, or with PHONE=1
# the phone's 780x1160 screen at x=150, y=400 (vertical_frame.py SCREEN). Phone frames are tall, so their
# sheet is 4x2 by default, enough for render.js's 8 check frames.
set -euo pipefail
if [ "${PHONE:-0}" = 1 ]; then
  cut="crop=780:1160:150:400,scale=360:-1" columns="${3:-4}" rows=2
else
  cut="crop=1080:810:0:555,scale=720:-1" columns="${3:-3}" rows=3
fi
# A numbered sequence, not -pattern_type glob: ffmpeg builds for Windows can't glob.
ffmpeg -y -v error -i "$1/kadar-%02d.jpg" -vf "${cut},tile=${columns}x${rows}:padding=8:color=white" -frames:v 1 -q:v 3 "$2"
