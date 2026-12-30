// Navigation remains on the active board until the editor acknowledges.
let finish: (() => Promise<boolean>) | undefined;
export function guardNote(done?: () => Promise<boolean>) {
  finish = done;
}
export function finishEditing() {
  return finish?.() ?? Promise.resolve(true);
}
export function defer(action: () => void) {
  if (!finish) return false;
  void finish().then((ok) => {
    if (ok) action();
  });
  return true;
}

import type { Destination } from "../data/contracts";
import { useTheme } from "../state/theme";
let next: Destination | undefined;
let show: ((d: Destination) => void) | undefined;
export function reveal(d: Destination) {
  const { prefs, patch } = useTheme.getState();
  if (prefs.board === d.board && show) show(d);
  else {
    next = d;
    if (prefs.board !== d.board) patch({ board: d.board });
  }
}
export function connect(
  board: string,
  open: (d: Destination) => void,
  signal: AbortSignal,
) {
  show = open;
  if (next?.board === board) open(next);
  next = undefined;
  signal.addEventListener(
    "abort",
    () => {
      if (show === open) show = undefined;
    },
    { once: true },
  );
}
