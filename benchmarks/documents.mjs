// Pure conversion cost, separate from native file IO and per-record SQL commits.
import { createServer } from "vite";
import process from "node:process";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
});
const { noteImport, noteFile, filenames } = await server.ssrLoadModule(
  "/src/documents/conversion.ts",
);
await server.close();
const id = (n) => n.toString(16).padStart(32, "0");
const source = `# Field notes · North inlet

A **spring tide** leaves a ripple pattern in the sand. Compare [station records](Stations.md).

- [x] Record the morning tide
- [ ] Check afternoon visibility

| Station | Water level |
| --- | --- |
| Inlet | 1.7 m |
| Headland | 1.3 m |

\`\`\`python
height = 1.7 - 1.3
\`\`\`

> 海 · Sea
`;
const samples = { importMs: [], exportMs: [] };
const total = 1000;
const catalog = new Map([["Stations.md", { id: id(0), title: "Stations" }]]);
const inventory = Array.from({ length: total }, (_, n) => ({
  id: id(n),
  title: n === 0 ? "Stations" : "Field notes",
}));
const names = filenames(inventory, "md");
assert.equal(new Set(names.values()).size, total);
const ram = process.memoryUsage.rss();
let bytes = 0;
const start = performance.now();
for (let i = 0; i < total; i++) {
  const title = inventory[i].title;
  const t = performance.now();
  const card = noteImport(
    i === 0
      ? "# Tidal stations\n\nThe inlet and headland are 800 m apart."
      : source,
    names.get(id(i)),
    title,
    catalog,
  );
  const split = performance.now();
  const output = noteFile({ ...card, revision: 1, title }, "md", names);
  samples.importMs.push(split - t);
  samples.exportMs.push(performance.now() - split);
  if (i) assert.match(output, /\[station records\]\(Stations.md\)/);
  bytes += Buffer.byteLength(output);
  if (i < 2 && process.argv.includes("--examples")) {
    await mkdir("docs/examples", { recursive: true });
    await writeFile("docs/examples/" + names.get(id(i)), output + "\n");
  }
}
const stats = (values) => {
  values.sort((a, b) => a - b);
  return [values[499], values[949]].map((v) => Number(v.toFixed(4)));
};
process.stdout.write(
  JSON.stringify({
    records: total,
    collisionSuffixes: total - 2,
    totalMs: +(performance.now() - start).toFixed(1),
    outputBytes: bytes,
    importMedianP95ms: stats(samples.importMs),
    exportMedianP95ms: stats(samples.exportMs),
    rssStartBytes: ram,
    rssEndBytes: process.memoryUsage.rss(),
    processPeakRssKiB: process.resourceUsage().maxRSS,
  }) + "\n",
);
