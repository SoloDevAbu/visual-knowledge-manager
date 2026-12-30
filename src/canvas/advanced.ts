import type { BoardPort } from "../assets/bridge";
import type { Point, Rect, Shape } from "./geometry";
import type { View } from "./overlay";
export type Advanced = BoardPort & {
  state(): View;
  selection(): Shape[];
  select(rows: Shape[]): void;
  hit(point: Point): Shape | undefined; // local CSS screen coordinates
  run(action: string): void;
  organize(): void;
  panTo(point: Point): void;
  fit(rect: Rect): void;
  map(): Promise<Pick<Shape, "x" | "y" | "width" | "height">[]>;
  frames(): Promise<Shape[]>;
  edges(itemIds: string[]): Promise<{ source: string; target: string }[]>;
  onPaint?: () => void;
  onTools?: () => void;
};
import { overview } from "../native/advanced";
import { graph } from "../native/graph";
import { fit } from "./geometry";
type Panels = typeof import("./addons");
let panels: Panels | undefined;
export function painter(p: Shape) {
  return p.vector ? panels?.ink : p.org?.kind ? panels?.container : undefined;
}
export function attachAdvanced(
  input: Omit<
    Advanced,
    "organize" | "frames" | "edges" | "map" | "fit" | "panTo"
  >,
  move: (c: View["c"]) => void,
  fail: (e: unknown) => void,
) {
  const { target } = input.data;
  const port: Advanced = {
    ...input,
    organize() {},
    map: () => overview(target, false),
    frames: () => overview(target, true),
    async edges(items) {
      if (items.length > 500)
        throw Error("Select at most 500 items for linked layouts.");
      const result: { source: string; target: string }[] = [];
      const selected = new Set(items);
      for (
        let offset = 0;
        offset < 2000 && !input.signal.aborted;
        offset += 100
      ) {
        const page = await graph(target.workspace)("neighbors", {
          items,
          incoming: false,
          offset,
        });
        if (page.count > 2000) throw Error("Choose fewer linked elements.");
        for (const edge of page.edges)
          if (selected.has(edge.target))
            result.push({ source: edge.source, target: edge.target });
        if (offset + 100 >= page.count) break;
      }
      return result;
    },
    fit(r) {
      const { c, size } = input.state();
      move(fit(c, size, r));
    },
    panTo({ x, y }) {
      move({ ...input.state().c, x, y });
    },
  };
  void import("./addons")
    .then((m) => {
      if (port.signal.aborted) return;
      panels = m;
      m.mount(port);
      port.schedule();
    })
    .catch(fail);
  return port;
}
