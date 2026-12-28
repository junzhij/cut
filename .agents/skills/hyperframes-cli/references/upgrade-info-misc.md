# Workspace Maintenance & Diagnostics

Cut Studio runs self-contained inside the `@cut/*` monorepo:

- Check local binary availability (`ffmpeg`, `ffprobe`, `chromium`, `git`, local Whisper/Parakeet) in Cut Settings (`GET /api/settings`).
- Validate compositions via Studio's Lint action (`POST /api/projects/:id/lint`).
- Manage skills in Cut Skills Studio (`GET/PUT/DELETE /api/skills/:name`) or via `/skill-creator`.
