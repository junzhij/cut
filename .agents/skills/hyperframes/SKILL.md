---
name: hyperframes
description: Read first to make, edit, animate or render any video with HyperFrames (HTML rendered to video), including launch films, explainers, music videos, charts, maps, vertical clips, title cards, captions and overlays. Holds the render contract, the work loop and what each kind of video needs.
---

# HyperFrames (Cut Studio Composition Contract)

Cut Studio renders HTML to video by seeking a paused timeline frame by frame, so every render is deterministic; the user edits the same files directly in the embedded Studio canvas and timeline. Author HTML/CSS architecture and GSAP timelines directly in project files (`Edit` / `Write`), use `studio_set_text`, `studio_set_style` (`target: "auto" | "rule"`), and `studio_transform` for fast surgical single-element tweaks, and verify via server-authoritative `cut_studio` perception tools (`studio_look`, `studio_inspect`, `studio_contact_sheet`, `studio_frames`, `studio_diagnose`, `studio_layout_snapshot`, `studio_render_preview`, `studio_media_info`, `studio_audio_markers`).

`index.html` is the root composition: it declares the video's variables and mounts one scene per sub-composition from `compositions/`. Media and fonts live in `assets/`. Brand tokens live in `frame.md` / `DESIGN.md`, and word-level narration lives in `transcript.json`.

Build what was asked: no voiceover or captions and no new aspect ratio unless the request or the source calls for them; a film over ~15 s that tells something gets music and sound on its visible actions unless the person asked for silence (`references/sound.md`). A new video is 1920×1080 at 30 fps. A question, a hold or a loose idea gets an answer or a proposal, not an edit. Before hand-writing a named effect, transition, caption style, chart or card, search the registry (`/hyperframes-registry`). Any media (a presenter or avatar, footage, voice, music): `/media-use`, which says when HeyGen is needed and what is free. Show real things from their source (the product's screens, the brand's logo, a real place's imagery); draw only what has none.

## Contract

Use `studio_diagnose` (combining `@cut/lint`, runtime console/404/empty-GSAP-target checks, Canvas `\u0378` tofu glyph checks, and determinism audits), `studio_layout_snapshot`, and `studio_contact_sheet` / `studio_frames` to catch contract, font, and layout issues early.

1. Every timed element has `class="clip"`, `data-start` and `data-duration` in seconds, and shows over `[start, start + duration)`: land an end state just before its end. `data-track-index` is only a Studio lane (clips that never overlap share one: `references/format.md`); paint order is `z-index`.
2. The video's length is the root's `data-duration`: overrun is cut, an early end holds the last frame.
3. Each composition builds one paused timeline and registers it after its tweens: `window.__timelines["<data-composition-id>"] = tl`.
4. No `Date.now()`, unseeded `Math.random()`, network fetches, timers or `repeat: -1`. Everything visible is a function of timeline time.
5. Never tween `display`, `visibility` or `autoAlpha` on a `.clip`; animate a child. Nested layers hide by `autoAlpha`, not `visibility`.
6. No CSS `transform` on an element GSAP transforms; animate transforms, not `left`/`top`/`width`/`height`.
7. Never `play()`, `pause()` or seek media. A `<video>` keeps its sound with `data-has-audio="true"`, else it is `muted`; music, voice, replacement sound and J/L cuts are a separate `<audio>`.
8. Every `<audio>` has an `id` or it is left out of the mix. No `crossorigin` on media. Time the `<video>`, never its wrapper.
9. Only the bundled fonts (`references/format.md`) resolve by name; any other family needs `@font-face` to a file in `assets/fonts/`.
10. Asset paths: `assets/...` (no leading `/`), in sub-compositions too.
11. Grades, grain, blur and vignettes on footage go through `@cut/core` media-treatment attributes (`/media-use`), never arbitrary CSS filters. A blur that only lasts through a transition may be a CSS filter on the wrapper (HDR renders drop it).
12. A scene file puts its styles, markup and scripts inside `<template>` and styles its root as `#root`. Intended overflow or overlap: `data-layout-allow-overflow`, `data-layout-allow-overlap`.

## Keep it editable

Studio edits the tags you write.

- One scene per sub-composition, short readable ids; the root holds only scene hosts, media and audio.
- Timed elements are written in the HTML, not made by script, each with a stable `id`.
- Copy, brand colours and swappable media are variables (`data-var-text`, `data-var-src`, `var(--id)`).
- One kind per track: `data-track-kind="graphics"` on scene and overlay hosts, `captions` on the one host that holds every caption group.
- Content stays inside the 90% action-safe box, captions and key text inside 80% title-safe; Studio draws the guides, never add them.

## Work loop

- Inspect the open composition first with `studio_look` (and `studio_inspect` for any handle, plus `studio_media_info` / `studio_audio_markers` for footage, BGM beats, and narration timings) so you build on the user's latest Studio edits.
- **Never overwrite `index.html` with a temporary footage review wall**: To review multiple raw video clips, extract static JPEG contact sheets with `ffmpeg` into `.cut-cache/` (or use `library_preview` / `studio_media_info`) and inspect the images directly. Do not mount dozens of concurrent `<video>` elements at the same timestamp (hard preview decoder cap is 6 simultaneous videos to prevent macOS VideoToolbox OOM).
- Check `frame.md` / `DESIGN.md` for brand tokens (when bound) and `transcript.json` for spoken beat timings before restructuring scenes.
- For a new film over ~15 s that tells a story: read its type's reference below, then `references/story.md` and `references/spec.md` to establish concrete numbers, shot list, and timing.
- Author HTML/CSS layouts and GSAP timelines directly in source files (`Edit`/`Write`); reserve `studio_set_text`, `studio_set_style` (`target: "auto" | "rule"`), and `studio_transform` for fast surgical adjustments.
- After editing, verify without moving the user's playhead: run `studio_diagnose`, `studio_layout_snapshot`, `studio_contact_sheet` (or `studio_frames`), and `studio_render_preview` on key transitions before replying.
- Loop the edited section for immediate human review with `studio_playback({ action: "loop_range", inPoint, outPoint })`, mark chapters or beats with `studio_timeline_markers`, and deliver final MP4/WebM via `studio_export`.

## What to read

| The request | Read |
| --- | --- |
| A video to copy or remake | `/reverse-any-video` |
| An episode in a proven style | `/style-sampling` |
| Another film's style on a new topic | `references/look.md` |
| Launch, promo, feature | `references/types/launch.md` |
| Explainer, tutorial | `references/types/explainer.md` |
| Music video | `references/types/music.md` |
| Chart, numbers | `references/types/data.md` |
| Vertical or social clip | `references/types/vertical.md` |
| 3D, simulation, generative | `references/types/3d.md` |
| Character, mascot, story short | `references/types/character.md` |
| A real place or map; a website, PR or script; kinetic type | `references/film.md` |
| Captions; cards over a talking head | `references/captions.md`; `references/overlays.md` |
| Motion: eases, titles, cuts, punch-ins, speed, holds | `references/motion.md` |
| Scenes, attributes, retiming, media, lint; GSAP, Lottie, 3D, canvas | `references/format.md`; `references/runtimes.md` |

Decks: `/slideshow`. Remotion source: `/remotion-to-hyperframes`. Figma: `/figma`. Author custom domain skills with `/skill-creator` or Cut's **Skills Studio** (`Manage / + New`).
