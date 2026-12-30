import type { annotationData, Change, Row } from "../native/annotations";
import { storageMessage } from "../data/storage";

type Page = { rows: Row[]; loaded: boolean };
type Step = { edit: Change; bytes: number };
const order = (a: Row, b: Row) =>
  a.mark.stamp - b.mark.stamp || a.id.localeCompare(b.id);
const budget = 4 * 1024 * 1024;

// The preview owns one history across pages. Only visible layers retain mark
// arrays. Undo may write an unloaded page without reopening or decoding it.
export class Book {
  readonly pages = new Map<number, Page>();
  readonly past: Step[] = [];
  readonly future: Step[] = [];
  private versions = new Map<number, number>();
  private listeners = new Set<() => void>();
  private bytes = 0;
  private tick = 0;
  private data: ReturnType<typeof annotationData>;
  private pending: Promise<void> | undefined;
  error = "";
  get busy() {
    return !!this.pending;
  }
  constructor(data: ReturnType<typeof annotationData>) {
    this.data = data;
  }
  snapshot = () => this.tick;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private notify() {
    this.tick++;
    for (const fn of this.listeners) fn();
  }
  private failure(reason: unknown) {
    this.error =
      reason === "conflict"
        ? "Asset or markup changed. Reopen to check the file."
        : reason === "invalid"
          ? "Annotation limit reached. Shorten the mark or remove another."
          : storageMessage(reason);
    this.notify();
  }
  observe(page: number) {
    const state: Page = { rows: [], loaded: false };
    this.pages.set(page, state);
    const current = () => this.pages.get(page) === state;
    const load = async () => {
      if (this.pending) await this.pending;
      let after = "";
      while (current()) {
        const reply = await this.data.read(page, after);
        if (!current()) return;
        const previous = this.versions.get(page);
        if (previous !== undefined && previous !== reply.revision)
          throw "conflict";
        this.versions.set(page, reply.revision);
        state.rows.push(...reply.rows);
        if (!reply.more) break;
        after = reply.rows.at(-1)!.id;
      }
      if (current()) {
        state.loaded = true;
        state.rows.sort(order);
        this.notify();
      }
    };
    void load().catch((e) => {
      if (current()) this.failure(e);
    });
    return () => {
      if (current()) {
        this.pages.delete(page);
        this.notify();
      }
    };
  }
  commit(action: Change | "undo" | "redo") {
    if (this.pending) return this.pending;
    const undo = action === "undo";
    const replay = typeof action === "string";
    const step = replay
      ? (undo ? this.past : this.future).at(-1)
      : {
          edit: action,
          bytes: new TextEncoder().encode(JSON.stringify(action)).length + 256,
        };
    if (!step) return;
    const { edit } = step,
      { page, id } = edit;
    const mark = undo ? edit.before : edit.after;
    const live = this.pages.get(page);
    if (live && !live.loaded) return;
    this.error = "";
    this.pending = this.data
      .write(edit, mark, this.versions.get(page)!)
      .then((version) => {
        this.versions.set(page, version);
        if (live && live === this.pages.get(page)) {
          live.rows = live.rows.filter((r) => r.id !== id);
          if (mark) {
            live.rows.push({ id, mark });
            live.rows.sort(order);
          }
        }
        if (replay) (undo ? this.past : this.future).pop();
        else {
          for (const old of this.future) this.bytes -= old.bytes;
          this.future.length = 0;
          this.bytes += step.bytes;
        }
        (undo ? this.future : this.past).push(step);
        while (this.past.length > 80 || this.bytes > budget)
          this.bytes -= this.past.shift()!.bytes;
      })
      .catch((e) => this.failure(e))
      .finally(() => {
        this.pending = undefined;
        this.notify();
      });
    this.notify();
    return this.pending;
  }
}
