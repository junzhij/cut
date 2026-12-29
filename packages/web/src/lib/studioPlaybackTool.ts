import { usePlayerStore, type ModelContextTool } from "@cut/studio";

export interface StudioPlaybackInput {
  action?: unknown;
  inPoint?: unknown;
  outPoint?: unknown;
  rate?: unknown;
  muted?: unknown;
}

export function createStudioPlaybackTool(): ModelContextTool {
  return {
    name: "studio_playback",
    title: "Control Studio review playback",
    description:
      "Control Studio's live playback transport immediately (0ms, non-blocking): play, pause, loop_range [inPoint, outPoint], set_rate, or set_muted.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["play", "pause", "loop_range", "set_rate", "set_muted"],
        },
        inPoint: { type: "number", minimum: 0 },
        outPoint: { type: "number", minimum: 0 },
        rate: { type: "number", minimum: 0.25, maximum: 4 },
        muted: { type: "boolean" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    execute: async (rawInput: object) => {
      const input = rawInput as StudioPlaybackInput;
      const action = input.action;
      const player = usePlayerStore.getState();
      const duration = Math.max(0, player.duration || 0);

      if (action === "play") {
        player.requestPlayback(true);
        return {
          ok: true,
          action,
          isPlaying: true,
          playhead: usePlayerStore.getState().currentTime,
          duration,
        };
      }

      if (action === "pause") {
        player.requestPlayback(false);
        return {
          ok: true,
          action,
          isPlaying: false,
          playhead: usePlayerStore.getState().currentTime,
          duration,
        };
      }

      if (action === "loop_range") {
        const rawIn =
          typeof input.inPoint === "number" && Number.isFinite(input.inPoint) ? input.inPoint : 0;
        const rawOut =
          typeof input.outPoint === "number" && Number.isFinite(input.outPoint)
            ? input.outPoint
            : duration;
        const clampedIn = Math.max(0, duration > 0 ? Math.min(duration, rawIn) : rawIn);
        const clampedOut = Math.max(0, duration > 0 ? Math.min(duration, rawOut) : rawOut);
        if (clampedOut <= clampedIn) {
          return {
            ok: false,
            kind: "invalid",
            error: "outPoint must be greater than inPoint",
          };
        }
        player.setInPoint(clampedIn);
        player.setOutPoint(clampedOut);
        player.setLoopEnabled(true);
        player.requestSeek(clampedIn);
        player.requestPlayback(true);
        return {
          ok: true,
          action,
          inPoint: clampedIn,
          outPoint: clampedOut,
          loopEnabled: true,
          isPlaying: true,
          playhead: clampedIn,
          duration,
        };
      }

      if (action === "set_rate") {
        if (typeof input.rate !== "number" || !Number.isFinite(input.rate)) {
          return { ok: false, kind: "invalid", error: "rate must be a finite number" };
        }
        const rate = Math.max(0.25, Math.min(4, input.rate));
        player.setPlaybackRate(rate);
        return {
          ok: true,
          action,
          playbackRate: rate,
          playhead: usePlayerStore.getState().currentTime,
          duration,
        };
      }

      if (action === "set_muted") {
        const muted = input.muted !== false;
        player.setAudioMuted(muted);
        return {
          ok: true,
          action,
          muted,
          playhead: usePlayerStore.getState().currentTime,
          duration,
        };
      }

      return {
        ok: false,
        kind: "invalid",
        error: "action must be one of: play, pause, loop_range, set_rate, set_muted",
      };
    },
  };
}
