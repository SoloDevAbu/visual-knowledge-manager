import type { Mark } from "../src/native/annotations";
// Renderer transport fixture only. Native integrity tests use real SQLite.
export function annotationFixture(initial = 0) {
  const ipc = Reflect.get(window, "__TAURI_INTERNALS__") as {
    invoke(cmd: string, args: Record<string, string>): Promise<unknown>;
  };
  const old = ipc.invoke;
  const pages = new Map<
    string,
    { revision: number; marks: Map<string, Mark> }
  >();
  ipc.invoke = async (cmd, args) => {
    if (cmd !== "annotations") return old(cmd, args);
    const { asset, hash, page, action } = JSON.parse(args.request!);
    const key = [args.workspace, asset, hash, page].join("-");
    if (!pages.has(key)) {
      const marks = new Map<string, Mark>();
      for (let i = 0; i < initial; i++) {
        const x = ((i * 71) % 570) + 36,
          y = ((i * 113) % 840) + 30;
        marks.set(i.toString(16).padStart(32, "0"), {
          stamp: i,
          rect: { x, y, width: 52, height: 20 },
          text: "",
          vector: {
            kind: "pen",
            width: 2,
            color: "#964c64",
            fill: "none",
            opacity: 60,
            angle: 0,
            dash: 0,
            points: [100, 300, 2048, 1770, 3880, 1600, 3890, 2500, 1900],
          },
        });
      }
      pages.set(key, { revision: 0, marks });
    }
    const state = pages.get(key)!;
    if (action.op === "read") {
      const entries = [...state.marks]
        .filter(([id]) => id > action.after)
        .sort(([a], [b]) => a.localeCompare(b));
      return {
        revision: state.revision,
        rows: entries.slice(0, 100).map(([id, mark]) => ({ id, mark })),
        more: entries.length > 100,
      };
    }
    if (action.expected !== state.revision) throw "conflict";
    if (action.mark) state.marks.set(action.id, action.mark);
    else state.marks.delete(action.id);
    return ++state.revision;
  };
}
