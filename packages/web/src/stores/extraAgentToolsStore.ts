import type { ExtraAgentToolsInput, ModelContextTool, StudioAgentToolsDeps } from "@cut/studio";
import { create } from "zustand";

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

export function buildExtraAgentToolsInput(
  entries: readonly ExtraToolEntry[],
): ExtraAgentToolsInput | undefined {
  if (entries.length === 0) return undefined;
  return (deps: StudioAgentToolsDeps) =>
    entries.map((entry) => ("tool" in entry ? entry.tool : entry.factory(deps)));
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
