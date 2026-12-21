import { request } from "../native/initialize";
import type { Change, Kind, Page, Preferences, StorageCode } from "./contracts";

// Generate before submitting a batch so related inserts can share IDs.
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const storage = {
  preferences: () => request("preferences", {}),
  save: (preferences: Preferences) => request("save", { preferences }),
  reset: (expected: number) => request("reset", { expected }),
  get: (kind: Kind, id: string) => request("get", { kind, id }),
  page: (page: Page) => request("page", { page }),
  apply: (changes: Change[]) => request("apply", { changes }),
  diagnose: () => request("diagnose", {}),
  cancel: () => request("cancel", {}),
};

const guidance: Record<StorageCode, string> = {
  invalid: "Check the supplied values.",
  missing: "Refresh to see current records.",
  conflict: "Changes were made elsewhere. Reload before editing.",
  referenced: "Check linked records before editing.",
  busy: "Storage is busy. Close other instances and retry.",
  permission: "Check access to the application data folder.",
  disk: "Check free space and disk health before retrying.",
  damaged: "Preserve the database and its journal files. Contact support.",
  newer: "Open this data with a newer application version.",
  migration:
    "Upgrade failed. Preserve the database and backup and contact support.",
  backup: "Could not back up. Check disk space and folder permissions.",
  cancelled: "Operation cancelled.",
  worker: "Restart the application and retry.",
  denied: "Use the main application window.",
};
export function storageMessage(error: unknown) {
  return typeof error === "string" && Object.hasOwn(guidance, error)
    ? guidance[error as StorageCode]
    : "Restart the application and retry.";
}
