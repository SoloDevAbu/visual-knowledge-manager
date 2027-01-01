import { useEffect, useRef, useState } from "react";
import { storageMessage } from "../data/storage";

export function describe(e: unknown) {
  if (e === "cancelled") return "Operation cancelled.";
  if (e === "damaged")
    return "Integrity check failed. Keep the original files and try another snapshot.";
  if (e === "newer")
    return "Incompatible snapshot. Use the matching app version.";
  if (e === "missing")
    return "A required file or record is missing. Check the location and retry.";
  if (e === "busy")
    return "Another operation is active. Wait for it to finish.";
  return storageMessage(e);
}
export function useTask() {
  const [message, report] = useState("");
  const [busy, set] = useState(false);
  const active = useRef(false);
  async function run(fn: () => Promise<void>, success = "") {
    if (active.current) return;
    active.current = true;
    set(true);
    report("");
    try {
      await fn();
      report(success);
    } catch (e) {
      report(describe(e));
    } finally {
      active.current = false;
      set(false);
    }
  }
  return { run, message, busy };
}

export function Pages({
  offset,
  more,
  size = 20,
  change,
}: {
  offset: number;
  more: boolean;
  size?: number;
  change: (offset: number) => void;
}) {
  if (!offset && !more) return null;
  return (
    <div className="rc-actions">
      <button
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - size))}
      >
        Previous
      </button>
      Page {1 + Math.floor(offset / size)}
      <button disabled={!more} onClick={() => change(offset + size)}>
        Next
      </button>
    </div>
  );
}
export function Confirm({
  label,
  detail,
  action,
}: {
  label: string;
  detail: string;
  action: () => void;
}) {
  const [ask, set] = useState(false);
  return ask ? (
    <div className="rc-warning">
      <p>{detail}</p>
      <div className="rc-actions">
        <button onClick={() => set(false)}>Cancel</button>
        <button
          className="rc-danger"
          onClick={() => {
            set(false);
            action();
          }}
        >
          Confirm {label.toLowerCase()}
        </button>
      </div>
    </div>
  ) : (
    <button onClick={() => set(true)}>{label}</button>
  );
}
export function usePage<T>(
  key: string,
  load: () => Promise<T>,
): { value?: T; error?: string } {
  const [page, set] = useState<{ key: string; value?: T; error?: string }>();
  const ref = useRef(load);
  useEffect(() => {
    ref.current = load;
  });
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(
      () =>
        void ref.current().then(
          (value) => {
            if (alive) set({ key, value });
          },
          (e) => {
            if (alive) set({ key, error: describe(e) });
          },
        ),
      120,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key]);
  return page?.key === key ? page : {};
}
export const date = (t: number) => new Date(t).toLocaleString();
export const size = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? Math.ceil(n / 1024) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB";
