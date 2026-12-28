import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Asset, FileBadge } from "./files";
export type Raster = {
  width: number;
  height: number;
  original: [number, number];
};
export type Ticket = {
  token: string;
  asset: Asset;
  adjacent: [Asset | null, Asset | null];
};
export type Source = Ticket & {
  image: Raster | null;
  mime: string;
  signal: AbortSignal;
};
let pending = Promise.resolve();
export function begin(
  workspace: string,
  { id, revision }: FileBadge,
  signal: AbortSignal,
) {
  const ready = pending.then(async () => {
    signal.throwIfAborted();
    const ticket = await invoke<Ticket>("preview_begin", {
      workspace,
      id,
      revision,
    });
    const revoke = () =>
      void invoke("preview_close", { token: ticket.token }).catch(() => {});
    if (signal.aborted) revoke();
    signal.throwIfAborted();
    signal.addEventListener("abort", revoke, { once: true });
    return ticket;
  });
  pending = ready.then(
    () => {},
    () => {},
  );
  return ready;
}
export async function open(
  ticket: Ticket,
  signal: AbortSignal,
  full = false,
): Promise<Source> {
  signal.throwIfAborted();
  const info = await invoke<{ image: Raster | null; mime: string }>(
    "preview_open",
    { token: ticket.token, full },
  );
  signal.throwIfAborted();
  return { ...ticket, ...info, signal };
}
export function mediaUrl(s: Source) {
  return convertFileSrc(s.token, "vkm-media");
}
export async function read(
  s: Source,
  offset: number,
  length: number,
  pixels = false,
) {
  s.signal.throwIfAborted();
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    length <= 0 ||
    length > 524288
  )
    throw Error("Invalid range");
  const data = await invoke<ArrayBuffer>("preview_read", {
    token: s.token,
    offset,
    length,
    pixels,
  });
  s.signal.throwIfAborted();
  if (data.byteLength !== length) throw Error("Incomplete file");
  return new Uint8Array(data);
}
