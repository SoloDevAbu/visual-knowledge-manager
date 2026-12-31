import { useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Controller } from "../features/library/model";
import { finishEditing, reveal } from "../app/leave";
import { launch } from "../assets/bridge";
import { library } from "../bookmarks/bridge";
import { maintenance, resolve, searchPort } from "../native/search";
import { indexingError, retryIndexing } from "../native/indexing";
import { Panel } from "./UniversalSearch";
import type { Hit } from "./model";

function subscribe(notify: () => void) {
  window.addEventListener("indexing-status", notify);
  return () => window.removeEventListener("indexing-status", notify);
}

function Diagnostics() {
  const failed = useSyncExternalStore(subscribe, indexingError);
  const [status, report] = useState("");
  const [busy, wait] = useState(false);
  async function run(rebuild: boolean) {
    wait(true);
    report(rebuild ? "Rebuilding…" : "Checking…");
    try {
      await maintenance(rebuild);
      report(rebuild ? "Index rebuilt" : "Index healthy");
    } catch {
      report("Index unavailable. Retry or rebuild.");
    } finally {
      wait(false);
    }
  }
  return (
    <div className="us-maintenance">
      {failed && (
        <button onClick={retryIndexing}>Retry document indexing</button>
      )}
      <details>
        <summary>Search index</summary>
        <button disabled={busy} onClick={() => void run(false)}>
          Check integrity
        </button>
        <button disabled={busy} onClick={() => void run(true)}>
          Rebuild index
        </button>
        <span role="status">{status}</span>
      </details>
    </div>
  );
}

type Host = {
  workspace: string;
  go: Controller["go"];
  close: () => void;
  smart: boolean;
};
export default function SearchHost({ workspace, go, close, smart }: Host) {
  // Keep one port for this dialog. A background preference acknowledgement
  // must not interrupt a query or replace the navigation guard.
  const [port] = useState(() =>
    searchPort(async (hit: Hit) => {
      if (!(await finishEditing())) return false;
      const target = await resolve(hit);
      const { workspace: w, kind, id } = hit;
      if (target) {
        // The previous engine must disconnect before reveal queues the next focus.
        flushSync(() => {
          close();
          go({ kind: "board", workspace: w, id: target.board });
        });
        reveal({ ...target, locate: true });
      } else if (kind === "bookmark" || kind === "file") {
        // Library events are workspace-scoped and reject calls with an open dialog.
        flushSync(() => {
          close();
          if (w !== workspace) go({ kind: "workspace", workspace: w, id: w });
        });
        if (kind === "file") launch("library", undefined, id);
        else library({ id });
      } else if (kind === "note") {
        // Unplaced quick notes live in the capture inbox. Verify membership
        // before switching workspaces so stale hits leave navigation alone.
        const { inbox } = await import("../native/inbox");
        await inbox(w, { op: "detail", id });
        flushSync(() => {
          close();
          if (w !== workspace) go({ kind: "workspace", workspace: w, id: w });
        });
        window.dispatchEvent(
          new CustomEvent("open-capture-inbox", {
            detail: { workspace: w, id },
          }),
        );
      } else go({ kind, id, workspace: w });
      return true;
    }),
  );
  return (
    <Panel
      port={port}
      workspace={workspace}
      close={close}
      smart={smart}
      diagnostics={<Diagnostics />}
    />
  );
}
