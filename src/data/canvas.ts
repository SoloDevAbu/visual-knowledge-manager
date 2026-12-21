import { request } from "../native/initialize";
import { origin, type Camera, type Page } from "../canvas/geometry";
import type { BoardRef } from "./contracts";

// A rapid A -> B -> A switch must observe the last queued A acknowledgement.
const pending = new Map<string, Promise<void>>();
const session = new Map<string, Camera>();
export function boardData(target: BoardRef, native: boolean) {
  const id = target.board;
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
  return {
    async read() {
      await pending.get(id);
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
      native ? request("viewport", { target, query }) : Promise.resolve([]),
    extent: () =>
      native ? request("extent", { target }) : Promise.resolve(null),
  };
}
