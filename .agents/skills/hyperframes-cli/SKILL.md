---
name: hyperframes-cli
description: Cut Studio & composition workflow commands — inspect live state, seek/capture frames, edit layers/GSAP animations, lint compositions, install offline blocks, and export video via cut_studio MCP tools and local services.
---

# Cut Studio Workflow Operations

Inside Cut Studio, composition inspection, live editing, frame capture, linting, registry installation, and video export are handled natively by the embedded `@cut/studio` workspace, `cut_studio` WebMCP tools, and `@cut/server` — with zero external CLI launcher, telemetry beacons, or cloud sign-in gates.

## Native `cut_studio` MCP Tools

| Task | Tool / Endpoint |
| --- | --- |
| Snapshot composition, playhead, selection & clips | `studio_look` |
| Inspect element styles, box, text fields & GSAP tweens | `studio_inspect` |
| Seek playhead to exact time (seconds) | `studio_seek` |
| Capture rendered frame PNG for visual review | `studio_frame` |
| Select element in Studio canvas & inspector | `studio_select` |
| Edit text or inline CSS styles on a handle | `studio_set_text`, `studio_set_style` |
| Move, resize, or rotate a layer | `studio_transform` |
| Add, update, keyframe, or delete GSAP animations | `studio_add_animation`, `studio_update_animation`, `studio_add_keyframe`, `studio_delete_animation` |

## Local Workspace Services

- **Composition Lint**: `POST /api/projects/:id/lint` (powered by `@cut/lint`).
- **Offline Block Catalog**: `GET /api/registry/blocks` & `POST /api/projects/:id/registry/install` backed by `/mnt/data/home/junzhi/cut/registry`.
- **Local Transcription & Script Sync**: `POST /api/cut/projects/:id/transcript/transcribe` (local `whisper-cli` / `sherpa-onnx-offline` or optional OpenAI API key) and `transcript.json`.
- **Brand Tokens**: `frame.md` / `DESIGN.md` via `GET/PUT /api/cut/projects/:id/brand-kit`.
- **Export / Render**: Cut Studio top-bar **Export** button or `POST /api/projects/:id/render` (powered by `@cut/producer` + local Chromium + local FFmpeg).

## Standard Verification Loop

1. Call `studio_look` before editing so you build on the user's latest canvas and timeline state.
2. Make surgical edits via `cut_studio` tools or direct HTML/CSS/JS edits inside the project directory.
3. Verify visual output at key timestamps using `studio_seek` + `studio_frame`.
4. Confirm zero lint errors and let the user review the live Studio preview before final export.
