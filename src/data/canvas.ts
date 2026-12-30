import { request } from "../native/initialize";
import {
  origin,
  type Camera,
  type Page,
  type Shape,
  type Edit,
  type Stack,
  intersects,
} from "../canvas/geometry";
import { newId } from "./storage";
import type { BoardRef } from "./contracts";

// A rapid A -> B -> A switch must observe the last queued A acknowledgement.

const pending = new Map<string, Promise<void>>();
const session = new Map<string, Camera>();
let writing: Promise<void> = Promise.resolve();
import { sessionHooks, documents, previewCards as preview } from "./preview";
export function boardData(target: BoardRef, native: boolean) {
  const id = target.board;
  async function page(query: Stack | Page) {
    const output: Shape[] = [];
    const limit = query.limit ?? 100;
    for (;;) {
      const rows =
        "bounds" in query
          ? await request("viewport", { target, query })
          : await request("stack", { target, query });
      if (Array.isArray(rows))
        return output.length ? output.concat(rows) : rows;
      output.push(...rows.part);
      const last = rows.part.at(-1);
      if (!last || output.length >= limit) throw "invalid";
      query = {
        ...query,
        limit: limit - output.length,
        after: [last.z, last.id],
      };
    }
  }
  let revision = 0;
  let dirty: Camera | undefined;
  let flight: Promise<void> | undefined;
  async function commit() {
    while (dirty) {
      const camera = { ...dirty, revision };
      dirty = undefined;
      if (native) revision = await request("saveCamera", { target, camera });
      else {
        session.delete(id);
        if (session.size >= 64) session.delete(session.keys().next().value!);
        session.set(id, { ...camera, revision: ++revision });
      }
    }
  }
  function rows(query: Stack) {
    const dir = query.ascending ? 1 : -1;
    const cursor = query.after;
    return [...(preview.get(id)?.values() ?? [])]
      .filter(
        (p) =>
          (!query.cluster || p.cluster === query.cluster) &&
          (!cursor || dir * (p.z - cursor[0] || compare(p.id, cursor[1])) > 0),
      )
      .sort((a, b) => dir * (a.z - b.z || compare(a.id, b.id)));
  }
  function compare(a: string, b: string) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  async function commitEdit(edits: Edit[], next: Shape[]) {
    if (native) {
      const token = newId();
      // Even fully escaped card bodies fit below the request ceiling.
      const step = edits.some((e) => e.card?.document)
        ? 1
        : edits.some((e) => e.vector || e.org)
          ? 6
          : edits.some((e) => e.card)
            ? 50
            : 100;
      for (let offset = 0; offset < edits.length; offset += step) {
        await request("edit", {
          target,
          gesture: {
            token,
            offset,
            total: edits.length,
            edits: edits.slice(offset, offset + step),
          },
        });
      }
    } else {
      const map = preview.get(id) ?? new Map<string, Shape>();
      for (const e of edits) {
        const current = map.get(e.id);
        if (
          (current?.revision ?? 0) !== e.revision ||
          (current?.card &&
            current.card.revision !== (e.item_revision ?? e.card?.revision))
        )
          throw "conflict";
      }
      if (!preview.has(id) && preview.size >= 64) throw "busy";
      if (map.size + edits.filter((e) => !e.revision).length > 12000)
        throw "busy";
      if (
        documents.size +
          edits.filter((e) => e.card?.document && !documents.has(e.item))
            .length >
        512
      )
        throw "busy";
      if (edits.some((e) => e.copy_of)) {
        const origins = new Map(edits.map((e) => [e.id, e.copy_of!]));
        sessionHooks.clone?.(
          id,
          new Map(next.map((p) => [origins.get(p.id)!, p])),
        );
      }
      for (const e of edits)
        if (e.card?.document) documents.set(e.item, e.card.document);
      for (const e of edits) if (e.remove) map.delete(e.id);
      for (const p of next) map.set(p.id, p);
      preview.set(id, map);
      if (edits.some((e) => e.card && e.revision)) {
        const updates = new Map(next.map((p) => [p.item, p.card]));
        for (const other of preview.values())
          for (const p of other.values()) {
            const card = updates.get(p.item);
            if (card) other.set(p.id, { ...p, card });
          }
      }
    }
  }
  return {
    target,
    native,
    async detail(p: Shape) {
      const c = p.card;
      if (!c?.rich || c.document) return p;
      const document = native
        ? await request("note", { target, item: p.item, revision: c.revision })
        : documents.get(p.item);
      if (!document) throw "missing";
      return { ...p, card: { ...c, document } };
    },
    async hydrate(rows: Shape[]) {
      const result = [];
      let bytes = 0;
      for (const p of rows) {
        const row = await this.detail(p);
        if (row.card?.document) {
          bytes += new TextEncoder().encode(
            JSON.stringify(row.card.document),
          ).length;
          if (bytes > 200 * 1024)
            throw Error("Clipboard limit is 200 KiB. Select fewer cards.");
        }
        result.push(row);
      }
      return result;
    },
    stack: (query: Stack) =>
      native
        ? page(query)
        : Promise.resolve(rows(query).slice(0, query.limit ?? 100)),
    submit(edits: Edit[], next: Shape[]) {
      const job = writing.then(() => commitEdit(edits, next));
      writing = job.catch(() => {});
      return job;
    },
    async read() {
      await Promise.all([pending.get(id), writing]);
      const c = native
        ? await request("camera", { target })
        : (session.get(id) ?? origin);
      revision = c.revision;
      return c;
    },
    save(camera: Camera) {
      dirty = camera;
      if (!flight) {
        flight = commit().finally(() => {
          pending.delete(id);
          flight = undefined;
        });
        pending.set(
          id,
          flight.catch(() => {}),
        );
      }
      return flight;
    },
    viewport: (query: Page) =>
      native
        ? page(query)
        : Promise.resolve(
            rows({ ascending: false, after: query.after })
              .filter(
                (p) =>
                  !p.org?.hidden &&
                  intersects(query.bounds, p) &&
                  (!query.exclude || !intersects(query.exclude, p)),
              )
              .slice(0, query.limit),
          ),
    extent: () =>
      native
        ? request("extent", { target })
        : Promise.resolve(
            rows({ ascending: true }).reduce<
              import("../canvas/geometry").Rect | null
            >(
              (b, p) => ({
                left: Math.min(b?.left ?? Infinity, p.x),
                top: Math.min(b?.top ?? Infinity, p.y),
                right: Math.max(b?.right ?? -Infinity, p.x + p.width),
                bottom: Math.max(b?.bottom ?? -Infinity, p.y + p.height),
              }),
              null,
            ),
          ),
  };
}
