# Cut Studio Runtime & Tooling Execution

Inside Cut Studio, composition inspection, live DOM/GSAP edits, linting, offline registry installation, local transcription, and FFmpeg video rendering run directly inside the local `@cut/*` workspace — no external CLI launcher or npm download step is required.

- Use `cut_studio` WebMCP tools (`studio_look`, `studio_inspect`, `studio_seek`, `studio_frame`, `studio_set_text`, `studio_set_style`, `studio_transform`, `studio_add_animation`, `studio_update_animation`, `studio_add_keyframe`, `studio_delete_animation`) for interactive editing and visual checks.
- Use local `ffmpeg` and `ffprobe` for media analysis and frame extraction.
- Never execute untrusted scripts from inside a received project folder.
