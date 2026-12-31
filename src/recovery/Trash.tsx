import { useState } from "react";
import { trash, type Page, type Removed } from "../native/recovery";
import { useLibrary, useRead } from "../features/library/model";
import { date, Confirm, Pages, useTask, usePage } from "./common";
const modes = [
  "Deleted records",
  "Deleted workspaces",
  "Unplaced items",
  "Unused assets",
] as const;
export function Trash() {
  const { w } = useLibrary();
  const [mode, pick] = useState<number>(w ? 0 : 1);
  return (
    <>
      <div className="rc-actions">
        {modes.map((m, i) => (
          <button
            key={m}
            aria-pressed={mode === i}
            disabled={!w && i !== 1}
            onClick={() => pick(i)}
          >
            {m}
          </button>
        ))}
      </div>
      <Records key={mode} mode={mode} />
    </>
  );
}
function Records({ mode }: { mode: number }) {
  const { w } = useLibrary();
  const scope = mode === 1 ? "" : w;
  const owner = useRead(
    mode === 1 && w ? { kind: "workspace", workspace: w, id: w } : null,
  ).rows?.[0];
  const [offset, page] = useState(0);
  const [ids, select] = useState<string[]>([]);
  const [epoch, reload] = useState(0);
  const { message, busy, run } = useTask();
  const kind = mode === 2 ? "item" : "asset";
  const { value, error } = usePage(
    JSON.stringify([scope, mode, offset, epoch]),
    () =>
      trash<Page<Removed> & { days?: number }>(
        scope,
        mode >= 2 ? { op: "candidates", kind, offset } : { op: "list", offset },
      ),
  );
  function mutate(req: Parameters<typeof trash>[1], success: string) {
    void run(async () => {
      await trash(scope, req);
      select([]);
      page(0);
      reload(epoch + 1);
      window.dispatchEvent(new Event("inbox-changed"));
    }, success);
  }
  return (
    <fieldset disabled={busy}>
      {message && <p role="status">{message}</p>}
      {!value ? (
        <p role="status">{error ?? "Loading records…"}</p>
      ) : (
        <>
          {mode < 2 ? (
            <>
              <form
                className="rc-actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  mutate(
                    {
                      op: "retention",
                      days: Number(new FormData(e.currentTarget).get("days")),
                    },
                    "Trash retention saved.",
                  );
                }}
              >
                <label>
                  Keep trash in all workspaces for this many days
                  <input
                    min={1}
                    max={3650}
                    required
                    type="number"
                    name="days"
                    defaultValue={value.days}
                  />
                </label>
                <button>Save retention</button>
              </form>
              <p>
                Expired records are removed automatically. Missing parent
                folders may cause restored records to appear at the workspace
                root.
              </p>
              {ids.length > 0 && (
                <div className="rc-actions">
                  <button
                    onClick={() =>
                      mutate({ op: "restore", ids }, "Selection restored.")
                    }
                  >
                    Restore selected ({ids.length})
                  </button>
                  <Confirm
                    key={ids.join()}
                    label="Delete forever"
                    detail={`Permanently delete ${ids.length} selected records and their archived data? This cannot be undone. Deleting a workspace also clears its trash and history.`}
                    action={() =>
                      mutate(
                        { op: "purge", ids, confirm: true },
                        "Records permanently removed.",
                      )
                    }
                  />
                </div>
              )}
            </>
          ) : (
            <p>
              Removing a placement leaves its item in the library. Only
              unreferenced records can move to Trash. Linked originals stay on
              disk.
            </p>
          )}
          {!value.rows.length && <p>No records here.</p>}
          {value.rows.map((row) =>
            mode < 2 ? (
              <label className="rc-row" key={row.id}>
                <div>
                  <strong>{row.title || "Untitled"}</strong>
                  <p>
                    {row.kind} · {row.location} · {date(row.deleted)}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={ids.includes(row.id)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...ids, row.id]
                        : ids.filter((x) => x !== row.id),
                    )
                  }
                />
              </label>
            ) : (
              <div className="rc-row" key={row.id}>
                <strong>{row.title || "Untitled"}</strong>
                <Confirm
                  label="Move to Trash"
                  detail="Remove this record from the library?"
                  action={() =>
                    mutate(
                      {
                        op: "delete",
                        kind,
                        id: row.id,
                        revision: row.revision,
                      },
                      "Moved to Trash.",
                    )
                  }
                />
              </div>
            ),
          )}
          <Pages
            offset={offset}
            size={25}
            more={value.more}
            change={(n) => {
              page(n);
              select([]);
            }}
          />
        </>
      )}
      {owner && (
        <div className="rc-warning">
          <h3>Current workspace · {owner.title}</h3>
          <Confirm
            label="Move workspace to Trash"
            detail="This removes the entire workspace and its contents from the library. The app will reload."
            action={() =>
              void run(async () => {
                await trash(w, {
                  op: "delete",
                  kind: "workspace",
                  id: w,
                  revision: owner.revision,
                });
                location.reload();
              })
            }
          />
        </div>
      )}
    </fieldset>
  );
}
