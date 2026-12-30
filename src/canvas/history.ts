import { changes, sources } from "./mixed";
import type { Edit, Shape } from "./geometry";
import { capacity } from "./scene";

export type Command = {
  effect?: {
    key: string;
    revision: number;
    run: (undo: boolean, revision: number) => Promise<number>;
  };
  before: Shape[];
  after: Shape[];
  content?: boolean;
  session?: symbol;
  nudge?: boolean;
  selection?: string[];
};
type Entry = Command & { bytes: number; time: number };
type Submit = (edits: Edit[], next: Shape[]) => Promise<void>;
// Shape fields are numbers, null, validated ASCII ids or an immutable
// card. Count JSON delimiters in place and encode only new card payloads.
const weights = new WeakMap<object, number>();
const encoder = new TextEncoder();
export function commandBytes(command: Command) {
  const { before, after, selection } = command;
  let bytes = JSON.stringify({
    ...command,
    before: [],
    after: [],
    selection: selection && [],
  }).length;
  if (selection?.length) {
    for (const id of selection) bytes += id.length + 3;
    bytes--;
  }
  for (const side of [before, after]) {
    if (side.length) bytes--;
    for (const row of side) {
      bytes += 2; // braces and row separator, less the first field separator
      for (const key in row) {
        const value = row[key as keyof Shape];
        if (value === undefined) continue;
        bytes += key.length + 4;
        if (value && typeof value === "object") {
          let n = weights.get(value);
          if (n === undefined) {
            n = encoder.encode(JSON.stringify(value)).length;
            weights.set(value, n);
          }
          bytes += n;
        } else
          bytes +=
            typeof value === "string" ? value.length + 2 : String(value).length;
      }
    }
  }
  return bytes;
}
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
    const { rows, targets } = changes(from, to, replay);
    if (!rows.length && !command.effect) return;
    if (rows.length > capacity)
      throw new Error("Select at most 12,000 placements.");
    const existing = new Map<string, Shape>();
    for (const p of from) existing.set(p.id, p);
    const next: Shape[] = [];
    const edits: Edit[] = rows.map((p) => {
      const prev = existing.get(p.id);
      const remove = !targets.has(p.id);
      const last = this.revisions.get(p.id);
      const revision = prev ? ((replay ? last : prev.revision) ?? 0) : 0;
      if (prev && (!revision || (last !== undefined && last !== revision)))
        throw "conflict";
      const restore = !prev && replay ? last : undefined;
      const write =
        !!p.card &&
        !p.card.bookmark &&
        !remove &&
        ((!prev && !replay) || !!content);
      const itemRevision = this.items.get(p.item) ?? p.card?.revision ?? 0;
      if (p.card && !replay && p.card.revision !== itemRevision)
        throw "conflict";
      if (!remove)
        next.push({
          ...p,
          revision: (restore ?? revision) + 1,
          card:
            p.card &&
            (write || p.card.revision !== itemRevision
              ? { ...p.card, revision: itemRevision + Number(write) }
              : p.card),
        });
      return {
        ...p,
        revision,
        restore,
        copy_of: sources.get(p),
        item_revision: !write && p.card ? itemRevision : undefined,
        style: p.style ?? 0,
        color: p.color ?? 0,
        cluster: p.cluster ?? null,
        whole_group:
          prev?.cluster && !command.selection && !content
            ? prev.cluster
            : undefined,
        stationary:
          (prev &&
            p.x === prev.x &&
            p.y === prev.y &&
            p.width === prev.width &&
            p.height === prev.height) ||
          undefined,
        remove,
        card:
          write && p.card ? { ...p.card, revision: itemRevision } : undefined,
      };
    });
    const branching = this.future.length > 0;

    const time = performance.now(),
      previous = this.past.at(-1);
    const merge =
      !branching &&
      previous &&
      ((command.session && command.session === previous.session) ||
        (command.nudge &&
          previous?.nudge &&
          time - previous.time < 450 &&
          before.length === previous.after.length &&
          before.every((p, i) => p.id === previous.after[i]?.id)));

    const entryBefore = merge ? previous.before : before;
    const mergedContent = merge ? previous.content : content;
    const bytes = replay
      ? (command as Entry).bytes
      : (command.effect ? 2048 : 0) +
        commandBytes({
          ...command,
          content: mergedContent,
          before: entryBefore,
          after: next,
        });
    if (bytes > limit)
      throw new Error(
        "Edit exceeds the 16 MiB history limit. Select fewer cards.",
      );
    // Keep documents only in content history and the outgoing write.
    // Neither the retained scene nor geometric commands need the body.
    const projected = next.map((p) =>
      p.card?.document ? { ...p, card: { ...p.card, document: undefined } } : p,
    );
    this.busy = true;
    try {
      const effect = command.effect;
      if (effect) {
        const version = await effect.run(reverse, effect.revision);
        for (const entry of [...this.past, ...this.future, command])
          if (entry.effect?.key === effect.key) entry.effect.revision = version;
      } else await submit(edits, projected);
    } finally {
      this.busy = false;
    }
    if (content) {
      // A referenced note may also be retained by another board. Its old
      // commands cannot safely replay against the new shared item revision.
      for (const [id, other] of histories)
        if (other !== this && next.some((p) => other.items.has(p.item)))
          histories.delete(id);
    }
    for (const p of next) {
      this.revisions.set(p.id, p.revision!);
      if (p.card) this.items.set(p.item, p.card.revision);
    }
    for (const e of edits) if (e.remove) this.revisions.set(e.id, e.revision!);
    if (reverse) this.future.push(this.past.pop()!);
    else if (replay) this.past.push(this.future.pop()!);
    else {
      for (const c of this.future) this.bytes -= c.bytes;
      this.future = [];
      if (merge) {
        this.bytes -= this.past.pop()!.bytes;
      }
      const entry = {
        ...command,
        content: mergedContent,
        after: next,
        before: entryBefore,
        time,
        bytes,
      };
      this.past.push(entry);
      this.bytes += bytes;
      while (this.past.length > 100 || this.bytes > limit)
        this.bytes -= this.past.shift()!.bytes;
      if (
        this.revisions.size > capacity ||
        this.items.size > capacity ||
        branching
      ) {
        const ids = new Set<string>(),
          items = new Set<string>();
        for (const c of this.past)
          for (const p of [...c.after, ...c.before]) {
            ids.add(p.id);
            items.add(p.item);
          }
        for (const id of this.revisions.keys())
          if (!ids.has(id)) this.revisions.delete(id);
        for (const id of this.items.keys())
          if (!items.has(id)) this.items.delete(id);
      }
    }
    return {
      ids: rows.map((p) => p.id),
      next: projected,
      content,
      selection: command.selection,
    };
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
