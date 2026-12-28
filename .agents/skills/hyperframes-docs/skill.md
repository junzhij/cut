---
name: hyperframes-docs
description: Find answers in the bundled HyperFrames & Cut Studio composition documentation (HTML rendered to video). Use to look up how a composition attribute, GSAP timeline contract, or Studio feature works. To make or edit videos, invoke /hyperframes or author custom workflows with /skill-creator.
license: Apache-2.0
---

# Cut & HyperFrames Documentation Reference

Cut Studio renders HTML, CSS, and GSAP timelines to video deterministically inside the self-contained `@cut/*` monorepo. This skill points an agent to the bundled documentation files inside `.agents/skills/hyperframes-docs/`.

## Making or editing videos in Cut Studio

- Invoke `/hyperframes` for the full HTML/CSS/GSAP render contract and Cut Studio work loop.
- Invoke `/hyperframes-registry` to browse the 450+ offline blocks in `/mnt/data/home/junzhi/cut/registry`.
- Invoke `/skill-creator` (or open Cut's **Skills Studio**) to author and lint reusable domain skills under `.agents/skills/`.
- Use `cut_studio` WebMCP tools (`studio_look`, `studio_inspect`, `studio_seek`, `studio_frame`, `studio_set_text`, `studio_set_style`, `studio_transform`, and GSAP animation tools) for live editing and verification.

## Looking up local docs

- Search the bundled Markdown/MDX documentation right inside `.agents/skills/hyperframes-docs/` (for example `docs.json` for page index and topic `.mdx` files).
- Inspect package source and contracts directly under `packages/{core,studio,studio-server,engine,producer,sdk,lint,parsers}/`.
