// Geometry and layout CPU only. Browser worker startup and IPC are excluded.
import { createServer } from "vite";
import { performance } from "node:perf_hooks";
import process from "node:process";
import assert from "node:assert/strict";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
});
const { wrap, fold, dissolve } = await server.ssrLoadModule(
  "/src/organization/container.ts",
);
const { projection } = await server.ssrLoadModule(
  "/src/organization/minimap.ts",
);
const { layout } = await server.ssrLoadModule("/src/organization/layout.ts");
const { bounds } = await server.ssrLoadModule("/src/canvas/geometry.ts");
const { resize } = await server.ssrLoadModule("/src/canvas/transforms.ts");
const { commandBytes } = await server.ssrLoadModule("/src/canvas/history.ts");
await server.close();
const id = (n) => n.toString(16).padStart(32, "0");
const rows = Array.from({ length: 10000 }, (_, n) => ({
  id: id(n),
  item: id(n + 10000),
  x: (n % 100) * 170,
  y: Math.floor(n / 100) * 120,
  width: 100 + (n % 4) * 10,
  height: 72 + (n % 7) * 4,
  z: n,
  revision: 1,
}));
const durations = {};
function timed(label, action) {
  const start = performance.now();
  const result = action();
  (durations[label] ??= []).push(performance.now() - start);
  return result;
}
let grouped = rows.slice(0, 1000);
for (let depth = 0; depth < 10; depth++)
  grouped = wrap(
    grouped,
    depth % 2 ? "frame" : "group",
    "Chapter " + depth,
    rows[0],
    10000 + depth,
    depth,
  );
const outer = grouped.at(-1);
const r = bounds(grouped);
const mini = projection(bounds(rows));
const tree = rows.slice(0, 500);
const edges = tree
  .slice(1)
  .map((p, i) => ({ source: tree[i >> 1].item, target: p.item }));
let bytes;
for (let i = 0; i < 40; i++) {
  const collapsed = timed("collapse1kDepth10", () => fold(grouped, outer));
  assert.equal(collapsed.filter((p) => !p.org.hidden).length, 1);
  assert.equal(
    timed("release1kDepth10", () => dissolve(collapsed, outer)).length,
    1009,
  );
  const resized = timed("resize1kDepth10", () =>
    resize(grouped, r, "se", 120 + i, 75, false),
  );
  assert.equal(resized.length, 1010);
  bytes = timed("historyAccounting", () =>
    commandBytes({ before: grouped, after: collapsed }),
  );
  assert.equal(
    timed("grid10k", () =>
      layout({ rows, edges: [], mode: "grid", spacing: 32 }),
    ).length,
    10000,
  );
  assert.equal(
    timed("mind500", () =>
      layout({ rows: tree, edges, mode: "mind", spacing: 32 }),
    ).length,
    500,
  );
  const checksum = timed("minimap5k", () => {
    let total = 0;
    for (let j = 0; j < 5000; j++) total += mini.project(rows[j]).x;
    return total;
  });
  assert.ok(checksum > 0);
}
const medianP95ms = Object.fromEntries(
  Object.entries(durations).map(([key, a]) => {
    a.sort((v, w) => v - w);
    return [key, [a[20], a[38]].map((v) => +v.toFixed(3))];
  }),
);
process.stdout.write(
  JSON.stringify({ medianP95ms, collapseHistoryBytes: bytes }) + "\n",
);
