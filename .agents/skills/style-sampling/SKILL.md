---
name: style-sampling
description: Make a new episode in a proven video style - Collage Explainer, Finance Explainer, Animated Science Explainer, 3D Brand Explainer, 3D True Crime - on the person's topic. Use for "an episode of", "in the style of", "sample this style", 「用这个风格做一集」. One video to copy is reverse-any-video.
---

# A new episode in a proven video style

A great episode uses a proven editorial grammar — structure, pacing, typography, color world, motion choreography, and sound design — applied cleanly to the user's own topic and voice. Never copy another creator's face, voice, footage, logo, or show name.

| Style Archetype | Slug | Makes | The person brings |
| --- | --- | --- | --- |
| Collage Explainer | `collage-explainer` | Editorial paper-cut & archival explainer on policy, history, or culture | Topic + optional voiceover |
| Finance Explainer (财经讲解) | `finance-explainer` | Data-forward financial & macroeconomic breakdown with crisp charts | Topic + optional presenter clip |
| Animated Science Explainer | `animated-science-explainer` | Bold illustrated vector/SVG science explainer | Topic + optional voiceover |
| 3D Brand Explainer | `3d-brand-explainer` | Graphic brand/design breakdown with tactile 3D & kinetic typography | Brand/topic + assets |
| 3D True Crime | `3d-true-crime` | Atmospheric dark-world documentary reconstruction with maps & timelines | Case/topic + script |

## Workflow

1. **Pick the style & topic**: if the user named one of the five archetypes (or supplied a reference clip via ReferencePanel), confirm the visual grammar and gather any local assets/brand tokens (`frame.md`).
2. **Design the beat sheet**: outline scenes, durations, visual metaphors, and narration pacing (read `references/remix.md` for episode structure), and confirm the storyboard before building full scenes.
3. **Build in Cut Studio**: assemble modular scenes under `compositions/` backed by local blocks from `/mnt/data/home/junzhi/cut/registry` (`/hyperframes-registry`) and the `/hyperframes` HTML/CSS/GSAP contract.
4. **Verify visually**: step through key beats with `studio_seek` and `studio_frame` to confirm typography hierarchy, motion pacing, contrast, and clean transitions before exporting locally in Cut Studio.
