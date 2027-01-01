import { useState, useRef, useLayoutEffect, useEffect } from "react";
import {
  store,
  type Request,
  type Status,
  type Progress,
} from "../native/distribution";
import { useTheme } from "../state/theme";
import { finishEditing } from "../app/leave";
import "./distribution.css";

const errors: Record<string, string> = {
  offline:
    "Abu Store is unreachable. Check your connection and retry. Your saved license is unchanged.",
  invalid:
    "Check the purchase code or contact support about an invalid response.",
  signature:
    "Signature verification failed. No software was installed. Contact support.",
  denied:
    "Authorization declined. Refresh your license or check your purchase.",
  credentials: "Unlock your system credential store and retry.",
  expired:
    "Offline authorization expired. Refresh online to continue receiving updates.",
  stale: "The release offer expired. Check for updates again.",
  busy: "Another operation is in progress. Try again shortly.",
  limited: "Too many requests. Wait a few minutes and retry.",
  corrupt: "The download did not match the signed release. Download again.",
  cancelled: "Download cancelled.",
  interrupted: "Download interrupted. Retry to start a fresh download.",
  space:
    "Check free space and write permissions on the application and temporary drives.",
  incompatible: "This release is incompatible with your installation.",
  recovery:
    "Resolve pending recovery or backup work and check disk space before installing.",
  editing: "Save edits and close quick capture before installing.",
  install:
    "Installation failed. Restart and check the version before retrying.",
};
function describe(reason: unknown) {
  return (
    errors[String(reason)] ?? "Unable to complete this request. Try again."
  );
}
const when = (seconds: number) => new Date(seconds * 1000).toLocaleString();
const size = (bytes: number) => (bytes / 1048576).toFixed(2) + " MiB";
const copy = {
  install: "Install and restart",
  deactivate: "Deactivate",
  forget: "Forget local license",
};
type Choice = keyof typeof copy;

export default function Distribution({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [status, set] = useState<Status>();
  const [message, report] = useState("");
  const [busy, work] = useState<Request["op"]>();
  const [progress, show] = useState<Progress>();
  const [ask, confirm] = useState<Choice>();
  const saving = useTheme((s) => s.saving);
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    let alive = true;
    let timer: number;
    async function read() {
      try {
        const data = await store<Status>({ op: "status" });
        if (alive) set(data);
      } catch (e) {
        if (!alive) return;
        if (e === "busy") timer = window.setTimeout(read, 500);
        else report(describe(e));
      }
    }
    void read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (busy !== "download") return;
    const id = setInterval(
      () => void store<Progress>({ op: "progress" }).then(show, () => {}),
      300,
    );
    return () => clearInterval(id);
  }, [busy]);
  async function run(request: Request) {
    if (busy) return;
    work(request.op);
    report("");
    confirm(undefined);
    show(undefined);
    try {
      if (
        request.op === "install" &&
        (!(await finishEditing()) || useTheme.getState().saving)
      )
        throw "editing";
      await store(request);
    } catch (e) {
      report(describe(e));
    }
    try {
      set(await store<Status>({ op: "status" }));
    } catch (e) {
      report(describe(e));
    } finally {
      work(undefined);
    }
  }
  const offer = status?.available;
  const active = status?.state === "active";
  return (
    <dialog
      ref={ref}
      className="distribution"
      aria-labelledby="distribution-title"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else close();
      }}
    >
      <header>
        <h2 id="distribution-title">License and updates</h2>
        <button disabled={!!busy} onClick={close}>
          Close
        </button>
      </header>
      {message && <p role="alert">{message}</p>}
      {!status ? (
        <p role="status">
          {message ? "Reopen Settings to retry." : "Reading local license…"}
        </p>
      ) : (
        <>
          <p className="build-info">
            Visual Knowledge Manager {status.version} · {status.target} ·{" "}
            {status.build} build
          </p>
          <p>
            Your workspaces, backups and exports remain accessible with or
            without a license.
          </p>
          {status.failedRestart && (
            <p role="alert">
              The last update did not reach the expected version. Check for
              updates or use a verified installer from Abu Store. Keep your data
              folder intact.
            </p>
          )}
          {status.build === "internal" ? (
            <p>
              Store access and update installation are disabled in this internal
              build.
            </p>
          ) : (
            <>
              {status.build === "mock" && (
                <p role="note">
                  Local simulation · Use a generated test code only. Nothing
                  will be installed. Activation ends when you quit.
                </p>
              )}
              <fieldset disabled={!!busy}>
                <legend>License</legend>
                {status.state === "inactive" ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const code = String(
                        new FormData(form).get("code"),
                      ).trim();
                      form.reset();
                      void run({ op: "activate", code });
                    }}
                  >
                    <label>
                      Abu Store purchase code
                      <input
                        type="password"
                        name="code"
                        minLength={24}
                        maxLength={128}
                        required
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <button className="primary">Activate</button>
                  </form>
                ) : (
                  <>
                    {active ? (
                      <p>
                        <strong>Active</strong> · Offline access through{" "}
                        {when(status.expires!)}
                      </p>
                    ) : (
                      <p>{describe(status.state)}</p>
                    )}
                    <div className="store-actions">
                      {(active || status.state === "expired") && (
                        <>
                          <button onClick={() => void run({ op: "refresh" })}>
                            Refresh license
                          </button>
                          <button onClick={() => confirm("deactivate")}>
                            Deactivate
                          </button>
                        </>
                      )}
                      {status.state !== "credentials" && (
                        <button onClick={() => confirm("forget")}>
                          Forget local license
                        </button>
                      )}
                    </div>
                  </>
                )}
              </fieldset>
              <fieldset disabled={!!busy}>
                <legend>Software updates</legend>
                <label className="store-actions">
                  <input
                    type="checkbox"
                    disabled={!active && !status.automatic}
                    checked={status.automatic}
                    onChange={(e) =>
                      void run({ op: "automatic", enabled: e.target.checked })
                    }
                  />
                  Check on startup, at most once a day
                </label>
                <p>
                  Checks send your store authorization, app version and
                  platform. Downloads and installation require your approval.
                </p>
                <button
                  disabled={!active}
                  onClick={() => void run({ op: "check" })}
                >
                  Check for updates
                </button>
                {status.last > 0 && <p>Last attempt · {when(status.last)}</p>}
                {status.outcome === "current" && (
                  <p role="status">You have the latest version.</p>
                )}
                {!message &&
                  status.outcome &&
                  !["current", "available"].includes(status.outcome) && (
                    <p role="alert">{describe(status.outcome)}</p>
                  )}
                {offer && (
                  <section>
                    <strong>
                      Version {offer.version} · {size(offer.size)}
                    </strong>
                    <p className="release-notes">{offer.notes}</p>
                    {status.ready ? (
                      <>
                        <p>Download verified.</p>
                        {status.build !== "mock" && (
                          <button
                            className="primary"
                            disabled={saving || !active}
                            onClick={() => confirm("install")}
                          >
                            Install and restart
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        disabled={!active}
                        className="primary"
                        onClick={() => void run({ op: "download" })}
                      >
                        Download update
                      </button>
                    )}
                  </section>
                )}
              </fieldset>
              {busy && (
                <p role="status">
                  {busy === "download" ? (
                    <>
                      Downloading…{" "}
                      <progress
                        aria-label="Download progress"
                        max={progress?.total || 1}
                        value={progress?.received ?? 0}
                      />{" "}
                      <button
                        onClick={() =>
                          void store({ op: "cancel" }).catch((e) =>
                            report(describe(e)),
                          )
                        }
                      >
                        Cancel download
                      </button>
                    </>
                  ) : busy === "install" ? (
                    "Checking recovery and starting the installer…"
                  ) : (
                    "Working…"
                  )}
                </p>
              )}
              {ask && (
                <section aria-label="Confirm action">
                  <p>
                    {ask === "forget"
                      ? "This clears this device’s local credential only. It will not release the activation at Abu Store."
                      : ask === "install"
                        ? "Save your work. The app will close for installation. A schema change requires a verified recovery snapshot."
                        : "Release this activation at Abu Store and remove it from this device?"}
                  </p>
                  <div className="store-actions">
                    <button onClick={() => confirm(undefined)}>Cancel</button>
                    <button
                      onClick={() =>
                        void run(
                          ask === "install"
                            ? { op: "install", confirm: offer!.version }
                            : ask === "deactivate"
                              ? { op: "deactivate" }
                              : { op: "forget", confirm: true },
                        )
                      }
                    >
                      Confirm {copy[ask].toLowerCase()}
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </>
      )}
    </dialog>
  );
}
