import "./settings.css";
import { useLayoutEffect, useRef, useState } from "react";
import { Layers, PanelsTopLeft, Command } from "lucide-react";

const steps = [
  [
    Layers,
    "Start with a board",
    "Choose New board in your workspace. Organize boards with projects and collections.",
  ],
  [
    PanelsTopLeft,
    "Find your way around",
    "Double-click to add a card. Hold Space and drag to pan. Press F to fit.",
  ],
  [
    Command,
    "Find a tool",
    "Find tools in Commands. Change keyboard shortcuts in Settings.",
  ],
] as const;
export default function Guide({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, set] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [Icon, title, text] = steps[page]!;
  return (
    <dialog className="tour" ref={ref} aria-label="Quick tour" onCancel={close}>
      <div aria-live="polite">
        <small>
          <Icon />
          Quick tour · {page + 1} of {steps.length}
        </small>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      <div className="actions">
        <button onClick={close}>Skip tour</button>
        {page > 0 && <button onClick={() => set(page - 1)}>Back</button>}
        <button
          className="primary"
          onClick={() => (page === steps.length - 1 ? close() : set(page + 1))}
        >
          {page === steps.length - 1 ? "Done" : "Next"}
        </button>
      </div>
    </dialog>
  );
}
