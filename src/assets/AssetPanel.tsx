import {
  lazy,
  Suspense,
  useEffectEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Grid2X2,
  List,
  FileText,
  FileArchive,
  Film,
  Music,
  Image,
  File,
  Paperclip,
  X,
  Search,
  FolderOpen,
  ArrowDownToLine,
  Link2,
  RefreshCw,
  Plus,
} from "lucide-react";
import {
  files,
  type Asset,
  type Batch,
  type Cursor,
  type Filter,
  type FileBadge,
} from "../native/files";
import { newId, storageMessage } from "../data/storage";
import { active, type Launch } from "./bridge";
import { thumbnail, size, type, refresh, clear, latest } from "./filePaint";
import "./AssetPanel.css";

function reason(e: unknown) {
  if (e instanceof Error) return e.message;
  if (e === "invalid")
    return "Choose regular local files with safe names. Folders and symbolic links are unsupported.";
  if (e === "missing")
    return "File not found. Locate the original and relink it.";
  if (e === "damaged")
    return "Contents differ from the imported file. Verify the original before continuing.";
  if (e === "permission" || e === "denied")
    return "Check file access and close any app locking the file.";
  return storageMessage(e);
}
function badge(a: Asset): FileBadge {
  const { id, media, bytes, revision, status, linked } = a;
  return { id, media, bytes, revision, status, linked };
}
export async function place(
  rows: Asset[],
  port = active,
  point = port?.position(),
) {
  if (!port || !point || !port.ready())
    throw new Error(
      "Files saved in Assets. Open a board and add them when ready.",
    );
  const z = await port.top(rows.length);
  if (port !== active || !port.ready())
    throw new Error("Board changed. Files are available in Assets.");
  const cols = Math.min(5, Math.ceil(Math.sqrt(rows.length)));
  await port.commit({
    before: [],
    after: rows.map((r, i) => ({
      id: newId(),
      item: newId(),
      revision: 0,
      x: point.x - 136 + (i % cols) * 292,
      y: point.y - 54 + Math.floor(i / cols) * 128,
      width: 272,
      height: 108,
      z: z + i,
      style: 1,
      color: 0,
      card: { title: r.name, file: badge(r), text: "", revision: 0 },
    })),
  });
}
function Preview({ asset: a, w }: { asset: Asset; w: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [image, set] = useState<HTMLCanvasElement>();
  useEffect(() => {
    const box = ref.current!;
    let live = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries[0]?.isIntersecting) return;
      observer.disconnect();
      const entry = thumbnail(w, a);
      if (entry)
        void entry.ready.then(() => {
          if (live) set(entry.canvas);
        });
    });
    observer.observe(box);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [a, w]);
  const Icon =
    (
      {
        PDF: FileText,
        Video: Film,
        Audio: Music,
        Text: FileText,
        Archive: FileArchive,
        Image,
      } as Record<string, typeof File>
    )[type(a.media)] ?? File;
  return (
    <span className="asset-art" ref={ref}>
      {image ? (
        <canvas
          width="112"
          height="80"
          ref={(el) => {
            el?.getContext("2d")?.drawImage(image, 0, 0);
          }}
        />
      ) : (
        <Icon />
      )}
    </span>
  );
}

const Viewer = lazy(() => import("../preview/Viewer"));
const initial: Filter = { prefix: "", sort: "date", state: "", kind: "" };
export default function AssetPanel({
  workspace: w,
  request,
}: {
  workspace: string;
  request: Launch;
}) {
  const api = files(w);
  const [view, show] = useState<FileBadge>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, open] = useState(false),
    [grid, setGrid] = useState(true),
    [linked, link] = useState(false);
  const [filter, filterBy] = useState(initial),
    [pages, page] = useState<Cursor[]>([]);
  const [rows, set] = useState<Asset[]>(),
    [used, usage] = useState(0),
    [generation, reload] = useState(0);
  const [detail, select] = useState<Asset>(),
    [error, fail] = useState(""),
    [status, report] = useState("");
  const [transfer, progress] = useState(""),
    [busy, lock] = useState(false);
  const live = useRef(false),
    running = useRef(false),
    batch = useRef<Batch | null>(null),
    cancelled = useRef(false);
  const sequence = useRef(0);
  const port = active?.data.target.workspace === w ? active : undefined;
  function cancel() {
    cancelled.current = true;
    if (batch.current)
      void api.cancel(batch.current.ticket).catch((e) => fail(reason(e)));
  }
  const cleanup = useEffectEvent(cancel);
  useEffect(() => {
    live.current = true;
    function update(event: Event) {
      const d = (
        event as CustomEvent<{ ticket: string; done: number; size: number }>
      ).detail;
      if (d.ticket === batch.current?.ticket)
        progress(size(d.done) + " / " + size(d.size));
    }
    window.addEventListener("vkm-progress", update);
    return () => {
      live.current = false;
      window.removeEventListener("vkm-progress", update);
      cleanup();
      clear();
    };
  }, []);
  function reset(next: Filter = filter) {
    page([]);
    filterBy(next);
    reload((n) => n + 1);
  }
  useEffect(() => {
    if (!opened) return;
    let disposed = false;
    const timer = setTimeout(
      () => {
        set(undefined);
        void files(w)
          .list({ ...filter, after: pages.at(-1) })
          .then((result) => {
            if (disposed) return;
            if (result.usage !== null) usage(result.usage);
            set(result.rows);
          })
          .catch((e) => {
            if (!disposed) {
              set([]);
              fail(reason(e));
            }
          });
      },
      filter.prefix ? 160 : 0,
    );
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [w, filter, pages, generation, opened]);
  async function action(
    op: "check" | "convert" | "relink" | "reveal",
    id: string,
  ) {
    const token = ++sequence.current;
    lock(true);
    fail("");
    try {
      const result = await api.action(op, id);
      if (!live.current || token !== sequence.current) return;
      refresh(badge(result));
      active?.schedule();
      select(result);
      reset();
    } catch (e) {
      if (token === sequence.current && e !== "cancelled") fail(reason(e));
    } finally {
      if (token === sequence.current) lock(false);
    }
  }
  async function start(attach?: Launch) {
    if (running.current) return;
    running.current = true;
    cancelled.current = false;
    fail("");
    report("");
    progress("Choose files…");
    const imported: Asset[] = [];
    let problem = "";
    try {
      if (attach?.error) throw attach.error;
      const input = attach?.batch ?? (await api.pick());
      if (!input) return;
      if (!live.current || cancelled.current) {
        await api.cancel(input.ticket);
        return;
      }
      batch.current = input;
      const count = input.count;
      let next = 0,
        done = 0;
      async function worker() {
        while (input && next < input.count && !cancelled.current) {
          const i = ++next;
          if (done % Math.max(1, Math.floor(input.count / 100)) === 0)
            progress("Importing " + (done + 1) + " of " + input.count);
          try {
            imported[i - 1] = await api.import(
              input.ticket,
              attach ? false : linked,
            );
          } catch (e) {
            if (e !== "cancelled" && !problem)
              problem = "File " + i + " · " + reason(e);
          }
          done++;
        }
      }
      await Promise.all([worker(), worker()]);
      const saved = imported.filter(Boolean);
      if (!live.current) return;
      reset();
      report(
        (cancelled.current ? "Cancelled · " : "") +
          saved.length +
          " of " +
          count +
          " saved in Assets",
      );
      if (problem) fail(problem);
      if (saved.length && attach?.owner && !cancelled.current) {
        if (attach.owner !== active?.signal)
          throw new Error("Board changed. Files are available in Assets.");
        await place(saved, active, attach.point);
      }
    } catch (e) {
      fail(reason(e));
    } finally {
      batch.current = null;
      running.current = false;
      progress("");
    }
  }
  const launch = useEffectEvent((request: Launch) => {
    if (request.kind === "preview")
      show(request.shape?.card?.file && latest(request.shape.card.file));
    else if (request.kind === "library" || request.kind === "card") {
      select(undefined);
      fail("");
      report("");
      reset(initial);
      open(true);
      dialog.current?.showModal();
      const id = request.asset ?? request.shape?.card?.file?.id;
      if (id) void action("check", id);
    } else void start(request);
  });
  useEffect(() => {
    const job = setTimeout(() => launch(request), 0);
    return () => clearTimeout(job);
  }, [request]);
  const lastRow = rows?.at(-1);
  function close() {
    sequence.current++;
    lock(false);
    dialog.current?.close();
    open(false);
    select(undefined);
    report("");
    fail("");
  }
  const feedback = (
    <>
      {transfer && (
        <>
          <span>{transfer}</span>
          <button onClick={cancel}>Cancel import</button>
        </>
      )}
      {status && <span>{status}</span>}
      {error && <span role="alert">{error}</span>}
    </>
  );
  const shape = request.shape;
  return (
    <>
      {!opened && (status || error || transfer) && (
        <div className="asset-toast" role="status">
          {feedback}
          {!transfer && (
            <button
              aria-label="Dismiss"
              onClick={() => {
                report("");
                fail("");
              }}
            >
              <X />
            </button>
          )}
        </div>
      )}
      {view && (
        <Suspense>
          <Viewer
            start={view}
            workspace={w}
            close={(id?: string) => {
              show(undefined);
              reset();
              if (id) {
                select(undefined);
                open(true);
                dialog.current?.showModal();
                void action("check", id);
              }
            }}
          />
        </Suspense>
      )}
      <dialog
        className="assets"
        ref={dialog}
        aria-label="Asset library"
        onCancel={close}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {opened && (
          <>
            <div className="asset-bar">
              <h2>
                <Paperclip />
                Assets
              </h2>
              <span>{size(used)} managed</span>
              <select
                aria-label="Storage mode"
                value={linked ? "linked" : "managed"}
                onChange={(e) => link(e.target.value === "linked")}
              >
                <option value="managed">Managed copy</option>
                <option value="linked">Linked file</option>
              </select>
              <button
                className="primary"
                disabled={!!transfer || busy}
                onClick={() => void start()}
              >
                <ArrowDownToLine />
                Import
              </button>
              <button aria-label="Close assets" onClick={close}>
                <X />
              </button>
            </div>
            {(status || error || transfer) && (
              <div className="asset-info" aria-live="polite">
                {feedback}
              </div>
            )}
            {detail ? (
              <div className="asset-details">
                <button onClick={() => select(undefined)}>← All assets</button>
                <Preview
                  key={detail.id + detail.revision}
                  asset={detail}
                  w={w}
                />
                <h2>{detail.name}</h2>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => show(detail)}
                >
                  Preview
                </button>
                <p>
                  {size(detail.bytes)} · {detail.media} ·{" "}
                  {detail.linked ? "Linked" : "Managed"} · {detail.status} ·{" "}
                  {detail.placed ? "On a board" : "Unplaced"}
                </p>
                <p>Imported {new Date(detail.created).toLocaleString()}</p>
                {busy && <p role="status">Working…</p>}
                <code>SHA-256 · {detail.hash}</code>
                {shape?.card?.file?.id === detail.id && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const title = String(
                        new FormData(e.currentTarget).get("title"),
                      ).trim();
                      if (
                        !title ||
                        new TextEncoder().encode(title).length > 256
                      )
                        return fail(
                          "Enter a display name up to 256 UTF-8 bytes.",
                        );
                      if (port?.signal !== request.owner || !port?.ready())
                        return fail("Reopen this card before renaming.");
                      lock(true);
                      void port
                        .commit({
                          before: [shape],
                          after: [
                            { ...shape, card: { ...shape.card!, title } },
                          ],
                          content: true,
                        })
                        .then(close)
                        .catch((e) => fail(reason(e)))
                        .finally(() => lock(false));
                    }}
                  >
                    <input
                      aria-label="Display name"
                      name="title"
                      defaultValue={shape.card.title}
                    />
                    <button disabled={busy}>Rename card</button>
                  </form>
                )}
                <fieldset disabled={busy}>
                  <button onClick={() => void action("check", detail.id)}>
                    <RefreshCw />
                    Verify
                  </button>
                  <button onClick={() => void action("reveal", detail.id)}>
                    <FolderOpen />
                    Reveal
                  </button>
                  {detail.linked && (
                    <>
                      <button onClick={() => void action("relink", detail.id)}>
                        <Link2 />
                        Relink
                      </button>
                      <button
                        disabled={detail.status !== "available"}
                        onClick={() => void action("convert", detail.id)}
                      >
                        Make managed copy
                      </button>
                    </>
                  )}
                  {port ? (
                    <button
                      className="primary"
                      onClick={() => {
                        lock(true);
                        void place([detail], port)
                          .then(close)
                          .catch((e) => fail(reason(e)))
                          .finally(() => lock(false));
                      }}
                    >
                      <Plus />
                      Add to board
                    </button>
                  ) : (
                    <p>Open a board to place this asset.</p>
                  )}
                </fieldset>
              </div>
            ) : (
              <>
                <div className="asset-filters">
                  <label>
                    <Search />
                    <input
                      type="search"
                      aria-label="Filter filenames"
                      placeholder="Filter filenames"
                      value={filter.prefix}
                      onChange={(e) =>
                        reset({ ...filter, prefix: e.target.value })
                      }
                    />
                  </label>
                  <select
                    aria-label="File type"
                    value={filter.kind}
                    onChange={(e) => reset({ ...filter, kind: e.target.value })}
                  >
                    <option value="">All types</option>
                    {[
                      "image",
                      "video",
                      "audio",
                      "pdf",
                      "archive",
                      "text",
                      "other",
                    ].map((k) => (
                      <option key={k} value={k}>
                        {k === "pdf" ? "PDF" : k[0]!.toUpperCase() + k.slice(1)}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Availability"
                    value={filter.state}
                    onChange={(e) =>
                      reset({ ...filter, state: e.target.value })
                    }
                  >
                    <option value="">All files</option>
                    <option value="linked">Linked</option>
                    <option value="missing">Unavailable</option>
                    <option value="unplaced">Unplaced</option>
                  </select>
                  <select
                    aria-label="Sort assets"
                    value={filter.sort}
                    onChange={(e) => reset({ ...filter, sort: e.target.value })}
                  >
                    <option value="date">Newest</option>
                    <option value="size">Largest</option>
                    <option value="name">Name</option>
                  </select>
                  <button
                    aria-label="Asset grid"
                    aria-pressed={grid}
                    onClick={() => setGrid(true)}
                  >
                    <Grid2X2 />
                  </button>
                  <button
                    aria-label="Asset list"
                    aria-pressed={!grid}
                    onClick={() => setGrid(false)}
                  >
                    <List />
                  </button>
                </div>
                <div className={grid ? "asset-grid" : "asset-list"}>
                  {!rows ? (
                    <p>Loading files…</p>
                  ) : !rows.length ? (
                    <p>
                      {error
                        ? "Unable to read files."
                        : "No files here. Import files or drop them onto a board."}
                    </p>
                  ) : (
                    rows.map((a) => (
                      <button
                        key={a.id + a.revision}
                        title={a.name}
                        disabled={busy}
                        onClick={() => {
                          if (a.status === "available") show(a);
                          else {
                            select(a);
                            void action("check", a.id);
                          }
                        }}
                      >
                        <Preview asset={a} w={w} />
                        <strong>{a.name}</strong>
                        <small>
                          {size(a.bytes)} · {a.linked ? "Linked" : "Managed"}
                        </small>
                        <small data-missing={a.status !== "available"}>
                          {a.status !== "available"
                            ? a.status
                            : a.placed
                              ? type(a.media)
                              : "Unplaced"}
                        </small>
                      </button>
                    ))
                  )}
                </div>
                {(pages.length > 0 || rows?.length === 48) && (
                  <div className="asset-pages">
                    <button
                      disabled={!pages.length}
                      onClick={() => page(pages.slice(0, -1))}
                    >
                      Previous
                    </button>
                    <button
                      disabled={rows?.length !== 48}
                      onClick={() => {
                        if (lastRow)
                          page([
                            ...pages,
                            [
                              String(
                                filter.sort === "date"
                                  ? lastRow.created
                                  : filter.sort === "size"
                                    ? lastRow.bytes
                                    : lastRow.name,
                              ),
                              lastRow.id,
                            ],
                          ]);
                      }}
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
