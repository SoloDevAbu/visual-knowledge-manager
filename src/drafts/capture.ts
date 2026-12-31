import { useEffect, useRef, useEffectEvent } from "react";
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
  useEffect(() => {
    live.current = input;
  });
  useEffect(() => {
    if (!onDesktop) return;
    const controller = new AbortController();
    const journal = new Journal(null, () =>
      warn("Draft protection unavailable. Save before closing."),
    );
    void journal.restore(controller.signal).then((draft) => {
      if (controller.signal.aborted) return;
      const { title, body, kind } = live.current;
      if (draft?.kind === "capture") {
        // Do not overwrite input typed while the disk request was pending.
        if (title || body || kind === "file") return;
        load(draft);
      }
      active.current = journal;
      if (title || body) journal.change(() => text(live.current));
    });
    return () => {
      controller.abort();
      journal.dispose();
    };
  }, [warn]);
  const { id, title, body, kind } = input;
  useEffect(() => {
    active.current?.change(() => text({ id, title, body, kind }));
  }, [id, title, body, kind]);
  return active;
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
