---
name: skill-creator
description: Author, refine, and validate reusable Cut Studio skills under .agents/skills/ — including domain video workflows like script-designer, multimodal asset auto-tagging, B-roll pacing, and brand-locked templates.
---

# Cut Skill Creator

Build clean, high-leverage Cut Studio skills that agents can invoke immediately via `/skill-name` in the Cut composer. Every skill lives under `.agents/skills/<name>/SKILL.md` (with optional progressive-disclosure guides in `references/*.md`) and is symlinked directly into every Cut project.

Read `references/cut-skill-architecture.md` before drafting a new domain workflow so your skill targets Cut's real HTML/CSS/GSAP contracts, `cut_studio` WebMCP tools, `transcript.json` schema, `frame.md` brand tokens, and local motion block catalog.

## Authoring Workflow

1. **Clarify the domain outcome & trigger.**
   - Name the concrete deliverables the skill produces (e.g. structured beat sheet + updated `index.html` + synced `transcript.json`, or tagged asset manifest + timeline B-roll overlays).
   - Pick a lowercase kebab-case directory and frontmatter name matching `^[a-z0-9]+(?:-[a-z0-9]+)*$` (e.g. `script-designer`, `asset-tagger`).
   - Write a crisp `description` stating both what the skill does and when to trigger it.

2. **Design for progressive disclosure.**
   - Keep `SKILL.md` focused and procedural (target 60–180 lines): goal, inputs/outputs, step-by-step workflow, verification checklist, and guardrails.
   - Move detailed JSON schemas, scoring rubrics, prompt templates, or catalog recipes into `references/<topic>.md` and point to them by relative path (`references/...`).

3. **Bind to Cut's native capabilities (never dead external CLIs).**
   - Use Cut's live `cut_studio` WebMCP tools (`studio_look`, `studio_inspect`, `studio_seek`, `studio_frame`, `studio_set_text`, `studio_set_style`, `studio_transform`, `studio_add_animation`, `studio_update_animation`, `studio_add_keyframe`, `studio_delete_animation`, plus registered custom tools) for live composition inspection and visual verification.
   - Read/write project artifacts directly: `index.html`, `compositions/*.html`, `transcript.json` (`ScriptPanel`), `frame.md` / `DESIGN.md` (`BrandKitPanel`), `assets/`, and local `/mnt/data/home/junzhi/cut/registry` blocks.
   - Never add telemetry beacons, cloud billing/subscription checks, or external SaaS sign-in gates.

4. **Write atomically and validate with zero lint violations.**
   - Save via `PUT /api/skills/<name>` (or write `.agents/skills/<name>/SKILL.md` and `references/*.md`) and verify zero errors with `POST /api/skills/lint`.
   - Required frontmatter keys: `name`, `description`. Optional keys: `license`, `allowed-tools`, `metadata`. No other top-level keys are allowed.
   - Avoid shell-trap patterns inside inline backticks outside fenced code blocks: never put an exclamation mark or a greater-than sign immediately followed by a word character inside single backticks (use prose like "at least 150ms" or fenced code blocks instead).

5. **Confirm live availability.**
   - After saving, Cut automatically refreshes `GET /api/skills` on turn completion so `/<name>` appears immediately in composer slash autocomplete and the Skills selector without reloading the page.

## Verification Checklist

- Frontmatter parses cleanly as YAML with `name` matching the folder name and non-empty `description`.
- `POST /api/skills/lint` returns `valid: true` with 0 errors.
- Every referenced file under `references/` exists and is concise and actionable.
- Procedure specifies real Cut verification steps (`studio_look`, `studio_seek`, `studio_frame`) so downstream runs verify their visual output.
