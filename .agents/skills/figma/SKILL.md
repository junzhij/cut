---
name: figma
description: Bring Figma into a HyperFrames video - rendered assets, brand tokens, components, storyboard frames as reconstructed motion (frames read as states, not slides), shaders and connector-assisted motion. Use when the person asks to use a Figma design, frame, logo or brand in a video; a bare figma.com link is not that ask.
---

# Figma → Cut Studio

Every import freezes a local asset inside the project (`assets/` or `compositions/components/`) so renders never call Figma over the network. Use the Figma REST API with `FIGMA_TOKEN` (or an active Figma MCP connector / native export from the user) and inspect imported scenes in Cut Studio with `studio_look` and `studio_frame`.

## Access

`FIGMA_TOKEN` in the shell or the project `.env`. Check it exists before the first command; if not, tell the person how to make one and stop: figma.com → Settings → Security → Personal access tokens, read-only **File content** and **File metadata**, plus **Library content** for `tokens` on non-Enterprise plans. They set it themselves; never ask them to paste it into the chat.

| Error | Meaning |
| --- | --- |
| `BAD_TOKEN` (401) | Expired or revoked: make a new one |
| `FORBIDDEN` (403) | The message names the missing scope, or the file isn't visible to the account |
| `REQUIRES_ENTERPRISE` (403, variables) | Not a failure: the published-styles fallback already ran |
| `RATE_LIMITED` (429) | Already retried with backoff; wait a minute or import fewer nodes per call |

## Import Workflow

- **A layer, logo or image**: export via the Figma REST `/v1/images/:fileKey` endpoint (or Figma MCP connector) at SVG for vectors/logos or 2x PNG for raster, and freeze directly into `assets/` so `/media-use` and local renders resolve it offline.
- **Brand colours and type**: read Figma file variables or published styles via the Figma REST API or connector, cache the raw response in `.media/figma-cache/`, record bindings in `.media/figma-bindings.jsonl` (`{kind:"binding", figmaId, sourceFileKey, compositionVariableId:"figma:<name>", version}`), and write the tokens into `data-composition-variables` and `frame.md`.
- **A frame as editable HTML at exact geometry**: author the component under `compositions/components/<name>/` using `var(--slug, #literal)` for token-bound fills, marking unresolved tokens with `data-figma-unresolved`. Ask once which library file owns an unresolved token; never guess by hex.
- Check hero components against Figma's rendered PNG export using `studio_frame`. Text drift is the usual cause; report drift you can't fix instead of hand-tweaking silently.

## Motion (connector)

1. Fetch motion context for the parent frame in one recursive request; cache the raw JSON in `.media/figma-cache/`.
2. Normalise motion curves into GSAP tweens/timelines inside `@cut/core` (paused, finite, a literal `window.__timelines` key), dropping loop-wrap tail keyframes and keeping cubic-bezier eases via `CustomEase`.
3. Verify against Figma's own export using `studio_seek` + `studio_frame` or `node <SKILL_DIR>/scripts/verify-motion.mjs --reference <export.mp4> --render <render.mp4> --crop WxH+X+Y`.
4. A track that won't translate: export it, freeze the MP4 and place it as `<video class="clip">`.

## Shaders

Figma's export path flattens shaders to their base colour, and shader source is only reachable for library-published styles. Ask the person for a native export of that frame (PNG or MP4) and place it as an asset or clip.

## Storyboards: frames are KEYFRAMES, not slides

Two frames holding the same element describe that element's state through time: animate the element between the states. Playing the frames back to back as stills is the failure mode.

1. Scenes are every frame-sized node in the section, named frames and loose full-frame rectangles alike: filter by size, not type or name. Order by `absoluteBoundingBox.x`.
2. Match children across neighbouring frames by name first, then by similar size and position. Tween geometry between states; crossfade two exports in place when the pixels changed. Export one asset per element, not one still per frame. Unmatched children enter or exit at their scene's beat.
3. Text nodes below the strip are motion notes for the scene above them, not on-screen copy. A note about motion inside a scene ("lines reveal one after another") means import that frame as a component and animate it.
4. Export in batches of about 4 scene frames per call: past about 12 ids `/v1/images` times out.
5. Frames that are one product UI in successive states: rebuild the UI as live DOM: code what changes state, freeze what doesn't, and treat each frame change as an interaction to perform (the cursor moves, clicks, the screen responds), not a tween to apply.
6. Stills are the fallback, only for frames with no shared elements.

Never leave a Figma URL in the composition.
