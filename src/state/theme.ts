import { create } from "zustand";
import { initialize } from "../native/initialize";
import { storage, storageMessage } from "../data/storage";
import { source, type Mutation } from "../data/organization";
import { preview } from "../data/preview";
import type { Preferences } from "../data/contracts";

const initial: Preferences = {
  theme: "light",
  workspace: null,
  board: null,
  revision: 0,
  layout: { width: 244, collapsed: false, sort: "manual", list: false },
};
type Patch = Partial<Omit<Preferences, "revision">>;
interface ShellState {
  prefs: Preferences;
  status: string;
  error: string | null;
  saving: boolean;
  busy: boolean;
  generation: {
    trail: number;
    boards: number;
    branches: number;
    collections: number;
  };
  start: () => () => void;
  toggle: () => void;
  patch: (p: Patch) => void;
  mutate: (m: Mutation) => Promise<void>;
}

export const useTheme = create<ShellState>((set, get) => {
  let session = 0;
  let saved = initial;
  let pending: Patch = {};
  // Mutations wait for the in-flight save. A delete may atomically advance the
  // preference revision, so buffer further input until it acknowledges.
  let flight: Promise<void> | undefined;
  async function flush(current: number) {
    set({ saving: true, error: null });
    try {
      while (current === session && Object.keys(pending).length) {
        const changes = pending;
        pending = {};
        const result = await storage.save({ ...saved, ...changes });
        if (current !== session) return;
        saved = result;
        set({ prefs: { ...saved, ...pending } });
      }
    } catch (error) {
      if (current === session) {
        pending = {};
        set({
          prefs: saved,
          error: "Preferences not saved. " + storageMessage(error),
        });
      }
    } finally {
      if (current === session) {
        flight = undefined;
        set({ saving: false });
      }
    }
  }
  function schedule() {
    if (!flight && !get().busy && Object.keys(pending).length)
      flight = flush(session);
  }
  return {
    prefs: initial,
    status: "Starting…",
    error: null,
    saving: false,
    busy: false,
    generation: { trail: 0, boards: 0, branches: 0, collections: 0 },
    start() {
      const current = ++session;
      pending = {};
      flight = undefined;
      saved = initial;
      set({
        prefs: initial,
        status: "Starting…",
        saving: false,
        busy: false,
        error: null,
      });
      void initialize()
        .then(async (result) => {
          if (current !== session) return;
          if (!result) {
            // Browser preview may lose localhost after startup. Tauri always
            // serves its own bundled resources and can load these on demand.
            await Promise.all([
              import("../features/library/Panel"),
              import("../features/library/Content"),
              import("../features/settings/Settings"),
            ]);
            if (current === session) set({ status: "Browser preview" });
            return;
          }
          saved = { ...initial, ...result.preferences };
          set({ prefs: saved, status: "Local · v" + result.version });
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
      const { layout } = get().prefs;
      const a = layout.appearance;
      get().patch({
        ...(a?.system && {
          layout: { ...layout, appearance: { ...a, system: false } },
        }),
        theme: get().prefs.theme === "dark" ? "light" : "dark",
      });
    },
    patch(changes) {
      const { prefs, status } = get();
      if (status === "Starting…") return;
      if (status === "Browser preview" && changes.board)
        preview.open(changes.board);
      set({ prefs: { ...prefs, ...changes } });
      if (status.startsWith("Local")) {
        pending = { ...pending, ...changes };
        schedule();
      }
    },
    async mutate(m) {
      if (get().busy) throw "busy";
      if (
        !get().status.startsWith("Local") &&
        get().status !== "Browser preview"
      )
        throw "worker";
      const current = session;
      set({ busy: true });
      try {
        if (flight) await flight;
        if (current !== session) throw "cancelled";
        const result = await source(get().status.startsWith("Local")).mutate(m);
        if (current !== session) throw "cancelled";
        if (
          m.action.type === "delete" &&
          result &&
          result.revision !== saved.revision
        ) {
          saved = result;
          set({ prefs: { ...saved, ...pending } });
        }
        set(({ generation: g }) => ({
          generation: {
            ...g,
            trail: g.trail + 1,
            boards: g.boards + Number(m.kind === "board"),
            branches:
              g.branches + Number(m.kind === "project" || m.kind === "folder"),
            collections: g.collections + Number(m.kind === "collection"),
          },
        }));
      } finally {
        if (current === session) {
          set({ busy: false });
          schedule();
        }
      }
    },
  };
});
