---
name: reverse-any-video
description: Rebuild any video file as an editable HyperFrames project - motion graphics, talking heads, live action or AI-generated footage - checked against the original frame by frame. Use to reverse, recreate, remake, replicate or copy a video, or 「复刻这个视频」「照着这个视频做一个」.
---

# Reverse a video

Rebuild any local reference video (`assets/reference-*` or user-supplied footage) as an editable HTML/CSS/GSAP Cut Studio project whose rendered frames match the original closely while staying fully editable. Build to the `/hyperframes` contract using local `ffprobe`, `ffmpeg`, Python/Node image analysis, and Cut's `cut_studio` MCP tools (`studio_seek`, `studio_frame`, `studio_look`).

## The original decides the frame

1. Probe the source video with `ffprobe` (or Cut's ReferencePanel analysis): match `data-width`, `data-height`, `data-fps`, and exact frame-derived `data-duration` on the root composition.
2. Detect shot boundaries and inspect consecutive frames around every cut, entrance, exit, and transition using local `ffmpeg` frame extraction (`fps=...` / scene-change detection). Write timestamps as `frame / fps` floored to 6 decimals so cuts never land a frame late.
3. Preserve original audio cleanly via `<audio id="ref-audio" src="assets/<video>" data-start="0" data-duration="...">` while keeping visual sub-clips muted unless intentionally remixed.
4. Read consecutive frames wherever motion changes — wide interval sheets miss 1–3-frame eases, blurs, and hard switches.

## Every layer

- **A component** (text, captions, stickers, cards, UI, charts, maps) is rebuilt in crisp editable HTML/CSS/GSAP.
- **A sub-asset** placed inside the frame (photo, clip, album cover, logo) is cropped cleanly into `assets/` from the cleanest high-res frame or sourced from the user's Brand Kit (`frame.md`).
- **Animated/live-action segments:** follow `references/animated.md` and `references/match.md` for ink sizing, caption timing, backdrop treatments, and typography parity.

## Verify frame by frame

1. Use `studio_seek` and `studio_frame` during authoring to inspect key timestamps against extracted reference stills side by side.
2. Run Studio's built-in lint check, then export locally from Cut Studio's **Export** button and compare decoded frames with `ffmpeg` (`ssim` / visual contact sheets) across cuts and hero beats.
3. Fix any timing, geometry, weight, or color mismatches you observe, then write a concise `REVERSE.md` documenting rebuilt layers, cropped assets, and verification observations.
