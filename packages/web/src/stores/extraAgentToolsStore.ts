import type { ExtraAgentToolsInput, ModelContextTool, StudioAgentToolsDeps } from "@cut/studio";
import { create } from "zustand";
import { createStudioPlaybackTool } from "../lib/studioPlaybackTool";

type ExtraToolEntry =
  | { id: string; tool: ModelContextTool }
  | { id: string; factory: (deps: StudioAgentToolsDeps) => ModelContextTool };

interface ExtraAgentToolsState {
  entries: ExtraToolEntry[];
  registerTool: (tool: ModelContextTool) => () => void;
  registerToolFactory: (
    id: string,
    factory: (deps: StudioAgentToolsDeps) => ModelContextTool,
  ) => () => void;
  unregisterTool: (id: string) => void;
  clear: () => void;
}

export const useExtraAgentToolsStore = create<ExtraAgentToolsState>((set) => ({
  entries: [],

  registerTool: (tool) => {
    set((s) => ({
      entries: [...s.entries.filter((e) => e.id !== tool.name), { id: tool.name, tool }],
    }));
    return () => {
      set((s) => ({ entries: s.entries.filter((e) => e.id !== tool.name) }));
    };
  },

  registerToolFactory: (id, factory) => {
    set((s) => ({
      entries: [...s.entries.filter((e) => e.id !== id), { id, factory }],
    }));
    return () => {
      set((s) => ({ entries: s.entries.filter((e) => e.id !== id) }));
    };
  },

  unregisterTool: (id) => {
    set((s) => ({ entries: s.entries.filter((e) => e.id !== id) }));
  },

  clear: () => set({ entries: [] }),
}));

const BUILTIN_HOST_TOOLS: readonly ModelContextTool[] = [createStudioPlaybackTool()];

export function buildExtraAgentToolsInput(
  entries: readonly ExtraToolEntry[],
): ExtraAgentToolsInput {
  return (deps: StudioAgentToolsDeps) => {
    const custom = entries.map((entry) => ("tool" in entry ? entry.tool : entry.factory(deps)));
    const names = new Set(custom.map((t) => t.name));
    const merged = [...custom];
    for (const builtin of BUILTIN_HOST_TOOLS) {
      if (!names.has(builtin.name)) merged.push(builtin);
    }
    return merged;
  };
}

declare global {
  interface Window {
    __cutRegisterExtraAgentTool?: (tool: ModelContextTool) => () => void;
    __cutUnregisterExtraAgentTool?: (name: string) => void;
  }
}

if (typeof window !== "undefined") {
  window.__cutRegisterExtraAgentTool = (tool: ModelContextTool) =>
    useExtraAgentToolsStore.getState().registerTool(tool);
  window.__cutUnregisterExtraAgentTool = (name: string) =>
    useExtraAgentToolsStore.getState().unregisterTool(name);
}
