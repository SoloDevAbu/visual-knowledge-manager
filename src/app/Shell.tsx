import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  LayoutGrid,
  Moon,
  Settings2,
  Sun,
} from "lucide-react";
import { Settings } from "../features/settings/Settings";
import mark from "../mark.svg?no-inline";
import { useTheme } from "../state/theme";

function Status() {
  const status = useTheme((s) => s.status);
  const error = useTheme((s) => s.error);
  const saving = useTheme((s) => s.saving);
  const start = useTheme((s) => s.start);
  useEffect(start, [start]);
  return !error ? (
    <p role="status" className="status">
      {status.startsWith("Local") && <CheckCircle2 size={15} />}
      {saving ? "Saving…" : status}
    </p>
  ) : (
    <div role="alert">
      <CircleAlert size={18} /> {error}{" "}
      <button onClick={() => location.reload()}>
        {status === "Unavailable" ? "Retry" : "Reload"}
      </button>
    </div>
  );
}

export function Shell() {
  const [settings, showSettings] = useState(false);
  const dark = useTheme((s) => s.dark);
  const toggle = useTheme((s) => s.toggle);
  const starting = useTheme((s) => s.status === "Starting…");
  return (
    <div className="shell flex h-dvh" data-theme={dark ? "dark" : "light"}>
      <aside className="flex flex-col">
        <div className="brand flex items-center gap-3">
          <img width="38" src={mark} alt="" />
          Visual Knowledge
          <br />
          Manager
        </div>
        <nav aria-label="Application">
          <button
            aria-current={!settings ? "page" : undefined}
            onClick={() => showSettings(false)}
          >
            <LayoutGrid /> Workspace
          </button>
          <button
            aria-current={settings ? "page" : undefined}
            onClick={() => showSettings(true)}
          >
            <Settings2 /> Settings
          </button>
        </nav>
        <footer className="mt-auto">
          <Status />
        </footer>
      </aside>
      <main className="flex flex-col flex-1">
        <header className="flex items-center justify-between">
          <h1>{settings ? "Settings" : "Workspace"}</h1>
          <button
            aria-label={dark ? "Use light theme" : "Use dark theme"}
            disabled={starting}
            onClick={toggle}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </header>
        {settings ? (
          <Settings />
        ) : (
          <section className="workspace grid place-content-center text-center">
            <svg
              aria-hidden="true"
              viewBox="0 0 200 144"
              className="mx-auto w-52 mb-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            >
              <circle
                cx="100"
                cy="72"
                r="70"
                strokeDasharray="3 6"
                opacity=".35"
              />
              <path
                d="M38 84l62 33 62-33v7l-62 34-62-34z"
                fill="currentColor"
              />
              <path d="M38 84l62-33 62 33-62 33z" fill="var(--tint)" />
              <path d="M38 66l62-33 62 33-62 33z" fill="var(--paper)" />
              <path d="M38 49l62-33 62 33-62 33z" fill="var(--tint)" />
              <path
                d="M100 36v26M87 49h26M22 42h10m-5-5v10m139 54h12m-6-6v12"
                strokeLinecap="round"
              />
            </svg>
            <h2>Your workspace</h2>
            <p>This space is empty.</p>
          </section>
        )}
      </main>
    </div>
  );
}
