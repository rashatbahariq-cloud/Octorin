#!/usr/bin/env bash
# Assemble shot01..shot06 into one 1080p/24fps MP4 with crossfades and optional audio.
# Usage: bash edit/assemble.sh        (run from anywhere)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLIPS="$ROOT/clips"
AUDIO="$ROOT/audio"
OUTDIR="$ROOT/edit"
CONF="$OUTDIR/conformed"
OUT="${OUT:-$OUTDIR/final_reunion.mp4}"
FADE="${FADE:-1}"        # crossfade seconds between shots
FPS=24
W=1920; H=1080

command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null || { echo "ffmpeg/ffprobe required" >&2; exit 1; }
mkdir -p "$CONF"

# --- find clips -----------------------------------------------------------
files=(); missing=()
for n in 01 02 03 04 05 06; do
  f="$CLIPS/shot$n.mp4"
  if [[ -f "$f" ]]; then files+=("$f"); else missing+=("shot$n"); fi
done
((${#files[@]})) || { echo "No clips found in $CLIPS (expected shot01.mp4 ...)" >&2; exit 1; }
((${#missing[@]})) && echo "Skipping missing: ${missing[*]}"

# --- conform each clip (size, fps, silent video only, same colour grade) ---
conf=(); durs=()
for f in "${files[@]}"; do
  b="$(basename "$f" .mp4)"; c="$CONF/$b.mp4"
  ffmpeg -y -loglevel error -i "$f" -an \
    -vf "scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p,eq=contrast=1.03:saturation=1.02,colorbalance=rm=0.02:bm=-0.02" \
    -c:v libx264 -crf 14 -preset slow -pix_fmt yuv420p "$c"
  conf+=("$c")
  durs+=("$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$c")")
done

# --- build xfade chain ---------------------------------------------------
n=${#conf[@]}
inputs=(); for c in "${conf[@]}"; do inputs+=(-i "$c"); done

if (( n == 1 )); then
  vf="[0:v]null[v]"; total="${durs[0]}"
else
  vf=""; prev="[0:v]"; acc="${durs[0]}"
  for ((i=1;i<n;i++)); do
    off="$(awk -v a="$acc" -v f="$FADE" 'BEGIN{printf "%.3f", a-f}')"
    out="[x$i]"
    vf+="${prev}[${i}:v]xfade=transition=fade:duration=${FADE}:offset=${off}${out};"
    prev="$out"
    acc="$(awk -v a="$acc" -v d="${durs[$i]}" -v f="$FADE" 'BEGIN{printf "%.3f", a+d-f}')"
  done
  total="$acc"
  vf+="${prev}fade=t=in:st=0:d=1,fade=t=out:st=$(awk -v t="$total" 'BEGIN{printf "%.3f", t-2}'):d=2[v]"
fi
echo "Picture length: ${total}s"

# --- audio ---------------------------------------------------------------
pick() { for e in mp3 wav m4a flac ogg; do [[ -f "$AUDIO/$1.$e" ]] && { echo "$AUDIO/$1.$e"; return; }; done; }
REC="$(pick recitation || true)"; AMB="$(pick ambience || true)"

args=("${inputs[@]}")
aidx=$n; amap=()
afilter=""
fade_out_at="$(awk -v t="$total" 'BEGIN{printf "%.3f", t-2}')"

if [[ -n "${REC:-}" ]]; then
  args+=(-i "$REC")
  # Recitation is NOT looped, sped, pitched or processed beyond level + edge fades.
  afilter+="[${aidx}:a]atrim=0:${total},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=1.5,afade=t=out:st=${fade_out_at}:d=2,loudnorm=I=-18:TP=-2:LRA=7[rec];"
  aidx=$((aidx+1)); amap+=("[rec]")
fi
if [[ -n "${AMB:-}" ]]; then
  args+=(-i "$AMB")
  afilter+="[${aidx}:a]aloop=loop=-1:size=2e9,atrim=0:${total},asetpts=PTS-STARTPTS,volume=0.05,afade=t=in:st=0:d=2,afade=t=out:st=${fade_out_at}:d=2[amb];"
  aidx=$((aidx+1)); amap+=("[amb]")
fi

if ((${#amap[@]} == 0)); then
  echo "No audio found in $AUDIO (recitation.* / ambience.*) — exporting picture only."
  ffmpeg -y -loglevel error "${args[@]}" -filter_complex "$vf" -map "[v]" \
    -c:v libx264 -crf 16 -preset slow -pix_fmt yuv420p -r $FPS -movflags +faststart "$OUT"
else
  if ((${#amap[@]} == 2)); then
    afilter+="[rec][amb]amix=inputs=2:duration=first:normalize=0[a]"
  else
    afilter+="${amap[0]}anull[a]"
  fi
  ffmpeg -y -loglevel error "${args[@]}" -filter_complex "${vf};${afilter}" -map "[v]" -map "[a]" \
    -c:v libx264 -crf 16 -preset slow -pix_fmt yuv420p -r $FPS \
    -c:a aac -b:a 256k -ar 48000 -movflags +faststart -t "$total" "$OUT"
fi
echo "Wrote $OUT"
