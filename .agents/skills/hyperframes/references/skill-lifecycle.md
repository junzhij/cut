# Skill & Composition Lifecycle in Cut Studio

Skills in `.agents/skills/` are managed directly inside Cut Studio (via `SkillStudioModal` or `/skill-creator`) and symlinked into every project's `.agents/skills/`.

- Validate draft skills with `POST /api/skills/lint` before saving with `PUT /api/skills/:name`.
- Inspect project compositions via `studio_look` and `POST /api/projects/:id/lint`.
- All skills run locally with zero external telemetry beacons or subscription checks.
