import { useEffect, useLayoutEffect, useRef, useEffectEvent } from "react";
import type { Draft } from "../native/capture";
import { onDesktop, type CaptureText } from "../native/drafts";
import { Journal } from "./checkpoint";

type Input = Pick<Draft, "id" | "kind" | "title" | "body">;
export function useCaptureDraft(
  input: Input,
  setId: (id: string) => void,
  setKind: (kind: Draft["kind"]) => void,
  setTitle: (title: string) => void,
  setBody: (body: string) => void,
  setBoard: (board: string) => void,
  setTags: (tags: string[]) => void,
  warn: (message: string) => void,
) {
  const load = useEffectEvent((saved: CaptureText) => {
    setId(saved.id);
    setKind(saved.mode);
    setTitle(saved.title);
    setBody(saved.body);
    setBoard("");
    setTags([]);
  });
  const active = useRef<Journal>(null);
  const live = useRef(input);
  useLayoutEffect(() => {
    live.current = input;
  });
  // One read per visible session. A warm window can outlive both a deferred
  // recovery and an in-flight disk read from a previously dismissed session.
  const session = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!onDesktop) return;
    const start = () => {
      if (session.current) return;
      const controller = new AbortController();
      session.current = controller;
      const journal = new Journal(null, () =>
        warn("Draft protection unavailable. Save before closing."),
      );
      const available = () => {
        const { title, body, kind } = live.current;
        if (!title && !body && kind !== "file") return true;
        warn(
          "Earlier draft kept. Save this capture, then reopen to recover it.",
        );
        return false;
      };
      void journal.restore(controller.signal, available).then((draft) => {
        if (controller.signal.aborted) return;
        if (draft?.kind === "capture") {
          if (!available()) return;
          load(draft);
        } else if (live.current.title || live.current.body) {
          journal.change(() => text(live.current));
        }
        active.current = journal;
      });
    };
    start();
    window.addEventListener("capture-show", start);
    return () => {
      window.removeEventListener("capture-show", start);
      session.current?.abort();
      session.current = null;
      active.current?.dispose();
      active.current = null;
    };
  }, [warn]);
  const { id, title, body, kind } = input;
  useEffect(() => {
    active.current?.change(() => text({ id, title, body, kind }));
  }, [id, title, body, kind]);
  return async () => {
    session.current?.abort();
    session.current = null;
    const journal = active.current;
    active.current = null;
    await journal?.clear();
  };
}
function text({ id, title, body, kind }: Input): CaptureText | null {
  if (!title && !body) return null;
  return {
    kind: "capture",
    mode: kind === "file" ? "note" : kind,
    id,
    title,
    body,
  };
}
