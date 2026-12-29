import type { Node as PMNode, NodeSpec } from "prosemirror-model";
import type {} from "prosemirror-tables";
export const languages = [
  "plain",
  "javascript",
  "typescript",
  "python",
  "rust",
  "html",
  "css",
  "json",
  "sql",
  "bash",
  "java",
  "go",
];
export function language(input: string) {
  const aliases: Record<string, string> = {
    js: "javascript",
    ts: "typescript",
    py: "python",
    rs: "rust",
    sh: "bash",
    xml: "html",
    text: "plain",
  };
  const key = input.toLowerCase();
  return /^[\w+#.-]{1,32}$/.test(key)
    ? Object.hasOwn(aliases, key)
      ? aliases[key]!
      : key
    : "plain";
}
export const validItem = /^[a-f0-9]{32}$/;
export const aligns = ["left", "center", "right", "justify"];
function cell(header: boolean): NodeSpec {
  const tag = header ? "th" : "td";
  return {
    tableRole: header ? "header_cell" : "cell",
    isolating: true,
    content: "paragraph+",
    attrs: {
      colspan: { default: 1 },
      rowspan: { default: 1 },
      colwidth: { default: null },
      align: { default: "left" },
    },
    parseDOM: [
      {
        tag,
        getAttrs(el) {
          const a = el.dataset.align ?? "left";
          return {
            colspan: Number(el.getAttribute("colspan") ?? 1),
            rowspan: Number(el.getAttribute("rowspan") ?? 1),
            align: aligns.includes(a) ? a : "left",
            colwidth: el.dataset.colwidth?.split(",").map(Number) ?? null,
          };
        },
      },
    ],
    toDOM: ({ attrs: a }) => [
      tag,
      {
        colspan: a.colspan,
        rowspan: a.rowspan,
        "data-colwidth": a.colwidth?.join(","),
        "data-align": a.align,
      },
      0,
    ],
  };
}
export const extra: Record<string, NodeSpec> = {
  horizontal_rule: {
    group: "block",
    parseDOM: [{ tag: "hr" }],
    toDOM: () => ["hr"],
  },
  code_block: {
    group: "block",
    code: true,
    defining: true,
    marks: "",
    content: "text*",
    attrs: {
      language: { default: "plain" },
      numbers: { default: false },
      wrap: { default: false },
    },
    parseDOM: [
      {
        tag: "pre",
        preserveWhitespace: "full",
        getAttrs: (el) => ({
          language: language(el.dataset.language ?? ""),
          numbers: el.dataset.numbers === "true",
          wrap: el.dataset.wrap === "true",
        }),
      },
    ],
    toDOM: ({ attrs: a }) => [
      "pre",
      {
        "data-language": a.language,
        "data-wrap": String(a.wrap),
        "data-numbers": String(a.numbers),
        spellcheck: "false",
      },
      ["code", 0],
    ],
  },
  reference: {
    inline: true,
    group: "inline",
    atom: true,
    attrs: { item: {}, label: {} },
    leafText: (n) => "[[" + n.attrs.label + "]]",
    parseDOM: [
      {
        tag: "span[data-note]",
        getAttrs: (el) =>
          validItem.test(el.dataset.note ?? "") && el.textContent.trim()
            ? { item: el.dataset.note, label: el.textContent }
            : false,
      },
    ],
    toDOM: ({ attrs: a }) => [
      "span",
      {
        "data-note": a.item,
        role: "link",
        tabindex: 0,
        contenteditable: "false",
      },
      a.label,
    ],
  },
  table: {
    group: "block",
    content: "table_row+",
    tableRole: "table",
    isolating: true,
    parseDOM: [{ tag: "table" }],
    toDOM: () => ["table", ["tbody", 0]],
  },
  table_row: {
    content: "(table_cell | table_header)*",
    tableRole: "row",
    parseDOM: [{ tag: "tr" }],
    toDOM: () => ["tr", 0],
  },
  table_cell: cell(false),
  table_header: cell(true),
};
export const listItem: NodeSpec = {
  content: "paragraph block*",
  defining: true,
  attrs: { checked: { default: null } },
  parseDOM: [
    {
      tag: "li",
      getAttrs: (el) => ({
        checked:
          el.dataset.checked === undefined
            ? null
            : el.dataset.checked === "true",
      }),
    },
  ],
  toDOM: ({ attrs: a }) =>
    a.checked == null
      ? ["li", 0]
      : [
          "li",
          { "data-checked": String(a.checked) },
          [
            "button",
            {
              type: "button",
              role: "checkbox",
              "aria-label": "Task",
              "aria-checked": String(a.checked),
              contenteditable: "false",
            },
          ],
          ["div", 0],
        ],
};
export function dimensions(rows: number, cols: number) {
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(cols) ||
    rows < 1 ||
    cols < 1 ||
    rows > 40 ||
    cols > 16 ||
    rows * cols > 400
  )
    throw Error("Use 1–40 rows, 1–16 columns and at most 400 cells.");
}
function checkTable(table: PMNode) {
  const used = Array<number>(16).fill(0);
  let width = 0;
  table.forEach((row, _, i) => {
    let col = 0;
    row.forEach(({ attrs: { colspan: w, rowspan: h, colwidth, align } }) => {
      while (used[col]! > i) col++;
      dimensions(h, w);
      if (
        i + h > table.childCount ||
        col + w > 16 ||
        !aligns.includes(align) ||
        (colwidth != null &&
          (!Array.isArray(colwidth) ||
            colwidth.length !== w ||
            colwidth.some(
              (n) => !Number.isInteger(n) || (n !== 0 && (n < 32 || n > 1200)),
            )))
      )
        throw Error(
          "Invalid table size or span. Use columns up to 1,200 px wide.",
        );
      for (let j = 0; j < w; j++) {
        if (used[col]! > i) throw Error("Overlapping cells.");
        used[col++] = i + h;
      }
    });
    if (!i) {
      width = col;
      dimensions(table.childCount, width);
    }
    if (col > width || used.slice(0, width).some((end) => end <= i))
      throw Error("Keep the same number of columns in every row.");
  });
}
// Immutable ProseMirror nodes allow unchanged subtrees to skip validation.
const depths = new WeakMap<PMNode, number>();
export function validateTree(n: PMNode): number {
  const cached = depths.get(n);
  if (cached !== undefined) return cached;
  if (n.type.name === "table") checkTable(n);
  if (
    n.type.name === "reference" &&
    (!validItem.test(n.attrs.item) ||
      !n.attrs.label.trim() ||
      new TextEncoder().encode(n.attrs.label).length > 256)
  )
    throw Error("Invalid note reference.");
  let depth = 0;
  n.forEach((child) => {
    depth = Math.max(depth, 1 + validateTree(child));
  });
  if (depth > 16) throw Error("Reduce nesting to 16 levels.");
  depths.set(n, depth);
  return depth;
}
export function plainText(doc: PMNode, limit = Infinity) {
  let used = 0;
  const lines: string[] = [];
  let task = "";
  doc.descendants((n) => {
    if (used >= limit) return false;
    if (n.type.name === "list_item" && n.attrs.checked != null)
      task = n.attrs.checked ? "[x] " : "[ ] ";
    if (n.type.name === "horizontal_rule") {
      lines.push("---");
      used += 4;
    }
    if (n.isTextblock) {
      const line = task + n.textContent;
      lines.push(line);
      used += line.length + 1;
      task = "";
      return false;
    }
  });
  return lines.join("\n").slice(0, limit);
}
