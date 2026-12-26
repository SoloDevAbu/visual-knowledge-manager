// Isolate command and clipboard retention from rendering and storage.
// Measurements include revision maps and V8 object overhead.
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createServer } from "vite";
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
});
const { historyFor, invalidateHistory } = await server.ssrLoadModule(
  "/src/canvas/history.ts",
);
const { copy, remember, copies, layer, collect } = await server.ssrLoadModule(
  "/src/canvas/commands.ts",
);
const { arrange, resize, snap, bounds } = await server.ssrLoadModule(
  "/src/canvas/transforms.ts",
);
await server.close();
function heap() {
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}
const submit = async () => {};
const id = (n) => n.toString(16).padStart(32, "0");
const rows = Array.from({ length: 1000 }, (_, i) => ({
  id: id(i),
  item: id(i + 1000),
  width: 150,
  height: 100,
  x: (i % 40) * 165,
  y: Math.floor(i / 40) * 110,
  z: i,
  style: 2,
  color: 0,
  revision: 1,
  card: { title: "Card " + i, text: "Words ".repeat(48) + i, revision: 1 },
}));
const durations = {};
function timed(action, f) {
  const t = performance.now(),
    v = f();
  (durations[action] ??= []).push(performance.now() - t);
  return v;
}
const r = bounds(rows);
// Estimate incremental heap with independent, deserialized clipboard
// payloads. Average multiple samples to reduce GC noise.
const payload = JSON.stringify(rows.slice(0, 300));
const base = heap();
const clips = Array.from({ length: 32 }, () =>
  copy("local", JSON.parse(payload)),
);
const clipDelta = (heap() - base) / clips.length;
remember(clips[0]);
clips.length = 0;
const data = {
  stack: async ({ after }) => rows.slice(after[0] + 1, after[0] + 101),
  viewport: async ({ after }) =>
    rows
      .slice(Math.max(0, (after?.[0] ?? 1000) - 100), after?.[0] ?? 1000)
      .reverse(),
};
for (let i = 0; i < 50; i++) {
  const t = performance.now();
  const all = await collect(data, () => true, r);
  if (all.length !== 1000) throw Error("Incomplete marquee");
  const u = performance.now();
  const change = await layer(data, rows.slice(0, 800), "forward", () => true);
  if (change.after.length !== 801) throw Error("Incomplete layer operation");
  (durations.marquee ??= []).push(u - t);
  (durations.layer ??= []).push(performance.now() - u);
}
for (let i = 0; i < 50; i++) {
  timed("resize", () => resize(rows, r, "se", i, i, false));
  timed("snap", () =>
    snap(r, { x: i, y: i }, "", rows.slice(0, 256), 1, false),
  );
  timed("align", () => arrange(rows, "left"));
  timed("distribute", () => arrange(rows, "horizontal"));
  timed("clipboard", () => {
    const c = copy("local", rows.slice(0, 300));
    remember(c);
    return copies(c, 1000);
  });
}
const initial = heap(),
  samples = [];
async function exercise(i) {
  const h = historyFor(String(i));
  let before = rows,
    peak = 0;
  for (let j = 0; j < 110; j++) {
    const after = before.map((p) => ({ ...p, x: p.x + 1 }));
    const start = performance.now();
    before = (await h.apply({ before, after }, submit)).next;
    (durations.history ??= []).push(performance.now() - start);
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }
  samples.push({
    commands: h.past.length,
    peakSample: peak - initial,
    retained: heap() - initial,
  });
}
for (let i = 0; i < 6; i++) await exercise(i);
for (let i = 0; i < 6; i++) invalidateHistory(String(i));
const timings = {};
for (const [name, a] of Object.entries(durations)) {
  a.sort((a, b) => a - b);
  timings[name] = [0.5, 0.95].map(
    (p) => +a[Math.ceil(a.length * p) - 1].toFixed(3),
  );
}
process.stdout.write(
  JSON.stringify({
    clipDelta,
    samples,
    afterInvalidation: heap() - initial,
    timings,
  }) + "\n",
);
