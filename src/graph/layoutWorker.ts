// Finite deterministic connected-component packing. No simulation on idle.
type Input = { size: number; pairs: number[][]; cluster: boolean };
self.onmessage = ({ data: { size, pairs, cluster } }: MessageEvent<Input>) => {
  const start = performance.now();
  const groups = Array.from({ length: size }, () => new Set<number>());
  for (const pair of pairs) {
    const a = pair[0]!,
      b = pair[1]!;
    groups[a]!.add(b);
    groups[b]!.add(a);
  }
  const seen = new Set<number>(),
    points = Array<{ x: number; y: number }>(size);
  const order = groups
    .map((_, i) => i)
    .sort((a, b) => groups[b]!.size - groups[a]!.size);
  let left = 0,
    top = 0,
    row = 0;
  for (const i of order) {
    if (seen.has(i)) continue;
    const queue = cluster ? [i] : order;
    seen.add(i);
    if (cluster)
      for (const id of queue)
        for (const n of groups[id]!)
          if (!seen.has(n)) {
            seen.add(n);
            queue.push(n);
          }
    const side = Math.ceil(Math.sqrt(queue.length));
    const width = Math.ceil((Math.sqrt(queue.length) - 1) / 2) * 376 + 142;
    if (left && left + width > Math.sqrt(size) * 215) {
      left = 0;
      top += row;
      row = 0;
    }
    queue.forEach((id, index) => {
      const ring = Math.ceil((Math.sqrt(index + 1) - 1) / 2),
        n = Math.min(ring * 8, queue.length - (2 * ring - 1) ** 2);
      const angle = n ? (2 * Math.PI * (index - (2 * ring - 1) ** 2)) / n : 0;
      points[id] = cluster
        ? {
            x: left + width / 2 + ring * 188 * Math.cos(angle),
            y: top + width / 2 + ring * 140 * Math.sin(angle),
          }
        : { x: (index % side) * 170, y: Math.floor(index / side) * 108 };
    });
    if (!cluster) break;
    left += width + 88;
    row = Math.max(row, width + 58);
  }
  self.postMessage({ points, ms: performance.now() - start });
  self.close();
};
