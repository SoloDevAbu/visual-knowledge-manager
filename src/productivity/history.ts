import type { Camera, Shape } from "../canvas/geometry";
import type { NodeRef } from "../data/organization";
import type { Tab } from "../native/productivity";

export function visit(tabs: Tab[], next: Tab) {
  const old = tabs.find((t) => t.id === next.id);
  if (!old) return [...tabs.slice(-23), next];
  return old.title === next.title
    ? tabs
    : tabs.map((t) => (t === old ? next : t));
}
type Stop = NodeRef & { camera?: Camera };
export class Timeline {
  stops: Stop[] = [];
  index = -1;
  private pending?: Stop;
  private active?: { read: () => Camera; move: (camera: Camera) => void };
  enter(route: NodeRef) {
    if (this.stops[this.index]?.id === route.id) return;
    this.stops = this.stops.slice(0, this.index + 1).slice(-63);
    this.stops.push(route);
    this.index = this.stops.length - 1;
  }
  // A jump within the same mounted board needs a distinct camera entry.
  beforeFocus() {
    const stop = this.stops[this.index];
    if (!stop || !this.active) return;
    this.save();
    this.stops = this.stops.slice(0, this.index + 1).slice(-63);
    this.stops.push({
      kind: stop.kind,
      workspace: stop.workspace,
      id: stop.id,
    });
    this.index = this.stops.length - 1;
  }
  private save() {
    const stop = this.stops[this.index];
    if (stop && this.active) stop.camera = this.active.read();
  }
  travel(index: number) {
    const target = this.stops[index];
    if (!target) return;
    this.save();
    if (target.id === this.stops[this.index]?.id && target.camera)
      this.active?.move(target.camera);
    else this.pending = target;
    this.index = index;
    return target;
  }
  mountBoard(
    { workspace, board }: { workspace: string; board: string },
    surface: HTMLElement,
    read: () => Camera,
    move: (camera: Camera) => void,
    reload: () => void,
    fit: () => void,
    signal: AbortSignal,
  ) {
    this.attach(
      { workspace, id: board, kind: "board" },
      read,
      ({ x, y, zoom }) => move({ ...read(), x, y, zoom }),
      signal,
    );
    window.addEventListener(
      "inbox-changed",
      (e) => {
        // Minimap and connector caches track the same revision as local edits.
        surface.dataset.edits = String(Number(surface.dataset.edits ?? 0) + 1);
        reload();
        if ((e as CustomEvent).detail?.fit === board) fit();
      },
      { signal },
    );
    return (p: Shape) => {
      if (surface.dataset.frame) this.beforeFocus();
      move({ ...read(), x: p.x + p.width / 2, y: p.y + p.height / 2, zoom: 1 });
    };
  }
  attach(
    target: NodeRef,
    read: () => Camera,
    move: (camera: Camera) => void,
    signal: AbortSignal,
  ) {
    this.enter(target);
    const stop = this.stops[this.index]!;
    const active = { read, move };
    this.active = active;
    // Only explicit history traversal overrides the persisted camera. A
    // conflict retry must discard the last unacknowledged transform.
    if (this.pending === stop && stop.camera) move(stop.camera);
    this.pending = undefined;
    signal.addEventListener(
      "abort",
      () => {
        if (this.active !== active) return;
        if (this.stops[this.index]?.id === target.id) this.save();
        this.active = undefined;
      },
      { once: true },
    );
  }
}
export const timeline = new Timeline();
