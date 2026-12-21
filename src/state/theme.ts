import { create } from "zustand";
import { initialize } from "../native/initialize";
import { storage, storageMessage } from "../data/storage";
import type { Preferences } from "../data/contracts";

interface ShellState {
  dark: boolean;
  status: string;
  error: string | null;
  saved: Preferences | null;
  saving: boolean;
  start: () => () => void;
  toggle: () => void;
}

export const useTheme = create<ShellState>((set, get) => {
  let session = 0;
  // Only one save is in flight. Reconcile with the latest click after each
  // acknowledgement so that rapid changes cannot race on the same revision.
  async function flush(current: number) {
    set({ saving: true, error: null });
    try {
      while (current === session) {
        const { saved, dark } = get();
        if (!saved || dark === (saved.theme === "dark")) break;
        const result = await storage.save({
          ...saved,
          theme: dark ? "dark" : "light",
        });
        if (current === session) set({ saved: result });
      }
    } catch (error) {
      if (current === session)
        set({
          dark: get().saved?.theme === "dark",
          error: "Theme not saved. " + storageMessage(error),
        });
    } finally {
      if (current === session) set({ saving: false });
    }
  }
  return {
    dark: false,
    status: "Starting…",
    saved: null,
    error: null,
    saving: false,
    start() {
      const current = ++session;
      set({
        saved: null,
        saving: false,
        dark: false,
        error: null,
        status: "Starting…",
      });
      void initialize()
        .then((result) => {
          if (current !== session) return;
          if (!result) {
            set({ status: "Browser preview" });
            return;
          }
          set({
            dark: result.preferences.theme === "dark",
            saved: result.preferences,
            status: "Local · v" + result.version,
          });
        })
        .catch((error) => {
          if (current === session)
            set({
              status: "Unavailable",
              error: "Local storage unavailable. " + storageMessage(error),
            });
        });
      return () => {
        if (current === session) session++;
      };
    },
    toggle() {
      if (get().status === "Starting…") return;
      set((s) => ({ dark: !s.dark }));
      if (get().saved && !get().saving) void flush(session);
    },
  };
});
