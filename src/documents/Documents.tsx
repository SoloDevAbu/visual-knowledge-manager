import { useEffect, useMemo, useRef, useState } from "react";
import type { Shape } from "../canvas/geometry";
import { library, type Place } from "../data/organization";
import { documents, type Note } from "../native/documents";
import { cancelOutput, pickSources } from "../native/transfer";
import type { Format } from "./conversion";
import {
  exportNotes,
  inspect,
  migrate,
  problem,
  type Plan,
  type Progress,
} from "./migration";
import "./documents.css";

type Props = {
  workspace: string;
  board?: string;
  parent?: string;
  selection: Shape[];
  title: string;
  done: () => void;
  busy?: (value: boolean) => void;
};
type Job = (signal: AbortSignal, progress: Progress) => Promise<void>;
type Run = (job: Job) => void;
const pageSize = 25;

function Page({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (n: number) => void;
}) {
  return total > pageSize ? (
    <div className="doc-bar">
      <button disabled={page === 0} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span>
        {page + 1} / {Math.ceil(total / pageSize)}
      </span>
      <button
        disabled={(page + 1) * pageSize >= total}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </div>
  ) : null;
}

function Picker({
  workspace,
  id,
  initial,
  choose,
}: {
  workspace?: string;
  id: string;
  initial: string;
  choose: (value: string) => void;
}) {
  const [cursor, set] = useState<string[]>([]);
  const [rows, show] = useState<Place[]>([]);
  const [error, fail] = useState("");
  const after = cursor.at(-1);
  useEffect(() => {
    let live = true;
    void library
      .browse({
        scope: workspace ? "all" : "workspaces",
        workspace,
        sort: "name",
        after,
        limit: 50,
      })
      .then(
        (v) => {
          if (live) show(v);
        },
        (e) => {
          if (live) fail(problem(e));
        },
      );
    return () => {
      live = false;
    };
  }, [workspace, after]);
  const [name, label] = useState(initial);
  function move(next: string[]) {
    show([]);
    set(next);
  }
  return (
    <div>
      <label>
        {workspace ? "Destination board" : "Destination workspace"}
        <select
          value={id}
          onChange={(e) => {
            choose(e.target.value);
            label(e.target.selectedOptions[0]!.text);
          }}
        >
          {workspace && <option value="">New boards · keep folders</option>}
          {id && !rows.some((n) => n.id === id) && (
            <option value={id}>{name}</option>
          )}
          {rows.map((n) => (
            <option key={n.id} value={n.id}>
              {n.title}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {(after || rows.length === 50) && (
        <div className="doc-bar">
          <button disabled={!after} onClick={() => move(cursor.slice(0, -1))}>
            Previous destinations
          </button>
          <button
            disabled={rows.length < 50}
            onClick={() => move([...cursor, rows[49]!.id])}
          >
            More destinations
          </button>
        </div>
      )}
    </div>
  );
}

function Report({ text, issues }: { text: string; issues: string[] }) {
  return (
    <>
      <p role="status">{text}</p>
      {!!issues.length && (
        <details>
          <summary>{issues.length} failed</summary>
          <ul>
            {issues.slice(0, 100).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          {issues.length > 100 && <p>Showing the first 100 failures.</p>}
        </details>
      )}
    </>
  );
}
function Import({ workspace, board, title, run, done }: Props & { run: Run }) {
  const [w, target] = useState(workspace);
  const [b, destination] = useState(board ?? "");
  const [plan, set] = useState<Plan>();
  const [page, turn] = useState(0);
  const [skip, policy] = useState(true);
  const [result, report] = useState<Awaited<ReturnType<typeof migrate>>>();
  const ticket = useRef("");
  function release() {
    const token = ticket.current;
    ticket.current = "";
    if (token) void cancelOutput(token).catch(() => {});
  }
  useEffect(() => release, []);
  function pick(folder: boolean) {
    run(async (signal, progress) => {
      const selection = await pickSources(folder);
      if (!selection) return;
      release();
      set(undefined);
      report(undefined);
      turn(0);
      ticket.current = selection.token;
      try {
        const next = await inspect(selection, w, signal, progress);
        signal.throwIfAborted();
        set(next);
      } catch (e) {
        release();
        throw e;
      }
    });
  }
  function start() {
    if (!plan) return;
    run(async (signal, progress) => {
      signal.addEventListener("abort", release, { once: true });
      try {
        const r = await migrate(
          plan,
          w,
          b || undefined,
          skip,
          signal,
          progress,
        );
        report(r);
        if (r.saved) done();
      } finally {
        signal.removeEventListener("abort", release);
        release();
        set(undefined);
      }
    });
  }
  const duplicates = plan?.rows.filter((r) => r.duplicate).length ?? 0;
  return (
    <>
      <div className="doc-pair">
        <Picker
          id={w}
          initial="Current workspace"
          choose={(id) => {
            target(id);
            destination("");
            release();
            set(undefined);
            report(undefined);
          }}
        />
        <Picker
          key={w}
          workspace={w}
          id={b}
          initial={title}
          choose={destination}
        />
      </div>
      <p>
        Choose Markdown, text, a browser bookmark HTML export or local
        attachments. Files are copied locally. Web pages are never fetched.
      </p>
      <div className="doc-bar">
        <button onClick={() => pick(false)}>Choose files</button>
        <button onClick={() => pick(true)}>Choose folder</button>
      </div>
      {plan && (
        <>
          <Report
            text={
              plan.rows.length +
              " records · " +
              duplicates +
              " duplicates · " +
              plan.skipped +
              " skipped"
            }
            issues={plan.issues}
          />
          <ul className="doc-list">
            {plan.rows
              .slice(page * pageSize, (page + 1) * pageSize)
              .map((n) => (
                <li key={n.id}>
                  <span>{[...n.folders, n.title].join(" / ")}</span>
                  <small>
                    {n.kind}
                    {n.duplicate ? " · duplicate" : ""}
                  </small>
                </li>
              ))}
          </ul>
          <Page page={page} total={plan.rows.length} onPage={turn} />
          {!!duplicates && (
            <label>
              Matching note titles or bookmark URLs
              <select
                value={skip ? "skip" : "keep"}
                onChange={(e) => policy(e.target.value === "skip")}
              >
                <option value="skip">Skip duplicates</option>
                <option value="keep">Create independent copies</option>
              </select>
            </label>
          )}
          <p>
            {b
              ? "Records will appear together on the selected board. Folder paths will be flattened."
              : "Each populated folder becomes a new board in its folder hierarchy."}{" "}
            Supported Markdown becomes formatted notes. Links to selected files
            become item references. Unsupported syntax may remain as text.
          </p>
          <button
            className="primary"
            disabled={!plan.rows.length}
            onClick={start}
          >
            Import records
          </button>
        </>
      )}
      {result && (
        <Report
          text={
            (result.cancelled ? "Stopped · " : "") +
            result.saved +
            " imported · " +
            result.skipped +
            " skipped"
          }
          issues={result.issues}
        />
      )}
    </>
  );
}

function Notes({
  board,
  workspace,
  parent,
  selection,
  run,
}: Props & { run: Run }) {
  const selected = useMemo(
    () =>
      Array.from(
        new Map(
          selection
            .filter((n) => n.style === 2 && n.card)
            .map((n) => [
              n.item,
              { id: n.item, title: n.card!.title, revision: n.card!.revision },
            ]),
        ).values(),
      ),
    [selection],
  );
  const [scope, choose] = useState(
    selected.length
      ? "selection"
      : board
        ? "board"
        : parent
          ? "folder"
          : "workspace",
  );
  const [list, load] = useState<Note[]>([]);
  const [format, setFormat] = useState<Format>("md");
  const [omit, setOmit] = useState(new Set<string>());
  const [page, turn] = useState(0);
  const [status, set] = useState("");
  const rows = scope === "selection" ? selected : list;
  const count = rows.length - omit.size;
  function preview() {
    run(async (signal, progress) => {
      const result: Note[] = [];
      for (;;) {
        signal.throwIfAborted();
        const batch = await documents(workspace).list(
          scope === "board" ? { board } : scope === "folder" ? { parent } : {},
          result.at(-1)?.id ?? "",
        );
        result.push(...batch);
        if (result.length > 10000)
          throw Error("Choose a smaller scope with at most 10,000 notes.");
        progress("Reading note titles", result.length, 0);
        if (batch.length < 100) break;
      }
      signal.throwIfAborted();
      load(result);
      turn(0);
      setOmit(new Set());
      set(result.length ? "" : "No notes found here.");
    });
  }
  function save() {
    run(async (signal, progress) => {
      set("");
      await exportNotes(
        workspace,
        rows.filter((n) => !omit.has(n.id)),
        format,
        signal,
        progress,
      );
      set("Exported " + count + " notes to a new VKM Notes folder.");
    });
  }
  return (
    <>
      <div className="doc-pair">
        <label>
          Notes to export
          <select
            value={scope}
            onChange={(e) => {
              choose(e.target.value);
              load([]);
              setOmit(new Set());
              turn(0);
              set("");
            }}
          >
            {!!selected.length && (
              <option value="selection">Selected notes</option>
            )}
            {board && <option value="board">This board</option>}
            {parent && (
              <option value="folder">Project or folder and descendants</option>
            )}
            <option value="workspace">This workspace</option>
          </select>
        </label>
        <label>
          Document format
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as Format)}
          >
            <option value="md">Markdown</option>
            <option value="html">Standalone HTML</option>
            <option value="txt">Plain text</option>
          </select>
        </label>
      </div>
      {scope !== "selection" && <button onClick={preview}>Review notes</button>}
      {!!rows.length && (
        <>
          <div className="doc-bar">
            <strong>
              {count} of {rows.length} selected
            </strong>
            <button
              onClick={() =>
                setOmit(omit.size ? new Set() : new Set(rows.map((n) => n.id)))
              }
            >
              {omit.size ? "Select all" : "Clear selection"}
            </button>
          </div>
          <ul className="doc-list">
            {rows.slice(page * pageSize, (page + 1) * pageSize).map((n) => (
              <li key={n.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={!omit.has(n.id)}
                    onChange={(e) => {
                      const next = new Set(omit);
                      if (e.target.checked) next.delete(n.id);
                      else next.add(n.id);
                      setOmit(next);
                    }}
                  />
                  {n.title}
                </label>
              </li>
            ))}
          </ul>
          <Page page={page} total={rows.length} onPage={turn} />
        </>
      )}
      <p>
        {format === "txt"
          ? "Plain text omits styling, link addresses and table layout."
          : (format === "md"
              ? "Markdown simplifies colors, alignment, underlines and merged cells. "
              : "HTML is read-only. ") +
            "Only links between exported notes are relative. Other references retain their labels."}{" "}
        For attachments and full formatting, use a portable package.
      </p>
      <button
        className="primary"
        disabled={count <= 0 || count > 10000}
        onClick={save}
      >
        Choose export folder
      </button>
      {status && <p role="status">{status}</p>}
    </>
  );
}
export function Documents(props: Props) {
  const [exporting, mode] = useState(false);
  const [job, start] = useState<AbortController>();
  const [error, fail] = useState("");
  const [status, set] = useState<[string, number, number]>([
    "Preparing…",
    0,
    0,
  ]);
  useEffect(() => () => job?.abort(), [job]);
  function run(work: Job) {
    if (job) return;
    const ctrl = new AbortController();
    props.busy?.(true);
    start(ctrl);
    fail("");
    set(["Preparing…", 0, 0]);
    let last = 0;
    work(ctrl.signal, (label, i, n) => {
      if (i === n || performance.now() - last > 80) {
        set([label, i, n]);
        last = performance.now();
      }
    })
      .catch((e) =>
        fail(
          ctrl.signal.aborted || e === "cancelled" ? "Cancelled." : problem(e),
        ),
      )
      .finally(() => {
        props.busy?.(false);
        start(undefined);
      });
  }
  return (
    <div className="doc-tools">
      <fieldset disabled={!!job}>
        <div className="doc-bar">
          <button
            aria-pressed={!exporting}
            onClick={() => {
              mode(false);
              fail("");
            }}
          >
            Import files
          </button>
          <button
            aria-pressed={exporting}
            onClick={() => {
              mode(true);
              fail("");
            }}
          >
            Export notes
          </button>
        </div>
        {exporting ? (
          <Notes {...props} run={run} />
        ) : (
          <Import {...props} run={run} />
        )}
      </fieldset>
      {job && (
        <div role="status" className="doc-bar">
          <span>
            {status[0]} {status[1] > 0 && status[1]}
            {status[2] > 0 && " / " + status[2]}
          </span>
          <progress
            value={status[2] ? status[1] : undefined}
            max={status[2] || 1}
          />
          <button onClick={() => job.abort()}>Cancel</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
