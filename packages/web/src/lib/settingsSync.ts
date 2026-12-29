import type { CutLocale, SettingsResponse } from "@cut/shared";
import { api } from "./api";
import type { CutTheme } from "../stores/uiStore";

export interface SettingsPreferencePatch {
  locale?: CutLocale;
  theme?: CutTheme;
}

type PreferenceUpdater = (patch: SettingsPreferencePatch) => Promise<SettingsResponse>;

/**
 * Creates a latest-wins serialized preference persistence queue so rapid
 * theme/locale toggles across LocaleToggle, SettingsModal, WorkspaceHeader,
 * and CommandPaletteModal never race on PUT /api/settings and can never let
 * an older slower response overwrite the user's most recent choice.
 */
export function createSettingsPreferenceQueue(updater: PreferenceUpdater) {
  let pendingPatch: SettingsPreferencePatch | null = null;
  let pendingCallbacks: Array<(res: SettingsResponse) => void> = [];
  let inFlight = false;
  let idleWaiters: Array<() => void> = [];

  const notifyIdle = () => {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const flush = () => {
    const patch = pendingPatch;
    const callbacks = pendingCallbacks;
    pendingPatch = null;
    pendingCallbacks = [];

    if (!patch) {
      inFlight = false;
      notifyIdle();
      return;
    }

    void updater(patch)
      .then((res) => {
        // Only surface response to callers if no newer patch superseded it
        if (!pendingPatch) {
          for (const cb of callbacks) cb(res);
        }
      })
      .catch(() => {
        // Local persistence already succeeded; ignore transient network hiccup
      })
      .finally(() => {
        if (pendingPatch) {
          flush();
        } else {
          inFlight = false;
          notifyIdle();
        }
      });
  };

  return {
    enqueue(patch: SettingsPreferencePatch, onApplied?: (res: SettingsResponse) => void): Promise<void> {
      pendingPatch = { ...(pendingPatch ?? {}), ...patch };
      if (onApplied) pendingCallbacks.push(onApplied);
      if (!inFlight) {
        inFlight = true;
        flush();
      }
      return new Promise<void>((resolve) => {
        if (!inFlight && !pendingPatch) {
          resolve();
        } else {
          idleWaiters.push(resolve);
        }
      });
    },
  };
}

const defaultQueue = createSettingsPreferenceQueue((patch) => api.updateSettings(patch));

export function persistSettingsPreferences(
  patch: SettingsPreferencePatch,
  onApplied?: (res: SettingsResponse) => void,
): Promise<void> {
  return defaultQueue.enqueue(patch, onApplied);
}

/**
 * Formats the auto-discovered auth token path shown in the `cut_app` Connection
 * Center header badge:
 * - When a custom `CUT_AUTH_TOKEN_FILE` override is present in the generated MCP
 *   client snippet env, always display that exact path so the badge matches the snippet.
 * - Otherwise shorten the default `<HOME>/.cut/auth.token` to `~/.cut/auth.token`.
 */
export function formatAppMcpTokenPath(
  tokenFilePath: string | null | undefined,
  customEnvTokenFile?: string | null,
): string {
  const custom = customEnvTokenFile?.trim();
  if (custom) return custom;
  const raw = tokenFilePath?.trim();
  if (!raw) return "~/.cut/auth.token";
  if (/(?:^|[\\/])\.cut[\\/]auth\.token$/.test(raw)) {
    return "~/.cut/auth.token";
  }
  return raw;
}
