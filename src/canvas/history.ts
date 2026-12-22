import type { Edit, Shape } from "./geometry";
import { capacity } from "./scene";

export type Command = {
  before: Shape[];
  after: Shape[];
  content?: boolean;
  nudge?: boolean;
  selection?: string[];
};
type Entry = Command & { bytes: number; time: number };
type Submit = (edits: Edit[], next: Shape[]) => Promise<void>;
const byteSize = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;
const limit = 16 * 1024 * 1024;
export class History {
  past: Entry[] = [];
  future: Entry[] = [];
  private revisions = new Map<string, number>();
  private items = new Map<string, number>();
  private bytes = 0;
  busy = false;
  async apply(action: Command | "undo" | "redo", submit: Submit) {
    if (this.busy) throw "busy";
    const reverse = action === "undo",
      replay = typeof action === "string";
    const command = reverse
      ? this.past.at(-1)
      : action === "redo"
        ? this.future.at(-1)
        : action;
    if (!command) return;
    const { before, after, content } = command;
    const from = reverse ? after : before,
      to = reverse ? before : after;
    const rows = to.length ? to : from;
    if (!rows.length) return;
    if (rows.length > capacity)
      throw new Error("Select at most 12,000 placements.");
    const bytes = replay ? (command as Entry).bytes : byteSize(command);
    if (bytes > limit)
      throw new Error(
        "Edit exceeds the 16 MiB history limit. Select fewer cards.",
      );
    const existing = new Map(from.map((p) => [p.id, p]));
    const next: Shape[] = [];
    const edits: Edit[] = rows.map((p) => {
      const prev = existing.get(p.id);
      const last = this.revisions.get(p.id);
      const revision = prev ? ((replay ? last : prev.revision) ?? 0) : 0;
      if (prev && (!revision || (last !== undefined && last !== revision)))
        throw "conflict";
      const restore = !prev && replay ? last : undefined;
      const write =
        !!p.card && !!to.length && ((!prev && !replay) || !!content);
      const itemRevision = this.items.get(p.item) ?? p.card?.revision ?? 0;
      if (p.card && !replay && p.card.revision !== itemRevision)
        throw "conflict";
      if (to.length)
        next.push({
          ...p,
          revision: (restore ?? revision) + 1,
          card: p.card && { ...p.card, revision: itemRevision + Number(write) },
        });
      return {
        ...p,
        revision,
        restore,
        item_revision: !write && p.card ? itemRevision : undefined,
        style: p.style ?? 0,
        color: p.color ?? 0,
        cluster: p.cluster ?? null,
        remove: !to.length,
        card:
          write && p.card ? { ...p.card, revision: itemRevision } : undefined,
      };
    });
    this.busy = true;
    try {
      await submit(edits, next);
    } finally {
      this.busy = false;
    }
    for (const p of next) {
      this.revisions.set(p.id, p.revision!);
      if (p.card) this.items.set(p.item, p.card.revision);
    }
    if (!to.length)
      for (const e of edits) this.revisions.set(e.id, e.revision!);
    if (reverse) this.future.push(this.past.pop()!);
    else if (replay) this.past.push(this.future.pop()!);
    else {
      for (const c of this.future) this.bytes -= c.bytes;
      this.future = [];
      const time = performance.now(),
        previous = this.past.at(-1);
      const merge =
        command.nudge &&
        previous?.nudge &&
        time - previous.time < 450 &&
        before.length === previous.after.length &&
        before.every((p, i) => p.id === previous.after[i]?.id);
      if (merge) {
        this.bytes -= this.past.pop()!.bytes;
      }
      const entry = {
        ...command,
        before: merge ? previous.before : before,
        time,
        bytes,
      };
      this.past.push(entry);
      this.bytes += bytes;
      while (this.past.length > 100 || this.bytes > limit)
        this.bytes -= this.past.shift()!.bytes;
      if (this.revisions.size > 24000 || this.items.size > 24000) {
        const keep = new Set(
          this.past.flatMap((c) => (c.after.length ? c.after : c.before)),
        );
        const ids = new Set(Array.from(keep, (p) => p.id)),
          items = new Set(Array.from(keep, (p) => p.item));
        for (const id of this.revisions.keys())
          if (!ids.has(id)) this.revisions.delete(id);
        for (const id of this.items.keys())
          if (!items.has(id)) this.items.delete(id);
      }
    }
    return { ids: rows.map((p) => p.id), next, selection: command.selection };
  }
}
const histories = new Map<string, History>();
export function invalidateHistory(board: string) {
  histories.delete(board);
}
export function historyFor(board: string) {
  const h = histories.get(board) ?? new History();
  histories.delete(board);
  if (histories.size >= 4) histories.delete(histories.keys().next().value!);
  histories.set(board, h);
  return h;
}
