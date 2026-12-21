import type { Camera, Page, Shape } from "../src/canvas/geometry";

// Installed only by Playwright. Generate intersecting rows by grid address
// so the browser never needs a resident synthetic 100k-object library.
export function canvasFixture({
  count,
  pitch,
  software = false,
  offset = 0,
}: {
  count: number;
  pitch: number;
  software?: boolean;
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
    zoom: 1,
  };
  Object.assign(globalThis, {
    isTauri: true,
    __TAURI_INTERNALS__: {
      async invoke(cmd: string, args: { request: string }) {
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
          case "viewport": {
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
                results.push({
                  id: String(i),
                  item: String(i),
                  x,
                  y,
                  width,
                  height,
                  z: i,
                });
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
