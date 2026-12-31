import { useState } from "react";
import {
  versions,
  type Page,
  type Target,
  type Version,
} from "../native/recovery";
import { useLibrary } from "../features/library/model";
import { date, Confirm, Pages, useTask, usePage } from "./common";

export function History({ close }: { close: () => void }) {
  const { w } = useLibrary();
  const [filter, search] = useState("");
  const [offset, page] = useState(0);
  const [selected, pick] = useState<Target>();
  if (!w) return <p>Select a workspace to see its history.</p>;
  if (selected)
    return (
      <Revisions record={selected} back={() => pick(undefined)} close={close} />
    );
  return (
    <>
      <p>
        Browse up to 32 recent versions per record, including named snapshots.
        Similar edits within two minutes are grouped.
      </p>
      <input
        type="search"
        placeholder="Find a board, item or annotated file"
        aria-label="Filter history"
        maxLength={64}
        value={filter}
        onChange={(e) => {
          search(e.target.value);
          page(0);
        }}
      />
      <Targets {...{ w, filter, offset, page, pick }} />
    </>
  );
}
function Targets({
  w,
  filter,
  offset,
  page,
  pick,
}: {
  w: string;
  filter: string;
  offset: number;
  page: (n: number) => void;
  pick: (t: Target) => void;
}) {
  const { value, error } = usePage(JSON.stringify([w, filter, offset]), () =>
    versions<Page<Target>>(w, { op: "targets", filter, offset }),
  );
  if (!value) return <p role="status">{error ?? "Looking up records…"}</p>;
  return (
    <>
      {!value.rows.length && <p>No matching records.</p>}
      {value.rows.map((t) => (
        <div key={t.target} className="rc-row">
          <div>
            <small>{t.kind}</small>
            <strong>{t.title || "Untitled"}</strong>
          </div>
          <button onClick={() => pick(t)}>View history</button>
        </div>
      ))}
      <Pages offset={offset} more={value.more} change={page} />
    </>
  );
}
function Revisions({
  record,
  back,
  close,
}: {
  record: Target;
  back: () => void;
  close: () => void;
}) {
  const { w, go } = useLibrary();
  const { target, kind, title } = record;
  const [offset, page] = useState(0);
  const [epoch, reload] = useState(0);
  const [name, type] = useState("");
  const [preview, show] = useState<{ row: Version; text: string }>();
  const { busy, message, run } = useTask();
  const { value, error } = usePage(
    JSON.stringify([w, target, offset, epoch]),
    () => versions<Page<Version>>(w, { op: "list", target, offset }),
  );
  function reset() {
    page(0);
    reload(epoch + 1);
    show(undefined);
  }
  function recover(op: "copy" | "restore", id: number) {
    void run(async () => {
      const result = await versions<{ board?: string }>(w, { op, id });
      if (kind === "board" && op === "restore")
        (await import("../canvas/history")).invalidateHistory(target.slice(6));
      window.dispatchEvent(new Event("inbox-changed"));
      reset();
      if (result.board) {
        close();
        go({ kind: "board", id: result.board, workspace: w });
      }
    }, "Recovered. The previous state remains in history.");
  }
  return (
    <fieldset disabled={busy}>
      <button onClick={preview ? () => show(undefined) : back}>
        ← {preview ? "Versions" : "All records"}
      </button>
      <h3>{title || "Untitled"}</h3>
      {message && <p role="status">{message}</p>}
      {preview ? (
        <>
          <strong>
            {preview.row.name || preview.row.summary} · {date(preview.row.time)}
          </strong>
          <pre>{preview.text}</pre>
          {kind === "board" && (
            <p>
              Restoring the layout and drawings keeps the current text of shared
              items.
            </p>
          )}
          <div className="rc-actions">
            <button onClick={() => recover("copy", preview.row.id)}>
              Recover on a new board
            </button>
            <Confirm
              label="Restore version"
              detail="Replace the current version? A checkpoint of the current state will be kept."
              action={() => recover("restore", preview.row.id)}
            />
          </div>
        </>
      ) : (
        <>
          <form
            className="rc-actions"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await versions(w, { op: "save", name: name.trim(), target });
                type("");
                reset();
              }, "Snapshot saved.");
            }}
          >
            <input
              maxLength={64}
              required
              aria-label="Snapshot name"
              placeholder="Snapshot name"
              value={name}
              onChange={(e) => type(e.target.value)}
            />
            <button disabled={!name.trim()}>Save snapshot</button>
          </form>
          {!value ? (
            <p role="status">{error ?? "Loading history…"}</p>
          ) : (
            <>
              {!value.rows.length && <p>No versions yet.</p>}
              {value.rows.map((row) => (
                <div key={row.id} className="rc-row">
                  <div>
                    <strong>{row.name || row.summary}</strong>
                    <p>
                      {date(row.time)} · {row.summary}
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      void run(async () =>
                        show({
                          row,
                          ...(await versions<{ text: string }>(w, {
                            op: "preview",
                            id: row.id,
                          })),
                        }),
                      )
                    }
                  >
                    Preview
                  </button>
                </div>
              ))}
              <Pages offset={offset} more={value.more} change={page} />
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
