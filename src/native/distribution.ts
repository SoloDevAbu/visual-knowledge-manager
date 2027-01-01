import { invoke } from "@tauri-apps/api/core";

export type Request =
  | {
      op:
        | "status"
        | "refresh"
        | "deactivate"
        | "check"
        | "download"
        | "cancel"
        | "progress";
    }
  | { op: "forget"; confirm: true }
  | { op: "install"; confirm: string }
  | { op: "activate"; code: string }
  | { op: "automatic"; enabled: boolean };
export type Status = {
  version: string;
  target: string;
  build: "mock" | "internal" | "commercial";
  state: string;
  expires?: number;
  automatic: boolean;
  last: number;
  outcome?: string;
  failedRestart?: boolean;
  available?: { version: string; notes: string; size: number; schema: number };
  ready: boolean;
};
export type Progress = { phase: string; total: number; received: number };
export function store<T = void>(request: Request) {
  return invoke<T>("distribution", { request: JSON.stringify(request) });
}
