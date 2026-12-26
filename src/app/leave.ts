// Navigation remains on the active board until the editor acknowledges.
let finish: (() => Promise<boolean>) | undefined;
export function guardNote(done?: () => Promise<boolean>) {
  finish = done;
}
export function defer(action: () => void) {
  if (!finish) return false;
  void finish().then((ok) => {
    if (ok) action();
  });
  return true;
}
