import { Schema, type Node as Doc, type NodeSpec } from "prosemirror-model";
import DOMPurify from "dompurify";
import type { Card, DocumentJSON } from "../canvas/geometry";

export const tones = ["jade", "blue", "violet", "rose", "amber"];
export const alignments = ["left", "center", "right", "justify"];
export function safeURL(raw: string) {
  try {
    if (!/^https?:\/\/[^/?#]+/i.test(raw) || /[\s\\<>"]/.test(raw)) return;
    const url = new URL(raw);
    if (!url.username && !url.password && url.href.length <= 2048)
      return url.href;
  } catch {
    return;
  }
}
export function sanitize(html: string) {
  if (html.length > 512 * 1024) throw Error("Paste a smaller selection.");
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "p",
      "div",
      "br",
      "h1",
      "h2",
      "h3",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "strike",
      "del",
      "code",
      "blockquote",
      "ol",
      "ul",
      "li",
      "a",
      "mark",
      "span",
    ],
    ALLOWED_ATTR: ["href", "data-tone", "data-align"],
    ADD_URI_SAFE_ATTR: ["data-tone", "data-align"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  });
}
function block(heading: boolean): NodeSpec {
  return {
    content: "text*",
    group: "block",
    attrs: heading
      ? { align: { default: "left" }, level: { default: 1 } }
      : { align: { default: "left" } },
    parseDOM: (heading ? ["h1", "h2", "h3"] : ["p"]).map((tag, i) => ({
      tag,
      getAttrs(el: HTMLElement) {
        const a = el.dataset.align ?? "left";
        return { level: i + 1, align: alignments.includes(a) ? a : "left" };
      },
    })),
    toDOM: (n) => [
      heading ? "h" + n.attrs.level : "p",
      { "data-align": n.attrs.align },
      0,
    ],
  };
}
export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: block(false),
    heading: block(true),
    blockquote: {
      group: "block",
      content: "block+",
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0],
    },
    bullet_list: {
      group: "block",
      content: "list_item+",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", 0],
    },
    ordered_list: {
      group: "block",
      content: "list_item+",
      parseDOM: [{ tag: "ol" }],
      toDOM: () => ["ol", 0],
    },
    list_item: {
      content: "paragraph block*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },
    text: { group: "inline" },
  },
  marks: {
    strong: {
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM: () => ["strong", 0],
    },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
    underline: { parseDOM: [{ tag: "u" }], toDOM: () => ["u", 0] },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "strike" }, { tag: "del" }],
      toDOM: () => ["s", 0],
    },
    code: { code: true, parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
    highlight: { parseDOM: [{ tag: "mark" }], toDOM: () => ["mark", 0] },
    color: {
      attrs: { tone: {} },
      parseDOM: [
        {
          tag: "span[data-tone]",
          getAttrs(el) {
            const tone = el.dataset.tone!;
            return tones.includes(tone) ? { tone } : false;
          },
        },
      ],
      toDOM: (m) => ["span", { "data-tone": m.attrs.tone }, 0],
    },
    link: {
      inclusive: false,
      attrs: { href: {} },
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs(el) {
            const href = safeURL(el.getAttribute("href")!);
            return href ? { href } : false;
          },
        },
      ],
      toDOM: (m) => [
        "a",
        {
          href: safeURL(m.attrs.href) ?? "",
          rel: "noopener noreferrer",
          tabindex: "-1",
        },
        0,
      ],
    },
  },
});
export function readDoc(card?: Card) {
  if (card?.rich && !card.document)
    throw Error("The full note could not be loaded.");
  const doc = card?.document
    ? schema.nodeFromJSON(card.document)
    : schema.node(
        "doc",
        null,
        (card?.text ?? "")
          .split("\n")
          .map((s) =>
            schema.node("paragraph", null, s ? schema.text(s) : undefined),
          ),
      );
  doc.check();
  return doc;
}
const size = (s: string) => new TextEncoder().encode(s).length;
export function serialize(doc: Doc, title: string, revision: number): Card {
  title = title.trim() || "Untitled";
  if (size(title) > 256) throw Error("Shorten the title to 256 UTF-8 bytes.");
  const lines: string[] = [];
  doc.descendants((n) => {
    if (n.isTextblock) lines.push(n.textContent);
  });
  const document: DocumentJSON = doc.toJSON();
  if (size(JSON.stringify(document)) > 160 * 1024)
    throw Error(
      "Note exceeds 160 KiB. Shorten it or copy text out before closing.",
    );
  const text = Array.from(lines.join("\n").slice(0, 640))
    .slice(0, 320)
    .join("");
  return { rich: true, document, title, text, revision };
}
