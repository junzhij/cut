# Reverse a Video — Local Session Start & Handover

Start any video recreation directly inside the Cut Studio project:

1. Probe the reference video with `ffprobe` (or Cut's ReferencePanel) to capture exact `width`, `height`, `fps`, frame count, and audio tracks.
2. Configure the root `index.html` composition with exact `data-width`, `data-height`, `data-fps`, and `data-duration` matching the source.
3. Extract cut-point and transition frames with local `ffmpeg` into a scratch directory outside `assets/`, keeping only cropped reusable sub-assets in `assets/`.
4. Verify key timestamps using `studio_seek` and `studio_frame`, run Studio's composition lint check, and summarize rebuilt elements and any substituted fonts in `REVERSE.md`.
