---
name: hyperframes-registry
description: About 450 ready-made Cut blocks and components installed as editable source - transitions, overlays, titles, kinetic type, captions, charts, map overlays, 3D, camera moves. Use it before hand-building any named visual (CRT scanlines, glitch, film grain, a chart); also for Cut Studio's offline Catalog.
---

# Cut Offline Block & Component Registry

Starting from a verified block or component is faster and usually cleaner than writing an effect from scratch. Items come from Cut's template market (the built-in catalog, the official template repository and repositories the user linked). Each installs as ordinary editable source inside your project's `compositions/` folder.

## Find and install

- **In Cut Studio UI**: open the template market or the **Catalog** tab, then add or drag an item onto the timeline.
- **From an agent**: call the `cut_app` MCP tools: `motion_search` to find candidates by use, `motion_get` for parameters and design notes, `motion_insert` to copy one into the project and place it on the timeline. They cover every source, including items not downloaded yet, so don't read registry files or run a CLI for this. Type `recipe` is a written method to follow step by step with the user's footage; `referenceOnly` marks a design to learn from and rebuild, not to insert.
- Names in the tables below are built-in items: their motion ID is `cut/<name>`.

## What's in it

| Blocks: a scene with its own timeline | Examples |
| --- | --- |
| Transitions | `beat-freeze-cut`, `chromatic-radial-split`, `cinematic-zoom` |
| Overlays and lower thirds | `camcorder-hud`, `editorial-flash-overlay`, `lt-clean-bar` |
| Title cards and kinetic type | `canopy-part-title`, `code-slice-hero` |
| Social, chat and UI cards | `ai-chat-reveal`, `chatgpt-exchange` |
| Code, charts, data and maps | `code-diff`, `bar-chart-race`, `data-chart` |
| 3D, shader and backgrounds | `app-showcase`, `aurora`, `blob` |

| Components: a snippet merged into your scene | Examples |
| --- | --- |
| Motion primitives and text effects | `agent-cursor`, `blur-in`, `bottom-up-letters` |
| Caption styles | `caption-clip-wipe`, `caption-editorial-emphasis` |
| Camera moves | `camera-shake`, `camera-scan-gate` |
| Product demo and UI props | `before-after-wipe`, `browser-device-stage` |
| Textures, particles and effects | `ascii-render-pass`, `grain-overlay` |

## Wiring

- **Block**: installs to `compositions/<name>.html`. Mount it with `data-composition-src`, `data-composition-id` matching the block's own id, `data-start` and the `data-duration` you need; `motion_insert` writes this host for you. `references/wiring-blocks.md`.
- **Component**: installs to `compositions/components/<name>.html`. Copy its markup, `<style>` and script into your scene, and follow its comment block if it hooks into your timeline. `references/wiring-components.md`.
- Take the largest unit that fits, then edit it. Keep an installed item's ids prefixed as they are, so two items can't collide.
- An item keeps its own variables; set them for one mount with `data-variable-values` on its host (`motion_insert` writes that from `values`), and point its colour and font variables at your brand's.
- Beat-synced blocks take hit times from `beats/<audio>.json` (computed via `@cut/core` beat detection or local FFmpeg/onset analysis): the beat times minus the mount's `data-start`.
- Install paths come from `hyperframes.json` (`references/install-locations.md`).

## Contributing

Authoring a new block or component for an upstream PR: `references/contributing.md`, starter templates in `references/templates.md`, quality bar in `references/component-quality-bar.md`.
