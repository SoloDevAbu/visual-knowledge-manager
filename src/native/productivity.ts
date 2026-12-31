import { invoke } from "@tauri-apps/api/core";

export type Tab = { id: string; workspace: string; title: string };
export type Session = {
  tabs: Tab[];
  recent: string[];
  pinned: string[];
  keys: Record<string, string>;
};
export function restore() {
  return invoke<Session>("productivity", { update: null });
}
// Serialize preference writes. Rapid tab changes replace the pending snapshot.
let pending: string | undefined,
  saving = false;
export async function persist(session: Session) {
  pending = JSON.stringify({
    ...session,
    tabs: session.tabs.map(({ id, workspace }) => ({ id, workspace })),
  });
  if (saving) return;
  saving = true;
  try {
    while (pending) {
      const update = pending;
      pending = undefined;
      await invoke("productivity", { update });
    }
  } finally {
    saving = false;
  }
}
