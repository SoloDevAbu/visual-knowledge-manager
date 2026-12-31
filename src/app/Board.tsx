import { useEffect, useState } from "react";
import type { BoardRef } from "../data/contracts";

export function Board(props: BoardRef) {
  const [view, setView] = useState<typeof import("./BoardView")>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    let live = true;
    void import("./BoardView").then(
      (m) => {
        if (live) setView(m);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [failed]);
  if (view) return <view.Board {...props} />;
  return (
    <div role="region" aria-label="Board workspace">
      {failed ? (
        <div role="alert">
          Canvas unavailable.{" "}
          <button onClick={() => setFailed(false)}>Reload view</button>
        </div>
      ) : (
        "Opening canvas…"
      )}
    </div>
  );
}
