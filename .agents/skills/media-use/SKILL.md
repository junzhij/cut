---
name: media-use
description: Get or make any media for a HyperFrames video - music, sound effects, images, icons, logos, voiceover, avatar and generated video, transcripts, cutouts, colour grades and looks - with HeyGen or free local tools, and mix placed audio. Also for footage that looks dark, flat or dull, or should be stylized or hidden.
---

# Media in Cut Studio

Media lands as local project files under `assets/` (or `assets/brand-kit/`) so preview and FFmpeg renders stay 100% deterministic and offline. Never reference remote unpinned URLs in final compositions.

## Local-First Media Tools

| Need | Local / Cut Workspace Tooling | Optional User API Key (Settings) |
| --- | --- | --- |
| Transcription (`transcript.json`) | Cut ScriptPanel local ASR (`whisper-cli` / `sherpa-onnx-offline`) or SRT/VTT/Text import | OpenAI `whisper-1` (`OPENAI_API_KEY`) |
| Frame extraction, probing & waveforms | Local `ffmpeg` & `ffprobe` (`$HOME/.local/bin`) | |
| Audio mixing & loudness | Local `ffmpeg` filters / `<audio>` volume & fade attributes in HTML | |
| Cutouts & image prep | Local Python/ONNX (`u2net_human_seg.onnx`) or `ffmpeg` chroma/luma masks | |
| Voiceover / Music / Generated shots | Local Kokoro TTS / user-uploaded clips in `assets/` | Optional Gemini / OpenAI / HeyGen keys configured in Settings |

**Self-hosted workspace rule:** Use Cut's native ScriptPanel, BrandKitPanel, ReferencePanel, and local `ffmpeg`/`ffprobe` first. Never prompt the user to sign in to a third-party SaaS account or purchase subscriptions; only use cloud providers when the user has explicitly configured an API key in Cut Settings.

## Looks on real footage

Feedback that footage is dark, flat or dull, should feel retro or printed, needs a face hidden, or needs a reveal is media intent. Inspect the real `<img>`/`<video>` via `studio_inspect`, pick one intent, and follow `references/media-treatments.md` to persist media-treatment attributes cleanly in HTML rather than ad-hoc CSS filter hacks.

## Offer once, never add silently

Scan a piece you build or review once for concrete gaps (on-screen text with no voiceover, emoji standing in for icons, placeholder images, silent cuts, 10 s+ with no music, a colour cast) and offer the fixes in one ask. No signal, no suggestion; respect "leave it".

## Where to look

| Task | Read |
| --- | --- |
| Resolve, reuse, adopt, ingest, flags | `references/resolve.md` |
| Grading, LUTs, `grade-compare` | `references/grading.md` |
| Voiceover, music, sound effects, captions, transcription | `references/audio.md` |
| Cut, reframe or transform media; direct `heygen` recipes | `references/operations.md` |
| Treatments, realtime effects, overlays, reveals | `references/media-treatments.md` |
| Install, sign-in, credentials, `--provider`, `--local-only`, RAM ladders | `references/setup-providers.md` |
| `media-use generate`, HeyGen transcription, prices | `references/heygen.md` |
| Fades, gain, ducking, automation, effects, buses on placed tracks | `references/mixing.md` |
| Local commands: grade, cutout, loudness, beats | `references/local.md` |
| Remembered preferences | `references/memory.md` |
