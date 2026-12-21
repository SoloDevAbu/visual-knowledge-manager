import {
  contains,
  intersects,
  type Page,
  type Rect,
  type Shape,
} from "./geometry";

export const capacity = 12000;
const order = (a: Shape, b: Shape) =>
  a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Register a shape in a few nearby cells, or once in the large-object
// bucket. Coordinates are local to the retained window, even far from zero.
export class Scene {
  private objects = new Map<string, Shape>();
  private cells = new Map<number, Shape[]>();
  private large: Shape[] = [];
  private cell = 1;
  private left = 0;
  private top = 0;
  private visit(r: Rect, fn: (key: number) => void) {
    const x0 = Math.floor((r.left - this.left) / this.cell),
      x1 = Math.floor((r.right - this.left) / this.cell);
    const y0 = Math.floor((r.top - this.top) / this.cell),
      y1 = Math.floor((r.bottom - this.top) / this.cell);
    if (x1 - x0 > 16 || y1 - y0 > 16) return false;
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) fn(x * 128 + y);
    return true;
  }
  get size() {
    return this.objects.size;
  }
  reset(r: Rect) {
    this.cells.clear();
    this.large = [];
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
      this.large.push(p);
      return;
    }
    this.visit(
      { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height },
      (key) => {
        let bin = this.cells.get(key);
        if (!bin) {
          bin = [];
          this.cells.set(key, bin);
        }
        bin.push(p);
      },
    );
  }
  add(p: Shape) {
    if (this.objects.has(p.id) || this.size === capacity) return;
    this.objects.set(p.id, p);
    this.index(p);
  }
  visible(r: Rect) {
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
    this.objects.clear();
    this.cells.clear();
    this.large = [];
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
            this.limited = true;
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
      if (!this.stopped && !this.next) {
        this.active = undefined;
        this.fail(e);
      }
    } finally {
      this.running = false;
      if (this.next && !this.stopped) void this.load();
    }
  }
  dispose() {
    clearTimeout(this.refinement);
    this.stopped = true;
    this.next = undefined;
    this.scene.clear();
  }
}
