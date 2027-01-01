import { invoke, isTauri } from "@tauri-apps/api/core";
import type { BoardRef } from "../data/contracts";
import type { Card } from "../canvas/geometry";

export type NoteTarget = BoardRef & { item?: string };
export type CaptureText = {
  kind: "capture";
  id: string;
  mode: "note" | "text" | "bookmark";
  title: string;
  body: string;
};
export type NoteText = Pick<
  Card,
  "title" | "revision" | "document" | "text"
> & { kind: "rich" };
export type Checkpoint = CaptureText | NoteText;
export type Slot = NoteTarget | null;

type Command =
  | { op: "read" }
  | { op: "write"; expected: number[] | null; draft: Checkpoint }
  | { op: "clear"; expected: number[] };
export async function checkpoint<T>(target: Slot, command: Command) {
  const request = JSON.stringify({ ...command, target });
  if (new TextEncoder().encode(request).length > 262144) throw new RangeError();
  return invoke<T>("draft_checkpoint", { request });
}
export const onDesktop = isTauri();
