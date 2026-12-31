import { useEffect, useState } from "react";
import {
  backup,
  type Status,
  type Library,
  type Report,
  type Review,
  type Snapshot,
} from "../native/recovery";
import { maintenance } from "../native/search";
import { date, size, useTask, describe, Pages } from "./common";
import { useLibrary } from "../features/library/model";

export function Backups({ close }: { close: () => void }) {
  const { go } = useLibrary();
  const [state, set] = useState<Status>();
  const [error, fail] = useState("");
  const [list, show] = useState<Library>();
  const [safety, switchVault] = useState(false);
  const [offset, page] = useState(0);
  const [epoch, reload] = useState(0);
  const [report, result] = useState<Report>();
  const [review, inspect] = useState<Review>();
  const [index, step] = useState(0);
  const [confirm, type] = useState("");
  const { run, busy, message } = useTask();
  useEffect(() => {
    let alive = true,
      timer: number;
    async function refresh() {
      try {
        const status = await backup<Status>({ op: "status" });
        if (!alive) return;
        set(status);
        if (busy || status.busy) {
          timer = window.setTimeout(refresh, 350);
          return;
        }
        if (status.folder || safety) {
          const data = await backup<Library>({ op: "list", offset, safety });
          if (alive) show(data);
        } else show(undefined);
        if (alive) fail("");
      } catch (e) {
        if (alive) fail(describe(e));
      }
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [epoch, offset, safety, busy]);
  function check(row: Snapshot, n = 0) {
    void run(async () => {
      const next = await backup<Review>({
        op: "inspect",
        id: row.id,
        offset: n,
        safety,
      });
      inspect(next);
      step(n);
      type("");
    });
  }
  const s = review?.summary;
  const p = state?.progress;
  const working = busy || state?.busy;
  return (
    <>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {state?.error && !message && <p role="alert">{describe(state.error)}</p>}
      {state?.outcome === "restored" && (
        <p>
          Restore completed at startup. The previous library is in Safety
          copies.
        </p>
      )}
      {state &&
        (state.outcome === "rejected" || state.outcome === "rolledBack") && (
          <p role="alert">
            Replacement stopped. The previous library was kept. Check space,
            files and permissions.
          </p>
        )}
      {working && (
        <div className="rc-actions" role="status">
          {p?.phase ?? "Working…"}
          <progress value={p?.total ? p.n : undefined} max={p?.total || 1} />
          <button
            onClick={() =>
              void backup({ op: "cancel" }).catch((e) => fail(describe(e)))
            }
          >
            Cancel operation
          </button>
        </div>
      )}
      <fieldset disabled={working}>
        {state?.pending && (
          <div className="rc-warning">
            <strong>Restore scheduled for next startup</strong>
            <p>
              Quit normally and reopen the app. Later edits will be in the
              safety copy.
            </p>
            <button
              onClick={() =>
                void run(() => backup({ op: "discard" }), "Restore cancelled.")
              }
            >
              Cancel pending restore
            </button>
          </div>
        )}
        {s && review ? (
          <>
            <button onClick={() => inspect(undefined)}>← All backups</button>
            <h3>Verified · {date(s.time)}</h3>
            <p>
              {s.workspaces} workspaces · {s.boards} boards · {s.items} items ·{" "}
              {size(s.bytes)}
            </p>
            <p>
              {s.managed} managed files · {s.linked} linked files{" "}
              {s.included ? "included as managed copies" : "require relinking"}{" "}
              · {s.missing} inaccessible links at backup
            </p>
            <h3>Restore a separate workspace</h3>
            <p>
              Creates an independent workspace with new IDs. Existing records
              stay in place.
            </p>
            {review.rows.map((w) => (
              <div className="rc-row" key={w.id}>
                <strong>{w.title}</strong>
                <button
                  onClick={() =>
                    void run(async () => {
                      const copy = await backup<{ workspace: string }>({
                        op: "separate",
                        id: s.id,
                        safety,
                        workspace: w.id,
                      });
                      close();
                      go({
                        id: copy.workspace,
                        kind: "workspace",
                        workspace: copy.workspace,
                      });
                    })
                  }
                >
                  Restore a copy
                </button>
              </div>
            ))}
            <Pages
              offset={index}
              more={review.more}
              change={(n) => check(s, n)}
            />
            {!state?.pending && (
              <div className="rc-warning">
                <h3>Replace the entire library</h3>
                <p>
                  This replaces all workspaces, files, history, trash and
                  database settings on next launch. Original identities return.
                  A verified safety copy of the current library is required
                  before activation.
                </p>
                <label>
                  Type RESTORE to confirm
                  <input
                    value={confirm}
                    autoComplete="off"
                    onChange={(e) => type(e.target.value)}
                  />
                </label>
                <button
                  className="rc-danger"
                  disabled={confirm !== "RESTORE"}
                  onClick={() =>
                    void run(async () => {
                      await backup({ op: "stage", id: s.id, safety, confirm });
                      inspect(undefined);
                      type("");
                    })
                  }
                >
                  Stage replacement
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <h3>Local snapshots</h3>
            <p>
              Backups are unencrypted and can include private data. SHA-256
              detects damage but cannot authenticate a sender. Choose a private
              folder on another local disk.
            </p>
            <div className="rc-actions">
              <button
                onClick={() =>
                  void run(async () => {
                    await backup({ op: "choose" });
                    switchVault(false);
                    page(0);
                  })
                }
              >
                Choose folder
              </button>
              <strong>
                {state?.folder
                  ? state.folder + " / VKM Backups"
                  : "No folder selected"}
              </strong>
            </div>
            {state?.folder && (
              <form
                key={[
                  state.folder,
                  state.hours,
                  state.keep,
                  state.include,
                ].join()}
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void run(
                    () =>
                      backup({
                        op: "configure",
                        hours: Number(data.get("hours")),
                        keep: Number(data.get("keep")),
                        include: data.has("include"),
                      }),
                    "Schedule saved.",
                  );
                }}
              >
                <div className="rc-actions">
                  <label>
                    Every N hours · 0 turns off
                    <input
                      type="number"
                      name="hours"
                      min="0"
                      max="8760"
                      defaultValue={state.hours}
                      required
                    />
                  </label>
                  <label>
                    Scheduled copies to keep
                    <input
                      type="number"
                      name="keep"
                      min="1"
                      max="365"
                      defaultValue={state.keep}
                      required
                    />
                  </label>
                </div>
                <label className="rc-actions">
                  <input
                    type="checkbox"
                    name="include"
                    defaultChecked={state.include}
                  />{" "}
                  Include linked files as managed copies
                </label>
                <p>
                  Missing or changed linked files block an inclusive backup.
                  Otherwise, links require relinking after recovery. Schedules
                  run while the app is open. Manual and safety copies are
                  retained.
                </p>
                <div className="rc-actions">
                  <button>Save schedule and file policy</button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        await backup({ op: "create" });
                        switchVault(false);
                        page(0);
                      }, "Backup published.")
                    }
                  >
                    Back up now
                  </button>
                </div>
                <p>
                  Manual backups use the saved policy. Last backup ·{" "}
                  {state.last ? date(state.last) : "None yet"}
                </p>
              </form>
            )}
            <div className="rc-actions">
              <button
                aria-pressed={!safety}
                onClick={() => {
                  page(0);
                  show(undefined);
                  reload(epoch + 1);
                  switchVault(false);
                }}
              >
                Backup history
              </button>
              <button
                aria-pressed={safety}
                onClick={() => {
                  page(0);
                  show(undefined);
                  reload(epoch + 1);
                  switchVault(true);
                }}
              >
                Safety copies
              </button>
              <button onClick={() => reload(epoch + 1)}>Refresh</button>
            </div>
            {list && (
              <>
                <p>
                  {list.count} snapshots · {size(list.used)} on disk
                </p>
                {list.rows.map((row) => (
                  <div className="rc-row" key={row.id}>
                    {row.damaged ? (
                      <span role="alert">
                        Damaged or incompatible manifest · {row.id.slice(0, 10)}
                      </span>
                    ) : (
                      <>
                        <div>
                          <strong>{date(row.time)}</strong>
                          <p>
                            {safety
                              ? "Safety copy"
                              : row.automatic
                                ? "Scheduled"
                                : "Manual"}{" "}
                            · {row.items} items · {size(row.bytes)} logical
                          </p>
                        </div>
                        <button onClick={() => check(row)}>
                          Inspect and verify
                        </button>
                      </>
                    )}
                  </div>
                ))}
                <Pages offset={offset} more={list.more} change={page} />
              </>
            )}
            <h3>Data integrity</h3>
            <div className="rc-actions">
              <button
                onClick={() =>
                  void run(async () =>
                    result(await backup<Report>({ op: "diagnose" })),
                  )
                }
              >
                Check database and files
              </button>
              <button
                onClick={() =>
                  void run(() => maintenance(true), "Search index rebuilt.")
                }
              >
                Rebuild search
              </button>
            </div>
            {report && (
              <p>
                Database checks passed. Search{" "}
                {report.search ? "healthy" : "needs repair"}. {report.files}{" "}
                files · {report.missing} unavailable · {report.changed} changed
                · {report.orphan} unregistered objects retained.
              </p>
            )}
          </>
        )}
      </fieldset>
    </>
  );
}
