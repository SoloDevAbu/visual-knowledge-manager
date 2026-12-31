import { DOMSerializer } from "prosemirror-model";
import { markdownFile, md, parseMarkdown } from "../editor/markdown";
import { schema, readDoc, serialize, safeURL } from "../editor/model";
import { plainText } from "../editor/blocks";
import type { Card } from "../canvas/geometry";

export type Format = "md" | "txt" | "html";
const utf8 = new TextEncoder();

// Resolve only files in the explicitly selected inventory. No path is ever
// handed to the OS. Markdown-it keeps code spans, escapes and fences literal.
export function relative(source: string, raw: string) {
  let path: string;
  try {
    path = decodeURIComponent(raw.split(/[?#]/, 1)[0]!);
  } catch {
    return;
  }
  if (
    !path ||
    path.startsWith("/") ||
    path.includes(":") ||
    path.includes("\\")
  )
    return;
  const parts = source.split("/").slice(0, -1);
  for (const word of path.split("/")) {
    if (word === ".." && !parts.pop()) return;
    if (word !== "." && word !== ".." && word) parts.push(word);
  }
  return parts.join("/").normalize("NFC");
}
md.inline.ruler.before("reference_id", "local_document", (s, silent) => {
  if (
    typeof s.env?.migration !== "function" ||
    !["[", "!"].includes(s.src[s.pos]!)
  )
    return false;
  const raw = s.src.slice(s.pos, s.pos + 2048);
  const match =
    /^!?\[((?:\\.|[^\]\\\n]){0,256})\]\((?:<([^>\n]+)>|([^()\s]+))\)/.exec(raw);
  if (!match) return false;
  const href = match[2] ?? match[3]!;
  const target = s.env.migration(href);
  if (!target) return false;
  const label = match[1]!.replace(/\\(.)/g, "$1").trim() || target.title;
  if (!silent) {
    const token = s.push("reference_id", "", 0);
    token.meta = { item: target.id, label };
  }
  s.pos += match[0].length;
  return true;
});
export function noteImport(
  source: string,
  path: string,
  title: string,
  files: ReadonlyMap<string, { id: string; title: string }>,
) {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (utf8.encode(text).length > 160 * 1024)
    throw Error("Split this file into smaller notes under 160 KiB.");
  const doc = /\.txt$/i.test(path)
    ? readDoc({ title, revision: 0, text })
    : parseMarkdown(text, {
        migration: (href: string) => {
          const key = relative(path, href);
          return key ? files.get(key) : undefined;
        },
      });
  const card = serialize(doc, title, 0);
  return { kind: "note" as const, document: card.document!, text: card.text };
}

// Reserve suffix room and compare names using a conservative cross-platform key.
export function filenames(
  rows: Iterable<{ id: string; title: string }>,
  format: Format,
) {
  const names = new Map<string, string>(),
    seen = new Map<string, number>();
  for (const { id, title } of rows) {
    let base = "";
    for (const c of title
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "-")) {
      if (utf8.encode(base + c).length > 84) break;
      base += c;
    }
    base = base.trim().replace(/^[. ]+|[. ]+$/g, "") || "Note";
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(base))
      base = "_" + base;
    const key = base.toLowerCase();
    let n = seen.get(key) ?? 0;
    let candidate = base;
    while (seen.has(candidate.toLowerCase())) candidate = base + "-" + ++n;
    seen.set(key, Math.max(n, 1));
    seen.set(candidate.toLowerCase(), 1);
    names.set(id, candidate + "." + format);
  }
  return names;
}

export function noteFile(
  card: Card,
  format: Format,
  links: ReadonlyMap<string, string>,
) {
  const doc = readDoc(card);
  if (format === "txt") return plainText(doc);
  if (format === "md") return markdownFile(doc, links);
  const body = document.createElement("article");
  const heading = document.createElement("h1");
  heading.textContent = card.title;
  body.append(
    heading,
    DOMSerializer.fromSchema(schema).serializeFragment(doc.content),
  );
  for (const t of body.querySelectorAll("button"))
    t.replaceWith(t.getAttribute("aria-checked") === "true" ? "☑ " : "☐ ");
  for (const a of body.querySelectorAll("a")) {
    if (!safeURL(a.getAttribute("href") ?? "")) a.replaceWith(...a.childNodes);
    else a.removeAttribute("tabindex");
  }
  for (const s of body.querySelectorAll<HTMLElement>("[data-note]")) {
    const path = links.get(s.dataset.note!);
    if (!path || s.closest("a")) {
      s.replaceWith(s.textContent ?? "");
      continue;
    }
    const a = document.createElement("a");
    a.href = "./" + encodeURIComponent(path);
    a.textContent = s.textContent;
    s.replaceWith(a);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><meta name="referrer" content="no-referrer"><title>${heading.innerHTML}</title><style>
 body{margin:4em auto;max-width:48em;padding:0 1em;font:17px/1.6 system-ui;color:#203139}article{overflow-wrap:anywhere}p,pre{white-space:pre-wrap}li>div{display:inline-block;vertical-align:top}li p{margin:0}table{border-collapse:collapse}th,td{border:1px solid #789;padding:.5em}blockquote{border-inline-start:3px solid #789;padding-inline-start:1em}[data-align=center]{text-align:center}[data-align=right]{text-align:right}[data-align=justify]{text-align:justify}[data-tone=jade]{color:#087253}[data-tone=blue]{color:#1256b3}[data-tone=violet]{color:#723693}[data-tone=rose]{color:#af305c}[data-tone=amber]{color:#845803}
 </style></head><body>${body.outerHTML}</body></html>`;
}
