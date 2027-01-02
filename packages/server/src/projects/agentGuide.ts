import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./projectStatePaths.js";

const AGENT_GUIDE_FILES = ["CLAUDE.md", "AGENTS.md"] as const;

/** Guides earlier Cut versions wrote, before the marker below existed. */
const UNMARKED_GUIDE_HASHES = new Set<string>([
  "4f731f45dffe00456fa06032935fae907ee3c8f869f67fcb2adc132c27a36654",
  "12a7b1754d3fddaa6c7fdb8bb3b6d7eb4877fafbfe2b1fa38f77e76953152c40",
]);

const MARKER = /^<!-- cut-agent-guide ([0-9a-f]{64}) -->\n/;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const GUIDE_BODY = `# Cut video project

This folder is one video, built as HTML and rendered frame by frame. The user sees it live in Cut Studio. Skills are in \`.agents/skills/\`; read \`/hyperframes\` before your first composition edit.

Work with two things together:

- **Project files** (\`index.html\`, \`compositions/*.html\`, \`styles.css\`): write structure, layout and GSAP timelines here with your normal edit tools.
- **MCP tools**: everything the files can't tell you. They show you the picture, measure layout, hear the beats, find footage and export. Don't guess what a tool can check, and don't write a script for what a tool already does.

| Server | Covers |
| --- | --- |
| \`cut_studio\` | This project's video: look, check, tweak, play, export |
| \`cut_app\` | Everything shared: the global asset library, ready-made motion designs, brand kits, other projects |

## Which tool to use

| You need to | Call |
| --- | --- |
| Know what is on screen, what the user selected, and element handles | \`studio_look\`, then \`studio_inspect\` for one element |
| See the whole video at a glance | \`studio_frames\` with no arguments |
| See exact moments | \`studio_frames\` with \`times\`; one time gives the largest picture |
| Check motion, a transition or sound | \`studio_render_preview\` with \`start\` and \`end\` |
| Find errors, missing files, broken animations or fonts | \`studio_diagnose\` |
| Find overlap, clipped text, low contrast or content off screen | \`studio_layout_snapshot\` at a \`time\` |
| Know the project's media: size, length, loudness, library description and tags | \`studio_media_info\` |
| Get beats, silences and spoken word timings | \`studio_audio_markers\` |
| Change one text, style or position | \`studio_set_text\`, \`studio_set_style\`, \`studio_transform\` |
| Show the user a part | \`studio_seek\`, \`studio_select\`, \`studio_playback\` |
| Mark chapters, todos or beats on the timeline | \`studio_timeline_markers\` |
| Deliver the video | \`studio_export\` with \`action: "start"\` and \`waitSeconds: 45\`; while \`timedOut\` is true, \`action: "status"\` with its \`jobId\` and \`waitSeconds\` |
| Find footage, music, sounds, images or fonts the user already has | \`library_search\`; \`library_list_folders\` shows how they are organized |
| See a library item before choosing it | \`library_preview\` |
| Bring library items into this project | \`library_import_to_project\`: several at once with \`itemIds\` |
| Keep a good project file for later videos | \`library_save_from_project\` |
| Add files from the user's disk to the library | \`library_ingest_files\` (up to 50 per call) |
| Find a ready-made scene, title, transition, chart, caption or effect | \`motion_search\`, before you build one by hand |
| Read when to use a motion, its parameters, timing and design notes | \`motion_get\` |
| Learn a technique code alone can't carry, such as text passing behind a person | \`motion_search\` with \`type: "recipe"\`, then \`motion_get\` |
| Put a motion on the timeline with your texts and colors | \`motion_insert\` with \`values\` |
| Tidy the library | \`library_audit\`, then \`library_batch_organize\` |
| Use, update or read a brand | \`brand_list_kits\`, \`brand_get_kit\`, \`project_brand\` |
| Change this project's name, description, aspect ratio, duration or frame rate | \`project_manage\` with \`action: "update"\` and only the fields that change. It also updates the root of \`index.html\`; after a new ratio or duration, adjust the layout and clip times yourself |
| Manage reference videos or the script | \`project_references\`, \`project_script\` |
| Look at or hand work to another project | \`project_list\`, \`project_get\`, \`project_dispatch_task\`; \`project_list_sessions\` with \`sessionId\` and \`waitSeconds\` tells you when it is done |

## Common jobs, step by step

**Start any edit.** \`studio_look\` first: the user may have changed things since your last turn. If the job involves media, also \`studio_media_info\`.

**Use the user's own assets.** Check what is already here (\`.media/index.md\` lists library files in this project), then \`library_search\` before you make, download or ask for anything. \`library_preview\` the best few, then import all your picks in one call: \`library_import_to_project({ itemIds: [...], destSubdir: "broll" })\`. Use the returned \`projectRelativePath\` in HTML.

**Use a ready-made motion.** \`motion_search\` with words in both Chinese and English (official templates are described in Chinese, built-in items in English), \`motion_get\` the best one or two, then \`motion_insert({ motionId, start, values: { title1: "..." } })\`. Check it with \`studio_frames\`. For changes beyond the parameters, edit the returned \`compositionFile\`; its \`reference\` notes say what is safe to change. Replace every sample text and number with the user's own.

**Follow a recipe.** An item of type \`recipe\` is a written method, not a scene. \`motion_get\` returns the text and example code; work through it in order with the user's footage: material, preparation, layers, steps, checks. What the text leaves to your eye (position, size, moment), decide from \`studio_frames\`. If a step is impossible here, take the fallback it names and say so in your reply.

**Use a design marked \`referenceOnly\`.** Its look is not finished. Take over its timing, composition and method, and rebuild it with the user's real footage and pictures. Ask for footage if there is none, rather than filling the frame with drawn shapes. \`motion_insert\` refuses it unless the user asked for that very design.

**Build a new motion in the style of an existing one.** \`motion_get\` and follow its \`reference\` for timing, layers and easing; add \`includeSource: true\` only if you need to see how it is built. Don't search the disk for templates: these tools read them for you, including ones not downloaded yet.

**Cut to music or a voice.** \`studio_audio_markers\` on the audio file, place \`data-start\` and tweens on the returned \`compositionTime\`, then \`studio_render_preview\` across a few cuts.

**Follow a reference video.** \`studio_media_info\` with its \`referenceId\` for role, notes and key frames, \`studio_audio_markers\` for its rhythm, then build.

**Finish an edit.** Every time, before you reply:
1. \`studio_diagnose\` and fix what it reports.
2. \`studio_frames\`, and \`studio_layout_snapshot\` at the busiest moments. Look at the images.
3. \`studio_render_preview\` if motion, transitions or sound changed.
4. \`studio_playback\` with \`action: "loop_range"\` on the part you changed, so the user sees it.

## Reading tool results

- \`ok: false\` comes with \`error\` (the reason) and \`kind\`. Fix the input and try again; don't switch to a script.
- \`kind: "needs-approval"\` means the user confirms each change and the project is not open. Ask them to open it.
- \`studioOpen: false\` means nobody is watching. Your playback or selection was not seen, so describe the result in your reply.
- \`declined\` means the user said no to that change. Ask what they want instead of retrying.
- \`nextOffset\` means there are more results. Pass it as \`offset\` to get them.
- Handles come from \`studio_look\`. Get fresh ones after you edit the HTML.
- Checks run on the server and never move the user's playhead. \`studio_seek\`, \`studio_select\` and \`studio_playback\` do move their view.
- Independent read-only calls can run at the same time.
- Skills may mention \`npx hyperframes\`. That command does not come with Cut. Use \`studio_diagnose\` for lint, check or validate, \`studio_frames\` for snapshot, and \`studio_export\` for render. One exception: Cut has no tool of its own for cutting a person out of footage, so use \`npx --yes hyperframes@0.10.85 remove-background <in> -o <out>.webm --quality best\` (\`.png\` for a picture). It needs Node, downloads about 170 MB the first time and handles about 2 frames per second on a CPU. If it can't run, tell the user.

## Rules

1. Every timed element has \`class="clip"\`, \`data-start\` and \`data-duration\` in seconds.
2. The root \`#root\` has \`data-composition-id="main"\`, \`data-width\`, \`data-height\`, \`data-start="0"\` and \`data-duration\`.
3. Register one paused GSAP timeline: \`window.__timelines["main"] = tl\`.
4. No \`Date.now()\`, unseeded \`Math.random()\`, timers or \`repeat: -1\`.
5. Media paths are relative: \`assets/...\`, no leading slash, no remote URLs.
6. Never change a file in \`assets/\` in place. Files linked from the library are the same file as the library's copy, so an overwrite changes it in every project. Write the result to a new file name.
7. Never replace \`index.html\` with a temporary page to review footage. Use \`studio_media_info\`, \`library_preview\` or \`studio_frames\`.
8. The tools never delete library or project files. Don't delete the user's files yourself either.
`;

const GUIDE = `<!-- cut-agent-guide ${sha256(GUIDE_BODY)} -->\n${GUIDE_BODY}`;

/** True when Cut wrote `text` and nobody has changed it since. */
function isUntouchedGuide(text: string): boolean {
  const marked = MARKER.exec(text);
  return marked
    ? sha256(text.slice(marked[0].length)) === marked[1]
    : UNMARKED_GUIDE_HASHES.has(sha256(text));
}

/**
 * Updates guides an older Cut version wrote, and adds missing ones when `create` is set. A guide the user
 * edited, or wrote themselves, stays as it is. Read-only projects are skipped.
 */
export function syncAgentGuide(projectDir: string, { create = false } = {}): void {
  for (const name of AGENT_GUIDE_FILES) {
    const path = join(projectDir, name);
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile()) continue;
        const current = readFileSync(path, "utf8");
        if (current === GUIDE || !isUntouchedGuide(current)) continue;
      } else if (!create) {
        continue;
      }
      atomicWriteFileSync(path, GUIDE);
    } catch {
      // Read-only project: the prompt still describes the tools
    }
  }
}
