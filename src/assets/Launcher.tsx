import { lazy, Suspense, useEffect, useState } from "react";
import { active, type Launch } from "./bridge";
import { files } from "../native/files";
const Panel = lazy(() => import("./AssetPanel"));
export function Launcher({ workspace }: { workspace: string }) {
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
    window.addEventListener("vkm-drop", handle);
    window.addEventListener("vkm-files", handle);
    return () => {
      window.removeEventListener("vkm-drop", handle);
      window.removeEventListener("vkm-files", handle);
    };
  }, [workspace]);
  return request ? (
    <Suspense>
      <Panel workspace={workspace} request={request} />
    </Suspense>
  ) : null;
}
