import type { Asset } from "../src/native/files";
import type { Edit } from "../src/canvas/geometry";
// Browser-only native transport simulator. Real path validation and file I/O
// run in Rust tests, never through this fixture.
export function filesFixture(count = 2) {
  const state = {
    events: [] as string[],
    edits: [] as Edit[][],
    cancelled: false,
  };
  const w = "1".repeat(32),
    b = "2".repeat(32);
  const workspace = {
    workspace: w,
    id: w,
    kind: "workspace",
    title: "Studio North",
    icon: 1,
    color: 0,
    revision: 1,
  };
  const board = { ...workspace, id: b, kind: "board", title: "Field journal" };
  const names = [
    "Survey notes.pdf",
    "North inlet.jpg",
    "Tide recording.wav",
    "Contact sheets.zip",
    "Walking route.mp4",
    "Stations.csv",
    "Expedition budget.xlsx",
    "Field journal.txt",
  ];
  const media = [
    "application/pdf",
    "image/jpeg",
    "audio/wav",
    "application/zip",
    "video/mp4",
    "text/plain",
    "application/zip",
    "text/plain",
  ];
  const items: Asset[] = names.map((name, i) => ({
    id: String(i + 3)
      .repeat(32)
      .slice(0, 32),
    name,
    hash: "c".repeat(64),
    created: 1700000000000 + i,
    placed: i < 3,
    linked: i === 2 || i === 4,
    bytes: [2244200, 724801, 17000652, 4057000, 72190437, 16384, 41254, 1541][
      i
    ]!,
    media: media[i]!,
    status: i === 4 ? "missing" : "available",
    revision: 1,
  }));
  let counter = 0;
  Object.assign(window, {
    isTauri: true,
    fileTest: state,
    __TAURI_INTERNALS__: {
      async invoke(cmd: string, args: { request: string }) {
        if (cmd === "initialize")
          return {
            version: "fixture",
            preferences: {
              workspace: w,
              board: b,
              theme: "light",
              revision: 0,
            },
          };
        if (cmd === "editing") return null;
        if (cmd === "thumbnail") {
          const pixels = new Uint8Array(112 * 80 * 4);
          for (let i = 0; i < pixels.length; i += 4) {
            const x = (i / 4) % 112,
              y = Math.floor(i / 448);
            const rgb =
              y < 26
                ? [194, 219, 218]
                : y < 38 + Math.sin(x / 15) * 7
                  ? [60, 99, 98]
                  : y < 67 + Math.cos(x / 25) * 6
                    ? [86, 153, 158]
                    : [237, 219, 178];
            pixels.set([...rgb, 255], i);
          }
          return pixels.buffer;
        }
        const r = JSON.parse(args.request);
        state.events.push(r.op);
        switch (r.op) {
          case "trail":
            return r.kind === "board" ? [workspace, board] : [workspace];
          case "browse":
            return [];
          case "camera":
            return { x: 0, y: 0, zoom: 1, grid: true, revision: 0 };
          case "stack":
          case "viewport":
            return [];
          case "saveCamera":
            return 1;
          case "save":
            return { ...r.preferences, revision: r.preferences.revision + 1 };
          case "edit":
            state.edits.push(r.gesture.edits);
            return null;
          case "list":
            return {
              rows: items.filter(
                (a) =>
                  a.name
                    .toLowerCase()
                    .startsWith(r.filter.prefix.toLowerCase()) &&
                  (!r.filter.kind || a.media.includes(r.filter.kind)),
              ),
              usage: 7356244,
            };
          case "pick":
            counter = 0;
            return { ticket: "batch", count };
          case "import": {
            const i = counter++;
            if (count === 100)
              await new Promise((resolve) => setTimeout(resolve, 150));
            if (state.cancelled) throw "cancelled";
            return { ...items[i % items.length], linked: r.linked };
          }
          case "cancel":
            state.cancelled = true;
            return null;
          case "check":
          case "reveal":
            return items.find((a) => a.id === r.id);
          case "relink":
          case "convert": {
            const item = items.find((a) => a.id === r.id)!;
            item.status = "available";
            if (r.op === "convert") item.linked = false;
            item.revision++;
            return item;
          }
          default:
            throw Error(r.op);
        }
      },
    },
  });
}
