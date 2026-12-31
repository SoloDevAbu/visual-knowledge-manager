import { newId, storageMessage } from "../data/storage";
import {
  documents,
  type Name,
  type Destination,
  type Note,
  type Payload,
} from "../native/documents";
import {
  cancelOutput,
  finishOutput,
  listSources,
  readSource,
  importAsset,
  startFolder,
  writeDocument,
} from "../native/transfer";
import type { Format } from "./conversion";

export type Entry = Name & {
  path: string;
  folders: string[];
  kind: "note" | "bookmark" | "file";
  index: number;
  url?: string;
  duplicate?: string;
};
export type Plan = {
  token: string;
  rows: Entry[];
  skipped: number;
  issues: string[];
};
export type Progress = (message: string, done: number, total: number) => void;
export type Input = { token: string; count: number; skipped: number };
const limit = 10000;
const encoding = new TextEncoder();
function title(raw: string) {
  const value = raw.replace(/[\p{Cc}]/gu, " ").trim();
  if (!value || encoding.encode(value).length > 256)
    throw Error("Use a title of 1–256 UTF-8 bytes.");
  return value;
}
export function problem(e: unknown) {
  if (e instanceof TypeError) return "Check the file and its UTF-8 encoding.";
  if (e instanceof Error) return e.message;
  return storageMessage(e);
}

export function bookmarks(html: string, path: string, index: number) {
  if (!/<dl\b/i.test(html))
    throw Error("Choose a standard browser bookmark HTML export.");
  // Template contents live in an inert owner document. Keep them detached.
  // Read only title text and the raw href, never icon, base or script URLs.
  const template = document.createElement("template");
  template.innerHTML = html;
  const rows: Entry[] = [];
  let skipped = 0;
  const base = path.split("/").slice(0, -1);
  const names = new Map<Element, string>();
  for (const el of template.content.querySelectorAll("dl, a[href]")) {
    if (el.localName === "dl") {
      let prior = el.previousElementSibling;
      while (prior?.localName === "p") prior = prior.previousElementSibling;
      if (prior?.localName === "h3")
        names.set(el, title(prior.textContent ?? ""));
      continue;
    }
    if (!el.closest("dl")) continue;
    try {
      const url = el.getAttribute("href")!;
      if (
        !/^https?:\/\/[^/\\?#]+/i.test(url) ||
        /[\s\\\p{Cc}]/u.test(url) ||
        url.length > 4096 ||
        url.split("://")[1]?.split(/[/?#]/)[0]?.includes("@")
      )
        throw Error();
      const parsed = new URL(url);
      if (parsed.username || parsed.password || parsed.href.length > 4096)
        throw Error();
      const folders: string[] = [];
      for (let node = el.parentElement; node; node = node.parentElement) {
        const name = names.get(node);
        if (name) folders.unshift(name);
        if (folders.length > 31) throw Error();
      }
      rows.push({
        kind: "bookmark",
        path,
        id: newId(),
        index,
        folders: [...base, ...folders],
        title: title(el.textContent?.trim() || parsed.hostname),
        url,
      });
    } catch {
      skipped++;
    }
    if (rows.length > limit)
      throw Error("Split bookmark files at 10,000 entries.");
  }
  return { rows, skipped };
}

export async function inspect(
  input: Input,
  workspace: string,
  signal: AbortSignal,
  progress: Progress,
) {
  const { token, count } = input;
  const plan: Plan = { token, rows: [], skipped: input.skipped, issues: [] };
  for (let offset = 0; offset < count;) {
    signal.throwIfAborted();
    const page = await listSources(token, offset);
    if (!page.length) throw Error("Selection expired. Choose the files again.");
    for (const { path, index, size } of page) {
      signal.throwIfAborted();
      try {
        const folders = path.split("/"),
          file = folders.pop()!;
        if (/\.html?$/i.test(file)) {
          const entries = bookmarks(
            await readSource(token, index),
            path,
            index,
          );
          plan.rows.push(...entries.rows);
          plan.skipped += entries.skipped;
          if (!entries.rows.length && !entries.skipped)
            plan.issues.push(path + " · No bookmarks found.");
        } else {
          const note = /\.(md|markdown|txt)$/i.test(file);
          if (note && size > 160 * 1024)
            throw Error("Split this note at 160 KiB.");
          plan.rows.push({
            path,
            index,
            folders: folders.map(title),
            kind: note ? "note" : "file",
            id: newId(),
            title: title(note ? file.replace(/\.[^.]+$/, "") : file),
          });
        }
      } catch (e) {
        plan.issues.push(path + " · " + problem(e));
      }
      if (plan.rows.length > limit)
        throw Error("Choose at most 10,000 records.");
    }
    offset += page.length;
    progress("Reading inventory", offset, count);
  }
  const check = plan.rows.filter((e) => e.kind !== "file");
  const known = new Map<string, string>();
  for (let i = 0; i < check.length; i += 48) {
    signal.throwIfAborted();
    const batch = check.slice(i, i + 48);
    const matches = await documents(workspace).probe(
      batch.map(({ title, url }) => ({ title, url })),
    );
    batch.forEach((e, j) => {
      const key = e.url
        ? "url:" + new URL(e.url).href
        : "note:" + e.title.toLowerCase();
      e.duplicate = matches[j] ?? known.get(key);
      known.set(key, e.duplicate ?? e.id);
    });
    progress(
      "Checking conflicts",
      Math.min(i + 48, check.length),
      check.length,
    );
  }
  return plan;
}

export function organize(board?: string) {
  const folders = new Map<string, Name>();
  const boards = new Map<string, Name>();
  const counts = new Map<string, number>();
  function get(names: Map<string, Name>, key: string, title: string) {
    const record = names.get(key) ?? { id: newId(), title };
    names.set(key, record);
    return record;
  }
  return (dirs: string[]) => {
    const key = board ?? JSON.stringify(dirs);
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    const destination: Destination = board
      ? { kind: "existing", board }
      : {
          kind: "tree",
          folders: dirs.map((title, i) =>
            get(folders, JSON.stringify(dirs.slice(0, i + 1)), title),
          ),
          board: get(boards, key, dirs.at(-1) ?? "Imported"),
        };
    return { index, destination };
  };
}

export async function migrate(
  plan: Plan,
  workspace: string,
  board: string | undefined,
  skip: boolean,
  signal: AbortSignal,
  progress: Progress,
) {
  const { token, rows } = plan;
  const issues = [...plan.issues];
  const catalog = new Map<string, Name>();
  const repeated = new Set<string>();
  for (const entry of rows) {
    if (entry.kind === "bookmark") continue;
    const key = entry.path.normalize("NFC");
    if (catalog.has(key)) repeated.add(key);
    catalog.set(key, {
      title: entry.title,
      id: skip && entry.duplicate ? entry.duplicate : entry.id,
    });
  }
  for (const key of repeated) catalog.delete(key);
  let saved = 0,
    skipped = plan.skipped,
    processed = 0;
  const destination = organize(board);
  // Resolve attachments first. Broken or omitted targets retain their label.
  for (const e of rows
    .slice()
    .sort((a, b) => Number(a.kind === "note") - Number(b.kind === "note"))) {
    if (signal.aborted) break;
    progress("Importing " + e.title, ++processed, rows.length);
    if (skip && e.duplicate) {
      skipped++;
      continue;
    }
    try {
      let payload: Payload;
      if (e.kind === "note") {
        const { noteImport } = await import("./conversion");
        payload = noteImport(
          await readSource(token, e.index),
          e.path,
          e.title,
          catalog,
        );
      } else if (e.kind === "bookmark")
        payload = { kind: "bookmark", url: e.url! };
      else
        payload = {
          kind: "file",
          asset: (await importAsset(token, e.index, workspace)).id,
        };
      if (signal.aborted) break;
      const target = destination(e.folders);
      await documents(workspace).add(
        target.destination,
        { id: e.id, title: e.title },
        target.index,
        payload,
      );
      saved++;
    } catch (e1) {
      if (signal.aborted) break;
      catalog.delete(e.path.normalize("NFC"));
      issues.push(e.path + " · " + problem(e1));
    }
  }
  return {
    saved,
    skipped: skipped + rows.length - processed,
    issues,
    cancelled: signal.aborted,
  };
}

export async function exportNotes(
  workspace: string,
  notes: Note[],
  format: Format,
  signal: AbortSignal,
  progress: Progress,
) {
  const { filenames, noteFile } = await import("./conversion");
  const names = filenames(notes, format);
  signal.throwIfAborted();
  const token = await startFolder();
  try {
    for (const [i, n] of notes.entries()) {
      signal.throwIfAborted();
      progress("Exporting " + n.title, i + 1, notes.length);
      const card = await documents(workspace).read(n);
      signal.throwIfAborted();
      await writeDocument(
        token,
        names.get(n.id)!,
        noteFile(card, format, names),
      );
    }
    signal.throwIfAborted();
    await finishOutput(token);
  } catch (e) {
    await cancelOutput(token);
    throw e;
  }
}
