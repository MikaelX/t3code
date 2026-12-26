import type { OrchestrationV2AccountPick } from "@t3tools/contracts/orchestrationV2";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/**
 * The account pick a composer has not sent yet, by composer target key. Persisted beside the
 * draft, so a reload cannot send a picked account without saying the user picked it.
 */
export const useAccountPickStore = create<{
  picks: Readonly<Record<string, OrchestrationV2AccountPick>>;
  setPick: (key: string, pick: OrchestrationV2AccountPick | undefined) => void;
}>()(
  persist(
    (set) => ({
      picks: {},
      setPick: (key, pick) =>
        set((state) => {
          if (state.picks[key] === pick) return state;
          const { [key]: _previous, ...rest } = state.picks;
          return { picks: pick === undefined ? rest : { ...rest, [key]: pick } };
        }),
    }),
    {
      name: "t3code:account-picks:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
    },
  ),
);
