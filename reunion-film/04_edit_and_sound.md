# 04 — Editing and Sound Plan

## Picture
- Conform every clip to 1920×1080, 24 fps (`assemble.sh` does this; clips below 1080p are upscaled with Lanczos — say so to viewers if sourced at 720p).
- Transitions: 1 s crossfades between shots; no hard cuts, no effects.
- Light colour match: slight warm lift, gentle contrast, keep skin tones natural. Don't over-grade; the same grade is applied to every shot so they match.
- Add a 1 s fade in from black and a 2 s fade out.
- No text/titles unless you want a name card at the end. If you do, use the Arabic caption from the portrait only if you confirm it.

## Sound — Quran recitation
This is a religious text, so the rules from your brief apply in full:
- **Use a real, authentic recording of a human reciter** that you have the right to use. I cannot generate it and will not synthesise any verses.
- I do **not** choose the verses or the reciter for you. Tell me which recitation (surah/ayah and reciter) you want, or supply the file.
- Check the licence/permission of the recording before publishing. A recording being free to listen to is not the same as being licensed for reuse.
- Do not remix, pitch-shift, loop mid-verse, reverse or place effects over the verses.
- Edit points: start at the beginning of an ayah, end at the end of one; only a gentle volume fade at the very start and end.
- Level: recitation around −18 LUFS integrated, peaks below −2 dBTP. No ducking tricks over the verses; ambience is added only where there is silence.
- Optional: quiet garden ambience (water, soft wind, birds) at about −32 to −28 LUFS, only in gaps. Use a recording you have the licence for.

`assemble.sh` expects `audio/recitation.mp3|wav|m4a` and optional `audio/ambience.mp3|wav|m4a`. If a recitation is longer than the picture, it trims at the end with a fade; if shorter, it is not looped (to avoid cutting a verse) and the rest is ambience/silence.

## Export
- MP4, H.264 (libx264, CRF 16, slow preset), yuv420p, AAC 256 kbps, 48 kHz, +faststart.
- Also writes each conformed shot to `edit/conformed/` for reuse.

## Run
```
cd reunion-film
bash edit/assemble.sh          # produces edit/final_reunion.mp4
```
Needs `ffmpeg` and `ffprobe`. Clips named `clips/shot01.mp4`…; any missing shot number is skipped and reported.
