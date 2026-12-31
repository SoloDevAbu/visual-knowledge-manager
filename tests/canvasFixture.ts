import type { Camera, Page, Shape } from "../src/canvas/geometry";

// Installed only by Playwright. Generate intersecting rows by grid address
// so the browser never needs a resident synthetic 100k-object library.
export function canvasFixture({
  count,
  pitch,
  software = false,
  rich = false,
  files = false,
  editing = false,
  grouped = false,
  zoom = 1,
  offset = 0,
}: {
  count: number;
  pitch: number;
  software?: boolean;
  rich?: boolean;
  files?: boolean;
  editing?: boolean;
  grouped?: boolean;
  zoom?: number;
  offset?: number;
}) {
  if (software) {
    const context = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: function (type: string, ...rest: unknown[]) {
        return type === "webgl2"
          ? null
          : Reflect.apply(context, this, [type, ...rest]);
      },
    });
  }
  const columns = Math.ceil(Math.sqrt(count)),
    rows = Math.ceil(count / columns);
  const left = offset - (columns * pitch) / 2,
    top = offset - (rows * pitch) / 2;
  const workspace = {
    kind: "workspace",
    workspace: "one",
    id: "one",
    title: "Studio North",
    icon: 1,
    color: 0,
    revision: 1,
  };
  const board = {
    ...workspace,
    kind: "board",
    title: "Spatial study",
    id: "two",
    created: 1,
    modified: 2,
  };
  let camera: Camera = {
    x: offset,
    y: offset,
    grid: true,
    revision: 0,
    zoom,
  };
  const sample = files
    ? {
        title: "Technical brief.pdf",
        text: "",
        revision: 1,
        file: {
          id: "a".repeat(32),
          revision: 1,
          media: "application/pdf",
          status: "available" as const,
          linked: false,
          bytes: 16384,
        },
      }
    : {
        title: "Idea",
        rich,
        text: rich
          ? "Read the tide charts before the coastal survey. "
              .repeat(8)
              .slice(0, 320)
          : grouped
            ? "A longer paragraph with words that wrap across multiple lines. ".repeat(
                6,
              )
            : "Sample",
        revision: 1,
      };
  const changed = new Map<string, Shape>();
  Object.assign(globalThis, {
    isTauri: true,
    chunks: 0,
    __TAURI_INTERNALS__: {
      async invoke(cmd: string, args: { request: string }) {
        if (cmd === "editing") return null;
        if (cmd === "productivity")
          return { tabs: [], pinned: [], recent: [], keys: {} };
        if (cmd === "initialize")
          return {
            version: "fixture",
            preferences: {
              workspace: "one",
              board: "two",
              theme: "light",
              revision: 0,
            },
          };
        const r = JSON.parse(args.request);
        switch (r.op) {
          case "edit": {
            (globalThis as unknown as { chunks: number }).chunks++;
            if (!editing || (!grouped && r.gesture.edits.length !== 1))
              throw "invalid";
            for (const p of r.gesture.edits) {
              if ((changed.get(p.id)?.revision ?? 1) !== p.revision)
                throw "conflict";
              changed.set(p.id, {
                ...p,
                revision: p.revision + 1,
                card: p.card ?? { ...sample },
              });
            }
            return null;
          }
          case "save":
            return { ...r.preferences, revision: r.preferences.revision + 1 };
          case "camera":
            return { ...camera };
          case "saveCamera":
            camera = { ...r.camera, revision: camera.revision + 1 };
            return camera.revision;
          case "extent":
            return {
              left,
              top,
              right: left + pitch * columns,
              bottom: top + pitch * rows,
            };
          case "trail":
            return r.kind === "board" ? [workspace, board] : [workspace];
          case "browse":
            return r.query.scope === "children" ? [board] : [];
          case "stack":
          case "viewport": {
            if (r.op === "stack") {
              if (!grouped || r.query.cluster !== "group")
                throw Error("Unexpected stack query");
              r.query.bounds = {
                left,
                top,
                right: left + columns * pitch,
                bottom: top + rows * pitch,
              };
              r.query.limit = 100;
            }
            const { bounds: b, exclude: e, after, limit }: Page = r.query;
            const results: Shape[] = [];
            const start = after ? after[0] - 1 : count - 1;
            const width = pitch * 0.72,
              height = pitch * 0.54;
            for (
              let row = Math.min(
                Math.floor(start / columns),
                Math.floor((b.bottom - top) / pitch),
              );
              row >= Math.max(0, Math.ceil((b.top - top - height) / pitch));
              row--
            ) {
              for (
                let col = Math.min(
                  columns - 1,
                  Math.floor((b.right - left) / pitch),
                );
                col >= Math.max(0, Math.ceil((b.left - left - width) / pitch));
                col--
              ) {
                const i = row * columns + col;
                if (i > start) continue;
                const x = left + col * pitch,
                  y = top + row * pitch;
                if (
                  e &&
                  x <= e.right &&
                  y <= e.bottom &&
                  x + width >= e.left &&
                  y + height >= e.top
                )
                  continue;
                results.push(
                  changed.get(String(i)) ?? {
                    id: String(i),
                    item: String(i),
                    x,
                    y,
                    width,
                    height,
                    z: i,
                    revision: 1,
                    ...(editing
                      ? {
                          cluster: grouped ? "group" : null,
                          style: files ? 1 : 2,
                          color: i % 6,
                          card: { ...sample },
                        }
                      : {}),
                  },
                );
                if (results.length === limit) return results;
              }
            }
            return results;
          }
          default:
            throw Error(r.op);
        }
      },
    },
  });
}
