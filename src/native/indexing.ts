import { invoke } from "@tauri-apps/api/core";
import { indexer, type Job } from "../search/indexing";

type Ticket = Job & { token: string };
let failed = false;
export function indexingError() {
  return failed;
}
function status(value: boolean) {
  if (failed === value) return;
  failed = value;
  window.dispatchEvent(new Event("indexing-status"));
}
export function retryIndexing() {
  window.dispatchEvent(new Event("indexing-retry"));
}

// One serial consumer. The renderer receives no filesystem authority. A fresh
// ticket is needed for every document, including after restart or interruption.
let active: (() => void) | undefined;
export function startIndexing() {
  if (active) return active;
  let stopped = false;
  let transientRetries = 0;
  let retry = false;
  let ticket: Ticket | undefined;
  let timer: number | undefined;
  function release() {
    const token = ticket?.token;
    ticket = undefined;
    if (token) void invoke("index_close", { token }).catch(() => {});
  }
  const service = indexer(
    {
      async next() {
        const restart = retry;
        retry = false;
        const result = await invoke<Ticket | { failed: boolean }>(
          "index_next",
          { retry: restart },
        );
        if ("failed" in result) {
          transientRetries = 0;
          status(result.failed);
          return null;
        }
        ticket = result;
        if (stopped) {
          release();
          return null;
        }
        return result;
      },
      async read(job, signal) {
        const bytes = new Uint8Array(job.bytes);
        for (let offset = 0; offset < bytes.length;) {
          signal.throwIfAborted();
          let chunk: ArrayBuffer;
          try {
            chunk = await invoke<ArrayBuffer>("index_read", {
              token: ticket?.token,
            });
          } catch (e) {
            // A failed local file must not starve subsequent documents. Cancellation
            // and transient worker errors leave the durable record pending.
            if (
              ["permission", "missing", "damaged", "invalid", "disk"].includes(
                String(e),
              )
            )
              return new Uint8Array();
            throw e;
          }
          if (
            !chunk.byteLength ||
            chunk.byteLength > 524288 ||
            chunk.byteLength > bytes.length - offset
          )
            throw Error("Invalid indexing chunk");
          bytes.set(new Uint8Array(chunk), offset);
          offset += chunk.byteLength;
        }
        return bytes;
      },
      async finish(_job, text) {
        // Escaped control characters may exceed the JSON cap even when the
        // extracted projection is under the raw UTF-8 limit.
        const encoder = new TextEncoder();
        let body = text;
        while (body && encoder.encode(JSON.stringify(body)).length > 262044)
          body = body
            .slice(0, Math.floor(body.length / 2))
            .replace(/[\uD800-\uDBFF]$/u, "");
        await invoke("index_finish", { token: ticket?.token, body });
        ticket = undefined;
        transientRetries = 0;
        if (text === null) status(true);
      },
    },
    (error) => {
      release();
      if (
        ["busy", "conflict"].includes(String(error)) &&
        transientRetries++ < 2
      ) {
        wake();
        return;
      }
      status(true);
    },
  );
  function wake() {
    if (stopped || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void service.wake();
    }, 100);
  }
  function restart() {
    retry = true;
    wake();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    active = undefined;
    window.clearTimeout(timer);
    window.removeEventListener("search-changed", wake);
    window.removeEventListener("indexing-retry", restart);
    window.removeEventListener("pagehide", stop);
    service.stop();
    release();
  }
  window.addEventListener("pagehide", stop);
  window.addEventListener("search-changed", wake);
  window.addEventListener("indexing-retry", restart);
  wake();
  active = stop;
  return stop;
}
