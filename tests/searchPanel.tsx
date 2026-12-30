import { createRoot } from "react-dom/client";
import { UniversalSearch } from "../src/search/UniversalSearch";
import type { SearchPort } from "../src/search/model";
import { extract } from "../src/search/indexing";
import { previews } from "./previewFixture";
import "../src/style.css";

declare const requestFixture: <T>(data: object) => Promise<T>;
const port: SearchPort = {
  search: (w, query, offset) =>
    requestFixture({ op: "search", w, query, offset }),
  catalog: (w, offset) => requestFixture({ op: "catalog", w, offset }),
  change: (w, change) => requestFixture({ op: "change", w, change }),
  subscribe: () => () => {},
  async navigate(hit) {
    document.body.dataset.placement = hit.location.placement ?? "";
    return !!hit.location.placement;
  },
};
createRoot(document.getElementById("root")!).render(
  <div className="shell">
    <aside>
      <UniversalSearch workspace={"1".padStart(32, "0")} port={port} />
    </aside>
  </div>,
);
async function pdf() {
  const native: { invoke(cmd: string, args: object): Promise<unknown> } = {
    invoke: async (): Promise<unknown> => {
      throw Error();
    },
  };
  Object.assign(window, { __TAURI_INTERNALS__: native });
  previews({ pages: 20 });
  const { token, asset } = (await native.invoke("preview_begin", {
    id: "3".repeat(32),
  })) as { token: string; asset: Parameters<typeof extract>[0] };
  const bytes = (await native.invoke("preview_read", {
    token,
    offset: 0,
    length: asset.bytes,
  })) as ArrayBuffer;
  const body = await extract(
    asset,
    new Uint8Array(bytes),
    new AbortController().signal,
  );
  if (!body.includes("Lighthouse")) throw Error("Missing PDF text");
  document.body.dataset.pdf = "ok";
}
void pdf();
