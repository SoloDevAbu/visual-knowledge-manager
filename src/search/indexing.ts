export type Job = {
  workspace: string;
  id: string;
  revision: number;
  hash: string;
  media: string;
  name: string;
  bytes: number;
};
export type Queue = {
  next(): Promise<Job | null>;
  // Read through a dedicated, revision-checked native ticket. No renderer paths.
  read(job: Job, signal: AbortSignal): Promise<Uint8Array>;
  finish(job: Job, text: string | null): Promise<void>;
};
const limit = 163840;
export function truncate(text: string) {
  const bytes = new TextEncoder().encode(text.replaceAll("\0", " "));
  return new TextDecoder().decode(bytes.subarray(0, limit)).replace(/�$/u, "");
}
export async function extract(
  job: Job,
  bytes: Uint8Array,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (bytes.length !== job.bytes || bytes.length > 16777216)
    throw Error("Invalid document size");
  if (job.media !== "application/pdf") {
    return truncate(
      new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, limit),
        { stream: bytes.length > limit },
      ),
    );
  }
  const { getDocument, GlobalWorkerOptions } =
    await import("pdfjs-dist/legacy/build/pdf.mjs");
  GlobalWorkerOptions.workerSrc = (
    await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")
  ).default;
  signal.throwIfAborted();
  const { localFonts } = await import("../preview/pdfFonts");
  signal.throwIfAborted();
  const task = getDocument({
    data: bytes,
    disableFontFace: true,
    ...localFonts,
    useWasm: false,
    enableXfa: false,
    disableWorkerRendering: true,
    stopAtErrors: true,
  });
  const stop = () => void task.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pdf = await task.promise;
    let body = "";
    for (
      let page = 1;
      page <= Math.min(500, pdf.numPages) && body.length < limit;
      page++
    ) {
      signal.throwIfAborted();
      const p = await pdf.getPage(page);
      const reader = p.streamTextContent().getReader();
      try {
        while (body.length < limit) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const item of chunk.value.items)
            if ("str" in item) {
              body += item.str + " ";
              if (body.length >= limit) break;
            }
        }
      } finally {
        await reader.cancel();
        p.cleanup();
      }
      body += "\n";
    }
    return truncate(body);
  } finally {
    signal.removeEventListener("abort", stop);
    await task.destroy();
  }
}
// One consumer, woken at startup and by commits. Aborting leaves the job pending.
export async function drain(queue: Queue, signal: AbortSignal) {
  while (!signal.aborted) {
    const job = await queue.next();
    if (!job) return;
    const bytes = await queue.read(job, signal);
    signal.throwIfAborted();
    const text = await extract(job, bytes, signal).catch(() => null);
    signal.throwIfAborted();
    await queue.finish(job, text);
  }
}

// A notification during a drain must not be lost between the last empty
// read and retirement. Never schedule a timer for an idle library.
export function indexer(queue: Queue, report: (error: unknown) => void) {
  const controller = new AbortController();
  let running = false,
    requested = false;
  async function wake() {
    if (controller.signal.aborted) return;
    requested = true;
    if (running) return;
    running = true;
    try {
      while (requested && !controller.signal.aborted) {
        requested = false;
        await drain(queue, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      running = false;
    }
  }
  return { wake, stop: () => controller.abort() };
}
