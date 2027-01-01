import type { StoreApi, UseBoundStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

/**
 * Read a few fields of a store and redraw only when one of them changes. Calling a store hook with
 * no selector redraws on every change, which for a chat store means every piece of streamed text.
 */
export function usePicked<S, K extends keyof S>(
  store: UseBoundStore<StoreApi<S>>,
  ...keys: K[]
): Pick<S, K> {
  return store(
    useShallow((state: S) => {
      const picked = {} as Pick<S, K>;
      for (const key of keys) picked[key] = state[key];
      return picked;
    }),
  );
}
