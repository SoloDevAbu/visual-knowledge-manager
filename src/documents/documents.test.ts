import { expect, it, vi } from "vitest";
import {
  bookmarks,
  organize,
  migrate,
  inspect,
  exportNotes,
} from "./migration";
import { filenames, noteFile, noteImport, relative } from "./conversion";
import { parseMarkdown } from "../editor/markdown";
import { serialize } from "../editor/model";

const api = vi.hoisted(() => ({
  add: vi.fn(),
  probe: vi.fn(),
  read: vi.fn(),
  listSources: vi.fn(),
  readSource: vi.fn(),
  importAsset: vi.fn(),
  startFolder: vi.fn(),
  cancelOutput: vi.fn(),
  writeDocument: vi.fn(),
  finishOutput: vi.fn(),
}));
vi.mock("../native/documents", () => ({ documents: () => api }));
vi.mock("../native/transfer", () => api);
const id = "1234567890abcdef".repeat(2);
it("keeps Unicode, tables, tasks, fences and relative references between exported notes", () => {
  const source =
    "# 水 🌊\n\n- [x] Fish\n\n| Species | Habitat |\n|---|---|\n| Cod | Sea |\n\n```rust\nfn swim() {}\n```\n\n[Journal](../Journal%20%E6%B0%B4.md)";
  const files = new Map([["Journal 水.md", { id, title: "Journal 水" }]]);
  const note = noteImport(source, "Trips/Day.md", "Day", files);
  expect(note.text).toContain("[x] Fish");
  expect(note.text).toContain("[[Journal]]");
  const md = noteFile(
    { ...note, title: "Day", revision: 1 },
    "md",
    new Map([[id, "Journal 水.md"]]),
  );
  expect(md).toContain("[Journal](Journal%20%E6%B0%B4.md)");
  expect(md).not.toContain(id);
  expect(noteImport(md, "Day.md", "Day", files).document).toEqual(
    note.document,
  );
  expect(noteImport("🦈\r\n魚", "海.txt", "海", files).text).toBe("🦈\n魚");
  expect(() =>
    noteImport("🐳".repeat(46_000), "bulk.md", "Bulk", files),
  ).toThrow(/160 KiB/);
});
it("only resolves selected local links and treats imported internal IDs as plain text", () => {
  expect(relative("folder/doc.md", "../../outside.txt")).toBeUndefined();
  expect(relative("folder/doc.md", "%2fsecret.pdf")).toBeUndefined();
  expect(relative("folder/doc.md", "C:%5Cdocs")).toBeUndefined();
  expect(relative("folder/doc.md", "doc%20file.pdf")).toBe(
    "folder/doc file.pdf",
  );
  const note = noteImport(
    "![Image](paper.pdf) `[Image](paper.pdf)` [[Hostile|" + id + "]]",
    "Day.md",
    "Day",
    new Map([["paper.pdf", { id, title: "File" }]]),
  );
  expect(
    JSON.stringify(note.document).match(/"type":"reference"/g),
  ).toHaveLength(1);
  expect(note.text).toContain("[[Image]]");
  expect(note.text).toContain("[[Hostile|");
});
it("emits inert HTML with local relative navigation, safe links and checked task labels", () => {
  const doc = parseMarkdown(
    "## 海\n\n- [x] Done\n\n[Web](https://example.org) [[Field|" +
      id +
      "]]\n\n<script>bad()</script><img src=x onerror=bad()>",
  );
  const card = serialize(doc, "</title><script>alert(1)</script>", 1);
  const source = noteFile(card, "html", new Map([[id, "Field notes.html"]]));
  const html = new DOMParser().parseFromString(source, "text/html");
  expect(
    html.querySelector(
      "script,button,img,iframe,form,base,link,[onerror],[data-note]",
    ),
  ).toBeNull();
  expect(
    html.querySelector("meta[http-equiv]")?.getAttribute("content"),
  ).toContain("default-src 'none'");
  expect(html.querySelector("h1")?.textContent).toBe(card.title);
  expect(html.querySelector("h2")?.textContent).toBe("海");
  expect(html.querySelector("li")?.textContent).toContain("☑");
  expect(
    Array.from(html.querySelectorAll("a"), (a) => a.getAttribute("href")),
  ).toEqual(["https://example.org/", "./Field%20notes.html"]);
  expect(source).not.toContain(id);
});
it("allocates safe distinct filenames with portable Unicode and case collision handling", () => {
  const rows = [
    "..",
    "A",
    "a",
    "a-2",
    "CON",
    "a",
    "café",
    "cafe\u0301",
    "a/b\\c:",
    "🌊".repeat(100),
  ].map((title, i) => ({ id: String(i), title }));
  const names = Array.from(filenames(rows, "md").values());
  expect(names.slice(0, 8)).toEqual([
    "Note.md",
    "A.md",
    "a-2.md",
    "a-2-2.md",
    "_CON.md",
    "a-3.md",
    "café.md",
    "café-2.md",
  ]);
  expect(names[8]).toBe("a-b-c-.md");
  expect(new TextEncoder().encode(names[9]).length).toBeLessThanOrEqual(88);
});
it("migrates nested browser folders while filtering credentialed, unsafe and remote embedded content", () => {
  const raw =
    '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>Research</H3><DL><p><DT><H3>Tides</H3><DL><p><DT><A ICON="https://example.org/icon" HREF="https://example.org/page?q=1&amp;t=2">Morning</A><DT><A HREF="javascript:alert(1)">Bad</A><DT><A HREF="https://u:p@example.org/">Private</A><img src="https://example.org/img"></DL><p></DL><p></DL>';
  const { rows, skipped } = bookmarks(raw, "Backup/Bookmarks.html", 1);
  expect(skipped).toBe(2);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    url: "https://example.org/page?q=1&t=2",
    folders: ["Backup", "Research", "Tides"],
    title: "Morning",
  });
  const next = organize();
  const first = next(rows[0]!.folders);
  const second = next(rows[0]!.folders);
  expect(second.destination).toEqual(first.destination);
  expect(second.index).toBe(1);
  expect(organize(id)(rows[0]!.folders).destination).toEqual({
    kind: "existing",
    board: id,
  });
});
it("previews conflicts without writes and can stop mid-batch", async () => {
  api.listSources.mockResolvedValue([
    { path: "A.md", index: 0, size: 9 },
    { path: "folder/A.md", index: 1, size: 4 },
    { path: "C.txt", index: 2, size: 2 },
  ]);
  api.probe.mockResolvedValue([null, null, null]);
  const stop = new AbortController();
  const plan = await inspect(
    { token: "s", count: 3, skipped: 0 },
    id,
    stop.signal,
    vi.fn(),
  );
  expect(plan.rows[1]!.duplicate).toBe(plan.rows[0]!.id);
  expect(api.add).not.toHaveBeenCalled();
  api.readSource.mockResolvedValue("Welcome");
  api.add.mockImplementationOnce(() => stop.abort());
  const result = await migrate(plan, id, undefined, true, stop.signal, vi.fn());
  expect(result).toEqual({ saved: 1, skipped: 2, cancelled: true, issues: [] });
});
it("aborts the entire staged output on a failed note write", async () => {
  api.startFolder.mockResolvedValue("out");
  api.read.mockResolvedValue({ title: "Day", text: "🐟", revision: 1 });
  api.writeDocument.mockRejectedValue("disk");
  await expect(
    exportNotes(
      id,
      [{ title: "Day", id, revision: 1 }],
      "txt",
      new AbortController().signal,
      vi.fn(),
    ),
  ).rejects.toBe("disk");
  expect(api.cancelOutput).toHaveBeenCalledWith("out");
  expect(api.finishOutput).not.toHaveBeenCalled();
});
