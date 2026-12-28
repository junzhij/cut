# Cut Skill Architecture Reference

Use this reference when authoring new Cut Studio skills under `.agents/skills/<name>/`.

## 1. Skill Folder Structure

```text
.agents/skills/<skill-name>/
├── SKILL.md                    # Required: YAML frontmatter + concise procedural instructions
└── references/                 # Optional: deep schemas, rubrics, templates, examples
    ├── schema.md
    └── examples.md
```

### Frontmatter Contract

```yaml
---
name: script-designer
description: Design hook-body-CTA video scripts, map beat timing to ScriptPanel transcript.json, and stage scene cuts in Cut Studio.
---
```

Allowed top-level YAML keys:
- `name` (required): lowercase kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), must match directory name.
- `description` (required): concise description of capabilities and trigger conditions.
- `license` (optional): string.
- `allowed-tools` (optional): string or list of strings.
- `metadata` (optional): YAML object.

## 2. Native Cut Studio Capabilities

### Composition Contract (HTML + CSS + GSAP)
- Entry file: `index.html` (plus modular sub-compositions in `compositions/*.html`).
- Root attributes: `data-composition-id`, `data-width`, `data-height`, `data-fps`, `data-duration`, `data-start`.
- Element addressing: `data-hf-id` / `id` attributes allow deterministic updates through Studio and WebMCP.
- Timeline runtime: `window.__timelines` and `window.__player` drive deterministic frame-accurate seeking and FFmpeg rendering.
- Project config: `hyperframes.json` or `cut.json` at project root.

### Live `cut_studio` WebMCP Tools
Prefer these tools for inspecting and editing the open project without blind guesswork:
- **Inspect / Verify (read-only)**:
  - `studio_look` — snapshot active composition, playhead, duration, selection, scene handles, and timeline clips.
  - `studio_inspect` — read computed styles, inline styles, text fields, bounding box, and GSAP animations for a handle.
  - `studio_frame` — render a PNG at the current playhead or a specific timestamp `time` for visual inspection.
- **Playhead & Selection**:
  - `studio_seek` — seek playhead to `time` seconds and pause.
  - `studio_select` — highlight a layer handle in the live canvas and inspector.
- **Direct Authoring (rehearsed in Studio)**:
  - `studio_set_text` — edit text content on a source-safe handle.
  - `studio_set_style` — apply CSS inline styles on a handle.
  - `studio_transform` — move (`x`, `y`), resize (`width`, `height`), or rotate (`rotate` deg).
  - `studio_add_animation`, `studio_update_animation`, `studio_add_keyframe`, `studio_delete_animation` — author and refine GSAP tweens/keyframes.
- **Custom Host Extension Tools**:
  - Cut supports additional WebMCP tools registered via `StudioApp` (`extraAgentTools`) and routed through `McpRouter`. Domain skills can document and invoke custom tools when registered.

### Project Workspace Artifacts
- **`transcript.json`** (`ScriptPanel`): array of `{ id, text, start, end, speaker? }` objects in seconds. Supports word-level click-to-seek, filler cuts, SRT/VTT export, and script-anchored beat planning.
- **`frame.md` / `DESIGN.md`** (`BrandKitPanel`): brand palette tokens, typography pairings, logo paths (`assets/brand-kit/*`), voice/tone rules, and motion easing constraints.
- **`assets/`**: project media clips, images, audio, and reference videos (`reference-*`).
- **Offline Block Registry**: `/mnt/data/home/junzhi/cut/registry` holds 450+ reusable motion blocks and components (`registry/blocks/*`, `registry/components/*`), available offline through Studio's Catalog tab (`GET /api/registry/blocks`, `POST /api/projects/:id/registry/install`).

## 3. Domain Skill Patterns

### Pattern A: `script-designer`
- Inputs: topic brief, audience, target duration, optional `frame.md` brand tone, optional existing `transcript.json`.
- Outputs:
  1. Structured Hook (0–3s) / Setup / Core Beats / Proof / CTA script with per-beat duration targets and visual cues.
  2. Synchronized `transcript.json` draft (or tightened cut plan over an existing transcript).
  3. Scene scaffold in `index.html` / `compositions/*.html` aligned to the beat timestamps, visually checked with `studio_seek` + `studio_frame`.

### Pattern B: Multimodal Asset Auto-Tagger (`asset-tagger`)
- Inputs: project media files under `assets/` (video clips, stills, audio).
- Outputs:
  1. Keyframe/audio metadata extraction using local `ffprobe` / `ffmpeg` frame strips.
  2. Structured `assets/manifest.json` tagging each clip with `shotType`, `subjects`, `mood`, `dominantColors`, `speechWindow`, `suggestedUse` (`hook`, `broll`, `cutaway`, `cta`).
  3. Timeline placement recommendations aligned to `transcript.json` spoken beats.

## 4. Inline Backtick Safety Rules

Claude Code and Codex skill parsers check inline backtick spans outside fenced code blocks for shell-like syntax:
- Never include an exclamation character inside single backticks (write prose or use a fenced code block).
- Never include `>` immediately followed by a letter or digit inside single backticks (write `150ms+` or "over 150ms" instead, or put it in a fenced code block).
- HTML tags like `<div>` or `</section>` are safe because `>` is followed by a closing backtick or `<`.
