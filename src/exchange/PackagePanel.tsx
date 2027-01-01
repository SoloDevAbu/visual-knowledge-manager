import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isTauri, transfer, cancelOutput } from "../native/transfer";
import { storageMessage } from "../data/storage";
type Report = {
  workspace: string;
  title: string;
  boards: number;
  items: number;
  assets: number;
  captures: number;
  templates: number;
  missing: number;
  bytes: number;
};
type Step = "inspect" | "pack" | "restore";
type Props = {
  claim: boolean;
  workspace: string;
  board?: string;
  busy: (v: boolean) => void;
  done: () => void;
  open: (id: string) => void;
};
function problem(e: unknown) {
  switch (e) {
    case "cancelled":
      return "Transfer cancelled.";
    case "conflict":
      return "Choose a new filename or reselect the package if it has changed.";
    case "newer":
    case "damaged":
    case "invalid":
      return "Check the .vkm version, integrity, size limits and selected assets. Select an intact package or retry with a smaller board.";
    case "missing":
      return "An asset is unavailable. Relink it or leave linked files unresolved.";
    case "permission":
      return "Check permissions or choose a different location outside application storage.";
    default:
      return storageMessage(e);
  }
}
export function PackagePanel({
  claim,
  workspace,
  board,
  busy,
  done,
  open,
}: Props) {
  const [scope, choose] = useState(board ? "board" : "workspace");
  const [embed, set] = useState(false);
  const [error, fail] = useState("");
  const [running, start] = useState<Step>();
  const [receipt, report] = useState<{ step: Step; result: Report }>();
  const [progress, update] = useState<{ done: number; total: number }>();
  const job = useRef("");
  const alive = useRef(true);
  async function cancel() {
    const token = job.current;
    job.current = "";
    if (token) await cancelOutput(token).catch(() => {});
  }
  const inspectLaunch = useEffectEvent(() => void run("inspect", true));
  useEffect(() => {
    alive.current = true;
    if (claim) inspectLaunch();
    function listen(event: Event) {
      const d = (
        event as CustomEvent<{ token: string; done: number; total: number }>
      ).detail;
      if (d.token === job.current) update(d);
    }
    window.addEventListener("vkm-package", listen);
    return () => {
      alive.current = false;
      window.removeEventListener("vkm-package", listen);
      void cancel();
    };
  }, [claim]);
  async function run(step: Step, launch = false) {
    if (running) return;
    start(step);
    busy(true);
    update(undefined);
    fail("");
    report(undefined);
    try {
      if (step !== "restore") {
        await cancel();
        const token = launch
          ? await transfer<string | null>("claim")
          : await transfer<string | null>("package", {
              save: step === "pack",
            });
        if (!token) return;
        job.current = token;
        if (!alive.current) {
          await cancel();
          return;
        }
      }
      const token = job.current;
      const result = await transfer<Report>(
        step,
        step === "pack"
          ? { token, workspace, board: scope === "board" ? board : null, embed }
          : { token },
      );
      if (step === "restore") done();
      if (step !== "inspect") job.current = "";
      if (alive.current) report({ step, result });
    } catch (e) {
      await cancel();
      if (alive.current) fail(problem(e));
    } finally {
      if (alive.current) {
        start(undefined);
        busy(false);
      }
    }
  }
  if (!isTauri())
    return (
      <p>
        Open the desktop app to transfer .vkm packages. Browser preview has no
        access to local storage.
      </p>
    );
  const review = receipt?.step === "inspect",
    r = receipt?.result;
  return (
    <div className="package-panel">
      <section>
        <h3>Export a package</h3>
        <p>
          Move a board or your workspace with editable content, annotations and
          shared assets. Packages are unencrypted.
        </p>
        {workspace ? (
          <>
            <label>
              Include
              <select
                value={scope}
                disabled={!!running || review}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="workspace">Entire workspace</option>
                {board && <option value="board">Current board</option>}
              </select>
            </label>
            <label>
              Linked files
              <select
                disabled={!!running || review}
                value={String(embed)}
                onChange={(e) => set(e.target.value === "true")}
              >
                <option value="false">
                  Leave unresolved · no original paths
                </option>
                <option value="true">Embed verified copies</option>
              </select>
            </label>
            <button
              className="primary"
              disabled={!!running || review}
              onClick={() => void run("pack")}
            >
              Save package…
            </button>
          </>
        ) : (
          <p>Open a workspace first.</p>
        )}
      </section>
      <section>
        <h3>Import a package</h3>
        <p>
          Check the contents and checksum before importing a separate workspace.
          Existing records stay in place. Only accept packages from trusted
          sources.
        </p>
        <button
          className="primary"
          disabled={!!running || review}
          onClick={() => void run("inspect")}
        >
          Choose .vkm file…
        </button>
      </section>
      <div className="receipt">
        {running && (
          <>
            <span role="status">
              {running === "inspect"
                ? "Checking package…"
                : running === "pack"
                  ? "Writing package…"
                  : "Restoring workspace…"}{" "}
              {progress && Math.ceil(progress.done / 1024) + " KiB"}
            </span>
            <progress
              max={progress?.total || 1}
              value={progress?.total ? progress.done : undefined}
            />
            <button onClick={() => void cancel()}>Cancel</button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {r && (
          <>
            <strong role="status">
              {review
                ? "Review import"
                : receipt.step === "restore"
                  ? "Workspace imported"
                  : "Package saved"}{" "}
              · {r.title}
            </strong>
            <p>
              {r.boards} boards · {r.items} items · {r.assets} assets ·{" "}
              {r.captures} captures · {r.templates} templates · {r.missing}{" "}
              unresolved · {r.bytes.toLocaleString()} bytes
            </p>
            {review ? (
              <>
                <button className="primary" onClick={() => void run("restore")}>
                  Import as new workspace
                </button>
                <button
                  onClick={() => {
                    void cancel();
                    report(undefined);
                  }}
                >
                  Discard preview
                </button>
              </>
            ) : (
              receipt.step === "restore" && (
                <button className="primary" onClick={() => open(r.workspace)}>
                  Open imported workspace
                </button>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}
