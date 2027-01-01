import { useState, useLayoutEffect, useRef } from "react";
import { useLibrary } from "../features/library/model";
import { Backups } from "./Backups";
import { History } from "./History";
import { Trash } from "./Trash";
import "./recovery.css";
const sections = ["Backups", "Version history", "Trash"];
export default function Recovery({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [panel, set] = useState(0);
  const { w } = useLibrary();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="recovery"
      aria-labelledby="recovery-title"
      ref={ref}
      onCancel={close}
    >
      <header>
        <div className="rc-row">
          <h2 id="recovery-title">Data recovery</h2>
          <button onClick={close}>Close</button>
        </div>
        <nav aria-label="Recovery sections" className="rc-actions">
          {sections.map((s, i) => (
            <button
              data-nav=""
              key={s}
              aria-pressed={i === panel}
              onClick={() => set(i)}
            >
              {s}
            </button>
          ))}
        </nav>
      </header>
      <article key={panel + w}>
        {panel === 0 ? (
          <Backups close={close} />
        ) : panel === 1 ? (
          <History close={close} />
        ) : (
          <Trash />
        )}
      </article>
    </dialog>
  );
}
