# Unattended & Automated Workflows in Cut Studio

When executing automated composition edits inside Cut Studio:

- Prefer deterministic `cut_studio` WebMCP tools (`studio_look`, `studio_inspect`, `studio_seek`, `studio_frame`) and direct edits inside the active project directory.
- Keep all media assets local under `assets/` so headless renders require zero external network fetches.
- Trigger final renders through `@cut/server` (`POST /api/projects/:id/render`) using local Chromium and FFmpeg.
