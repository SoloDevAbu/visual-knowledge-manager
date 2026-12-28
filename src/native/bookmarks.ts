import { invoke, isTauri } from "@tauri-apps/api/core";
export type Badge = {
  domain: string;
  status: string;
  image: string | null;
  icon: string | null;
  revision: number;
};
export type Entry = Badge & {
  id: string;
  url: string;
  title: string;
  description: string;
  customTitle: string | null;
  customDescription: string | null;
  favorite: boolean;
  placed: boolean;
  site: string | null;
  canonical: string | null;
  created: number;
  accessed: number;
  attempted: number | null;
  fetched: number | null;
};
export type Cursor = [string, string];
export type Form = {
  url: string;
  title: string;
  description: string;
  favorite: boolean;
  independent: boolean;
};
type Ref = Pick<Entry, "id" | "revision">;
type Ops = {
  privacy: [object, boolean | null];
  consent: [{ automatic: boolean }, null];
  list: [
    { query: { sort: string; search: string; filter: string; after?: Cursor } },
    Entry[],
  ];
  save: [
    Ref & { form: Form },
    (
      | { entry: Entry; changed: boolean; automatic: boolean | null }
      | { duplicate: Entry }
    ),
  ];
  remove: [Ref, null];
  refresh: [Ref & { automatic: boolean }, Entry];
  get: [{ id: string }, Entry];
  open: [Ref, Entry];
  cancel: [{ id: string }, null];
};
export function links(workspace: string) {
  return <K extends keyof Ops>(op: K, args: Ops[K][0]): Promise<Ops[K][1]> => {
    if (!isTauri()) return Promise.reject("desktop");
    return invoke("bookmarks", {
      workspace,
      request: JSON.stringify({ op, ...args }),
    });
  };
}
export function pixels(
  workspace: string,
  id: string,
  key: string,
  icon: boolean,
) {
  return invoke<ArrayBuffer>("bookmark_pixels", { workspace, id, key, icon });
}
