import { invoke, isTauri } from "@tauri-apps/api/core";

export type Card = [number, number, number, number, number, ...string[]];
export type Page = {
  rows: { id: string; name: string; cards: Card[] }[];
  more: boolean;
};
type Mutation =
  | { op: "apply"; name: string; id?: string; builtin?: number; board?: string }
  | { op: "rename" | "duplicate"; id: string; name: string }
  | { op: "delete"; id: string }
  | { op: "save"; board: string; name: string };

export const desktopTemplates = isTauri();

export function listTemplates(
  workspace: string,
  filter: string,
  offset: number,
) {
  if (!desktopTemplates)
    return Promise.resolve<Page>({ rows: [], more: false });
  return invoke<Page>("templates", {
    workspace,
    request: JSON.stringify({ op: "list", filter, offset }),
  });
}
export function changeTemplate(workspace: string, command: Mutation) {
  return invoke<{ board?: string } | null>("templates", {
    workspace,
    request: JSON.stringify(command),
  });
}
