import { lazy, Suspense, useState } from "react";
import { library } from "../../bookmarks/bridge";
import { useTheme } from "../../state/theme";
const Recovery = lazy(() =>
  import("../../recovery/Recovery").then((m) => ({ default: m.Recovery })),
);
export function Settings() {
  const [open, set] = useState(false);
  const local = useTheme((s) => s.status.startsWith("Local"));
  const dark = useTheme((s) => s.prefs.theme === "dark");
  const toggle = useTheme((s) => s.toggle);
  const starting = useTheme((s) => s.status === "Starting…");
  return (
    <section className="settings">
      <h2>Appearance</h2>
      <label className="flex justify-between items-center">
        Dark theme
        <input
          type="checkbox"
          checked={dark}
          disabled={starting}
          onChange={toggle}
        />
      </label>
      <h2>Keyboard</h2>
      <button onClick={() => window.dispatchEvent(new Event("vkm-shortcuts"))}>
        Keyboard shortcuts
      </button>
      <h2>Data recovery</h2>
      <button disabled={!local} onClick={() => set(true)}>
        Backups, history and trash
      </button>
      {open && (
        <Suspense fallback="Loading…">
          <Recovery close={() => set(false)} />
        </Suspense>
      )}
      <h2>Privacy</h2>
      <button onClick={() => library({ privacy: true })}>
        Bookmark metadata settings
      </button>
    </section>
  );
}
