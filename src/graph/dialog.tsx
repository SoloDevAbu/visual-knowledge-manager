import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import "./dialog.css";
export function modal(
  title: string,
  build: (close: () => void) => ReactNode,
  signal?: AbortSignal,
) {
  const shell = document.querySelector(".shell");
  if (!shell || signal?.aborted || shell.querySelector(".network-dialog"))
    return;
  const el = document.createElement("dialog");
  el.className = "network-dialog";
  el.ariaLabel = title;
  shell.append(el);
  const root = createRoot(el);
  function close() {
    if (!el.isConnected) return;
    signal?.removeEventListener("abort", close);
    el.close();
    el.remove();
    root.unmount();
  }
  el.onkeydown = (e) => e.stopPropagation();
  el.oncancel = close;
  signal?.addEventListener("abort", close, { once: true });
  root.render(build(close));
  el.showModal();
}
