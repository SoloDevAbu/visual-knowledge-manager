import { painter } from "./advanced";
import {
  contains,
  intersects,
  type Page,
  type Rect,
  type Shape,
} from "./geometry";

export const capacity = 12000;
export const order = (a: Shape, b: Shape) =>
  a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Register a shape in a few nearby cells, or once in the large-object
// bucket. Coordinates are local to the retained window, even far from zero.
export class Scene {
  private sorted?: Shape[];
  private objects = new Map<string, Shape>();
  private cells = new Map<number, Set<Shape>>();
  private large = new Set<Shape>();
  private cell = 1;
  private left = 0;
  private top = 0;
  private visit(r: Rect, fn: (key: number) => void) {
    const x0 = Math.floor((r.left - this.left) / this.cell),
      x1 = Math.floor((r.right - this.left) / this.cell);
    const y0 = Math.floor((r.top - this.top) / this.cell),
      y1 = Math.floor((r.bottom - this.top) / this.cell);
    if (
      x1 - x0 > 16 ||
      y1 - y0 > 16 ||
      !Number.isSafeInteger(x1) ||
      !Number.isSafeInteger(y1)
    )
      return false;
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) fn(x * 128 + y);
    return true;
  }
  get size() {
    return this.objects.size;
  }
  reset(r: Rect) {
    this.sorted = undefined;
    this.cells.clear();
    this.large.clear();
    this.left = r.left;
    this.top = r.top;
    this.cell = Math.max(0.001, r.right - r.left, r.bottom - r.top) / 12;
    for (const [id, p] of this.objects) {
      if (intersects(r, p)) this.index(p);
      else this.objects.delete(id);
    }
  }
  private index(p: Shape) {
    if (p.width > this.cell * 2 || p.height > this.cell * 2) {
      this.large.add(p);
      return;
    }
    this.visit(
      { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height },
      (key) => {
        let bin = this.cells.get(key);
        if (!bin) {
          bin = new Set();
          this.cells.set(key, bin);
        }
        bin.add(p);
      },
    );
  }
  remove(id: string) {
    const p = this.objects.get(id);
    if (!p) return;
    this.sorted = undefined;
    this.objects.delete(id);
    if (!this.large.delete(p))
      this.visit(
        { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height },
        (key) => {
          const bin = this.cells.get(key);
          bin?.delete(p);
          if (!bin?.size) this.cells.delete(key);
        },
      );
  }
  refreshCard(p: Shape) {
    for (const row of Array.from(this.objects.values()))
      if (row.item === p.item && row.card) this.add({ ...row, card: p.card });
  }
  hit(x: number, y: number) {
    const point = { left: x, right: x, top: y, bottom: y };
    let highest: Shape | undefined;
    function check(p: Shape) {
      if (
        !p.org?.hidden &&
        intersects(point, p) &&
        (!highest || order(p, highest) > 0) &&
        (painter(p)?.hit(p, { x, y }) ?? true)
      )
        highest = p;
    }
    this.visit(point, (key) => this.cells.get(key)?.forEach(check));
    this.large.forEach(check);
    return highest;
  }
  add(p: Shape) {
    this.remove(p.id);
    if (p.org?.hidden) return;
    if (this.size === capacity) return;
    this.sorted = undefined;
    this.objects.set(p.id, p);
    this.index(p);
  }
  nearby(r: Rect, skip: Set<string>) {
    const found = new Set<Shape>();
    function scan(bin: Iterable<Shape>) {
      for (const p of bin) {
        if (found.size >= 256) break;
        if (!skip.has(p.id) && intersects(r, p)) found.add(p);
      }
    }
    if (
      this.visit(r, (key) => {
        const bin = this.cells.get(key);
        if (bin) scan(bin);
      })
    )
      scan(this.large);
    else scan(this.objects.values());
    return Array.from(found);
  }
  visible(r: Rect) {
    // Most pans cover much of the retained window. Filter a cached stack
    // directly there and keep the cell path for small subregions.
    if (
      r.right - r.left >= this.cell * 4 ||
      r.bottom - r.top >= this.cell * 4
    ) {
      this.sorted ??= Array.from(this.objects.values()).sort(order);
      return this.sorted.filter((p) => intersects(r, p));
    }
    const found = new Set<Shape>();
    const check = (p: Shape) => {
      if (intersects(r, p)) found.add(p);
    };
    if (this.visit(r, (key) => this.cells.get(key)?.forEach(check)))
      this.large.forEach(check);
    else this.objects.forEach(check);
    return Array.from(found).sort(order);
  }
  clear() {
    this.sorted = undefined;
    this.objects.clear();
    this.cells.clear();
    this.large.clear();
  }
}

// One page in flight. Only fully fetched windows may be excluded from
// subsequent queries. Pending movement collapses to the most recent bounds.
export class WindowLoader {
  readonly scene = new Scene();
  private filled?: Rect;
  private active?: Rect;
  private next?: Rect;
  private refinement?: number;
  private running = false;
  private stopped = false;
  limited = false;
  constructor(
    private fetchPage: (q: Page) => Promise<Shape[]>,
    private redraw: () => void,
    private fail: (e: unknown) => void,
  ) {}
  update(view: Rect, overscan: Rect) {
    clearTimeout(this.refinement);
    // If overscan filled the cap, give the exact viewport priority once
    // motion settles. In a saturated viewport keep the highest z values.
    if (this.limited && this.active && contains(this.active, view)) {
      if (!contains(view, this.active)) {
        this.refinement = window.setTimeout(() => this.request(view), 130);
      }
      return;
    }
    if (
      this.active &&
      contains(this.active, view) &&
      this.active.right - this.active.left <=
        4 * (overscan.right - overscan.left)
    )
      return;
    this.request(overscan);
  }
  private request(bounds: Rect) {
    this.active = bounds;
    this.next = bounds;
    if (!this.running) void this.load();
  }
  private async load() {
    this.running = true;
    try {
      while (this.next && !this.stopped) {
        const bounds = this.next;
        this.next = undefined;
        const exclude = this.filled;
        this.filled = undefined;
        this.limited = false;
        // Retain the previous scene for culling while awaiting the first
        // page. Never use partial results as an exclusion region.
        const query: Page = { bounds, exclude, limit: 100 };
        while (this.active === bounds && !this.stopped) {
          const page = await this.fetchPage(query);
          if (this.active !== bounds || this.stopped) break;
          if (!query.after) {
            if (!exclude) this.scene.clear();
            this.scene.reset(bounds);
          }
          for (const p of page) this.scene.add(p);
          this.redraw();
          if (this.scene.size === capacity) {
            // Retained rows may be below newer rows omitted by the cap.
            // Refill in global stack order once, without an exclusion.
            if (exclude) this.next = bounds;
            else this.limited = true;
            break;
          }
          if (page.length < query.limit) {
            this.filled = bounds;
            break;
          }
          const last = page.at(-1)!;
          query.after = [last.z, last.id];
        }
      }
    } catch (e) {
      if (!this.stopped && this.active && !this.next) {
        this.active = undefined;
        this.fail(e);
      }
    } finally {
      this.running = false;
      if (this.next && !this.stopped) void this.load();
    }
  }
  patch(ids: string[], next: Shape[]) {
    clearTimeout(this.refinement);
    for (const id of ids) this.scene.remove(id);
    for (const p of next)
      if (this.active && intersects(this.active, p)) this.scene.add(p);
    // Invalidate a partial page chain. A complete window can be patched in place.
    if (this.running || this.limited || this.scene.size === capacity) {
      this.filled = undefined;
      this.active = undefined;
      this.next = undefined;
    }
    this.redraw();
  }
  reload() {
    clearTimeout(this.refinement);
    this.filled = this.active = this.next = undefined;
    this.redraw();
  }
  dispose() {
    clearTimeout(this.refinement);
    this.stopped = true;
    this.next = undefined;
    this.scene.clear();
  }
}
