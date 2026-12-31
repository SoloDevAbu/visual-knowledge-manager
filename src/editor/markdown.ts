import MarkdownIt from "markdown-it";
import {
  MarkdownParser,
  MarkdownSerializer,
  defaultMarkdownParser,
  defaultMarkdownSerializer,
} from "prosemirror-markdown";
import type { Node as Doc } from "prosemirror-model";
import { schema, safeURL } from "./model";
import { language, dimensions, validateTree } from "./blocks";

export const md = new MarkdownIt("commonmark", {
  html: false,
  linkify: false,
  maxNesting: 48,
})
  .enable(["strikethrough", "table"])
  .disable(["image", "reference"]);
md.validateLink = (href) => !!safeURL(href);
md.inline.ruler.before("link", "reference_id", (s, silent) => {
  if (s.env?.migration || !s.src.startsWith("[[", s.pos)) return false;
  const m = /^\[\[([^\]\n]{1,768})\|([a-f0-9]{32})\]\]/.exec(
    s.src.slice(s.pos, s.pos + 810),
  );
  if (!m) return false;
  if (!silent) {
    const token = s.push("reference_id", "", 0);
    token.meta = { item: m[2], label: decodeURIComponent(m[1]!) };
  }
  s.pos += m[0].length;
  return true;
});
// Normalize task markers and GFM cell tokens to the editor's paragraph model.
md.core.ruler.after("inline", "blocks", (s) => {
  const out: typeof s.tokens = [];
  const lines = s.src.split("\n");
  let rows = 0,
    cols = 0;
  for (const [i, t] of s.tokens.entries()) {
    if (t.type === "ordered_list_open" && t.attrGet("start") !== null)
      throw Error("Start numbered lists at 1 before converting.");
    if (
      t.children?.some(
        (child) =>
          child.type === "link_open" && child.attrGet("title") !== null,
      )
    )
      throw Error("Move link titles into the link text before converting.");
    if (t.type === "list_item_open") {
      const first = s.tokens[i + 2]?.children?.[0];
      const m =
        first?.type === "text" && /^\[([ xX])\](?: |$)/.exec(first.content);
      if (m && first) {
        t.meta = { checked: m[1] !== " " };
        first.content = first.content.slice(m[0].length);
      }
    }
    if (t.type === "heading_open" && Number(t.tag.slice(1)) > 3)
      throw Error("Use headings H1 to H3.");
    if (t.type === "fence" && t.info && !/^[\w+#.-]{1,32}$/.test(t.info.trim()))
      throw Error("Use a single language name for a code fence.");
    // markdown-it pads short rows and drops surplus cells. Reject
    // ambiguous imports instead of committing a partial table.
    if (t.type === "table_open" && t.map) {
      const sizes = lines.slice(t.map[0], t.map[1]).map(
        (line) =>
          line
            .trim()
            .replace(/^\|/, "")
            .replace(/(?<!\\)\|$/, "")
            .split(/(?<!\\)\|/).length,
      );
      if (sizes.some((size) => size !== sizes[0]))
        throw Error("Use the same number of cells in each Markdown row.");
      rows = 0;
    }
    if (t.type === "tr_open") {
      cols = 0;
      rows++;
    }
    if (t.type === "td_open" || t.type === "th_open") {
      dimensions(rows, ++cols);
      out.push(t, new s.Token("paragraph_open", "p", 1));
      continue;
    }
    if (t.type === "td_close" || t.type === "th_close")
      out.push(new s.Token("paragraph_close", "p", -1));
    for (const c of t.children ?? [])
      if (c.type === "hardbreak") {
        c.type = "text";
        c.content = "\n";
      }
    out.push(t);
  }
  s.tokens = out;
});
const specs = { ...defaultMarkdownParser.tokens };
delete specs.image;
delete specs.hardbreak;
const parser = new MarkdownParser(schema, md, {
  ...specs,
  s: { mark: "strike" },
  reference_id: { node: "reference", getAttrs: (t) => t.meta },
  list_item: {
    block: "list_item",
    getAttrs: (t) => ({ checked: t.meta?.checked ?? null }),
  },
  fence: {
    block: "code_block",
    noCloseToken: true,
    getAttrs: (t) => ({ language: language(t.info.trim()) }),
  },
  link: {
    mark: "link",
    getAttrs: (t) => ({ href: safeURL(String(t.attrGet("href"))) }),
  },
  table: { block: "table" },
  tr: { block: "table_row" },
  thead: { ignore: true },
  tbody: { ignore: true },
  th: {
    block: "table_header",
    getAttrs: (t) => ({
      align: String(t.attrGet("style")).split(":")[1] ?? "left",
    }),
  },
  td: {
    block: "table_cell",
    getAttrs: (t) => ({
      align: String(t.attrGet("style")).split(":")[1] ?? "left",
    }),
  },
});
const blank = { open: "", close: "" };
const writer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    list_item(s, n) {
      if (n.attrs.checked != null) s.write(n.attrs.checked ? "[x] " : "[ ] ");
      s.renderContent(n);
    },
    code_block(s, n) {
      const fence = "`".repeat(
        Math.max(
          3,
          ...Array.from(
            n.textContent.matchAll(/`{3,}/g),
            (m) => m[0].length + 1,
          ),
        ),
      );
      s.write(
        fence + (n.attrs.language === "plain" ? "" : n.attrs.language) + "\n",
      );
      s.text(n.textContent, false);
      s.write("\n");
      s.write(fence);
      s.closeBlock(n);
    },
    reference(s, n) {
      const links = (s.options as { links?: ReadonlyMap<string, string> })
        .links;
      if (links) {
        const file = links.get(n.attrs.item);
        if (file) s.write("[");
        s.text(n.attrs.label);
        if (file)
          s.write(
            "](" +
              encodeURIComponent(file)
                .replaceAll("(", "%28")
                .replaceAll(")", "%29") +
              ")",
          );
        return;
      }

      s.write(
        "[[" + encodeURIComponent(n.attrs.label) + "|" + n.attrs.item + "]]",
      );
    },
    table(s, n) {
      // Flatten merged cells only in the simplified export. Keep the
      // original grid coordinates so a subsequent parse retains every cell.
      const grid: string[][] = Array.from({ length: n.childCount }, () => []);
      const align: string[] = [];
      n.forEach((row, _, i) => {
        const cols = grid[i]!;
        let col = 0;
        row.forEach((cell) => {
          while (cols[col] !== undefined) col++;
          for (let y = i; y < i + cell.attrs.rowspan; y++)
            for (let x = col; x < col + cell.attrs.colspan; x++)
              grid[y]![x] = "";
          cols[col] = writer
            .serialize(cell, s.options)
            .replaceAll("|", "\\|")
            .replaceAll("\n", " ");
          if (!i)
            align[col] =
              cell.attrs.align === "center"
                ? ":---:"
                : cell.attrs.align === "right"
                  ? "---:"
                  : "---";
        });
        s.write("| " + cols.join(" | ") + " |\n");
        if (!i)
          s.write(
            "| " + cols.map((_, x) => align[x] ?? "---").join(" | ") + " |\n",
          );
      });
      s.closeBlock(n);
    },
  },
  {
    ...defaultMarkdownSerializer.marks,
    underline: blank,
    color: blank,
    highlight: blank,
    strike: { open: "~~", close: "~~", mixable: true },
  },
);
export function parseMarkdown(text: string, env?: object) {
  if (new TextEncoder().encode(text).length > 200 * 1024)
    throw Error("Use up to 200 KiB of Markdown source.");
  const doc = parser.parse(text, env);
  doc.check();
  validateTree(doc);
  return doc;
}
export function markdown(doc: Doc) {
  const text = writer.serialize(doc);
  let exact = false;
  try {
    exact = parseMarkdown(text).eq(doc);
  } catch {
    /* Offer the source only with a warning. */
  }
  return { text, exact };
}

export function markdownFile(doc: Doc, links: ReadonlyMap<string, string>) {
  const options = {
    tightLists: undefined,
    links,
    escapeExtraCharacters: /[<>]/g,
  };
  return writer.serialize(doc, options);
}
