import "./guide.css";
import { useLayoutEffect, useRef, useState } from "react";
import { Layers, MousePointer2, Command } from "lucide-react";

const steps = [
  [
    Layers,
    "Start with a board",
    "Name your workspace, then choose New board. Keep related boards in a project, or add them to multiple collections.",
  ],
  [
    MousePointer2,
    "Find your way around",
    "Double-click empty space to add a card. Hold Space and drag to pan. Press F to fit everything on screen.",
  ],
  [
    Command,
    "Find a tool",
    "Open Commands in the header to find tools by name. Choose Keyboard shortcuts in Settings to review or change key bindings.",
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
