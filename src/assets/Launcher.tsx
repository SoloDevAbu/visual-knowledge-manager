import { lazy, Suspense, useEffect, useState } from "react";
import { active, type Launch } from "./bridge";
import { files } from "../native/files";
import type { Intent } from "../bookmarks/bridge";
const Links = lazy(() => import("../bookmarks/Bookmarks"));
const Panel = lazy(() => import("./AssetPanel"));
export function Launcher({ workspace }: { workspace: string }) {
  const [intent, show] = useState<Intent>();
  const [request, set] = useState<Launch>();
  useEffect(() => {
    function handle(e: Event) {
      const d = (e as CustomEvent<Launch & { x: number; y: number }>).detail;
      const drop = e.type === "vkm-drop";
      const port =
        active?.data.target.workspace === workspace ? active : undefined;
      const point = drop
        ? { x: d.x / devicePixelRatio, y: d.y / devicePixelRatio }
        : undefined;
      const at = point && document.elementFromPoint(point.x, point.y);
      if (
        !workspace ||
        document.querySelector("dialog[open]") ||
        (drop && (!at?.closest(".surface") || !port?.ready()))
      ) {
        if (d.batch) void files(workspace).cancel(d.batch.ticket);
        return;
      }
      set({
        ...d,
        kind: drop ? "drop" : d.kind,
        owner: port?.signal,
        point: port?.position(point),
      });
    }
    const open = (e: Event) => {
      if (!document.querySelector("dialog[open]"))
        show((e as CustomEvent<Intent>).detail);
    };
    window.addEventListener("vkm-links", open);
    window.addEventListener("vkm-drop", handle);
    window.addEventListener("vkm-files", handle);
    return () => {
      window.removeEventListener("vkm-links", open);
      window.removeEventListener("vkm-drop", handle);
      window.removeEventListener("vkm-files", handle);
    };
  }, [workspace]);
  if (intent)
    return (
      <Suspense>
        <Links
          workspace={workspace}
          intent={intent}
          close={() => show(undefined)}
        />
      </Suspense>
    );
  return request ? (
    <Suspense>
      <Panel workspace={workspace} request={request} />
    </Suspense>
  ) : null;
}
