---
name: hyperframes-cli
description: Cut Studio & application workflow commands — inspect live state, capture parallel frames & contact sheets, diagnose runtime/fonts/layout, fast-render sub-range previews, analyze media/beats, export video via cut_studio MCP tools, and manage cross-project global library assets, brand kits & project configs via cut_app MCP tools.
---

# Cut Studio & Application Workflow Operations

Inside Cut Studio, composition inspection, surgical live editing, server-authoritative visual & layout verification, dynamic motion previews, audio beat/transcript alignment, review playback, and final video export are handled natively by the embedded `@cut/studio` workspace, **17 `cut_studio` MCP tools**, **22 `cut_app` application-level MCP tools**, and `@cut/server` — with zero external CLI launcher, telemetry beacons, or cloud sign-in gates.

## Authoring Split: Native File Editing vs. `cut_studio` MCP

- **HTML/CSS structure, multi-scene layout & GSAP timelines (90% of authoring)**: edit project source files directly (`Edit` / `Write`). Do not micro-build GSAP animations via legacy per-tween MCP helpers.
- **Fast surgical single-element tweaks (`<200ms`, single undo step)**: `studio_set_text`, `studio_set_style` (batch properties atomically; pass `target: "auto"` or `target: "rule"` to update `#id` / exclusive `.class` CSS rules cleanly instead of littering inline `style=""`), and `studio_transform` (automatically falls back to `.hyperframes/studio-manual-edits.json` on multi-timeline films).

## Native `cut_studio` MCP Tools (17 Default Tools)

### Core State & Surgical Edits
| Task | Tool |
| --- | --- |
| Snapshot composition, playhead, selection, source-safe handles & clips | `studio_look` |
| Inspect ANY element's styles, text fields, box, capabilities & GSAP tweens (no prior select needed) | `studio_inspect` |
| Instant non-blocking navigation (0ms, no rehearsal modal) | `studio_seek`, `studio_select` |
| Fast atomic text, style (batch + CSS rule writeback), or transform edits | `studio_set_text`, `studio_set_style`, `studio_transform` |

### P0: Server-Authoritative Visual, Runtime & Layout Perception (Never Touches User Playhead)
| Task | Tool |
| --- | --- |
| Capture 1–16 timestamps in parallel-safe server pool (returns paths, streamUrls, contact sheet & native MCP image) | `studio_frames` |
| Render a timestamped `t=XX.XXs (#frame)` overview contact sheet JPEG (native MCP image) | `studio_frames` |
| 4-in-1 static `@cut/lint` + runtime console/pageerror/404/empty-GSAP-target + Canvas `\u0378` tofu font check + optional determinism audit | `studio_diagnose` |
| Full design-coordinate geometry snapshot + pre-computed `out_of_canvas`, `safe_area_breach`, `text_clipped`, `unexpected_multiline_wrap`, `visual_overlap`, `low_contrast` | `studio_layout_snapshot` |

### P1: Fast Dynamic Motion & Audio Alignment
| Task | Tool |
| --- | --- |
| Fast sub-range `[start, end]` MP4 render (~2s) + 4×2 micro contact sheet JPEG + `blackdetect`/`freezedetect`/EBU R128 loudness | `studio_render_preview` |
| Pure read-only media inventory, codec/fps/aspect/duration/loudness & missing composition references | `studio_media_info` |
| Single-pass PCM beat detection (`@cut/core/beats`), `silencedetect`, & `transcript.json` sentence/word timings mapped to both `sourceTime` and `compositionTime` | `studio_audio_markers` |

### P2: Review & Delivery Loop
| Task | Tool |
| --- | --- |
| 0ms live player review (`play`, `pause`, `loop_range`, `set_rate`, `set_muted`) | `studio_playback` |
| List/write/clear chapter, cue & todo flags (`markers.json` on TimelineRuler) or sync music beats (`beats/<audio>.json` on BeatStrip) | `studio_timeline_markers` |
| Start, inspect status, or cancel formal MP4/WebM/MOV/GIF export | `studio_export` |

## Standard Verification Loop

1. Call `studio_look` (and `studio_media_info` / `studio_audio_markers` when working with footage/BGM/voiceover) before authoring.
2. Author HTML/CSS/GSAP directly in project files (`Edit` / `Write`), or apply fast single-element tweaks via `studio_set_text` / `studio_set_style` / `studio_transform`.
3. Verify visually & structurally without disturbing the user's playhead:
   - `studio_diagnose` (add `checkDeterminism: true` after major timeline edits)
   - `studio_layout_snapshot` at key scene timestamps
   - `studio_frames` for multi-beat visual review
   - `studio_render_preview` on critical transitions or audio-synced moments
4. Loop the edited section for live human review with `studio_playback({ action: "loop_range", inPoint, outPoint })`, then deliver with `studio_export`.

## Application-Level `cut_app` MCP Tools (27 Tools, Zero Physical Delete)

Use `cut_app` (`--scope=app`) whenever working across projects, curating the Global Asset Library, managing Global Brand Kits, or configuring project references/scripts:

| Domain | Tools |
| --- | --- |
| **Global Asset Library (Browse, Multimodal Preview, Import & Archive)** | `library_list_folders`, `library_search`, `library_get_item`, `library_preview` (returns inline `_mcpImages` 6-frame contact sheet), `library_import_to_project` (into `assets/` or reference videos; pass `itemIds` to link up to 100 items in one call), `library_save_from_project`, `library_manage_folder`, `library_update_item` |
| **Global Asset Library Curation & Mounts** | `library_audit` (uncategorized, missing description/tags, SHA-256 duplicate clusters, missing-on-disk), `library_batch_organize` (atomic batch move/tag/describe up to 100 items), `library_ingest_files`, `library_manage_roots` (`list \| mount \| rescan \| update_meta \| unmount`) |
| **Ready-Made Motion Designs** | `motion_search` (find by use, tags, aspect), `motion_get` (parameters, poster, timing & design notes), `motion_insert` (copy into the project, place on the timeline, apply `values`) |
| **Global Brand Kits** | `brand_list_kits`, `brand_get_kit`, `brand_upsert_kit` |
| **Project Lifecycle, Creative Config & Task Dispatch** | `project_list`, `project_get`, `project_manage` (`create \| import_dir \| update \| unregister`), `project_list_resources`, `project_references`, `project_brand`, `project_script`, `project_list_sessions`, `project_dispatch_task` (recursion-guarded) |
