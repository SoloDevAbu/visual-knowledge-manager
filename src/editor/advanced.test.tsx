import { expect, it } from "vitest";
import { markdown, parseMarkdown } from "./markdown";
import { readDoc, schema, serialize } from "./model";
import { table, arrange } from "./actions";
import { EditorState } from "prosemirror-state";
import { plainText, validateTree } from "./blocks";
import { tokens } from "./syntax";
const id = "a".repeat(32);
it("round trips supported Markdown including tasks, fences, references and GFM tables", () => {
  const text = [
    "# 海",
    "**bold** *italic* ~~strike~~ `x` [link](https://example.test)",
    "- [x] one\n  - [ ] two",
    "> quote",
    "---",
    "```rust\nfn main() {}\n```",
    "[[Alpha|" + id + "]]",
    "| A | B |\n| --- | :---: |\n| 1 \\| sea | 2 |",
  ].join("\n\n");
  const doc = parseMarkdown(text);
  expect(plainText(doc)).toBe(
    "海\nbold italic strike x link\n[x] one\n[ ] two\nquote\n---\nfn main() {}\n[[Alpha]]\nA\nB\n1 | sea\n2",
  );
  const result = markdown(doc);
  expect(parseMarkdown(result.text).toJSON()).toEqual(doc.toJSON());
  expect(result.exact).toBe(true);
  expect(readDoc(serialize(doc, "Title", 1)).eq(doc)).toBe(true);
});
it("detects non-representable markup before conversion and keeps unsafe syntax inert", () => {
  const doc = schema.node("doc", null, [
    schema.node(
      "paragraph",
      { align: "right" },
      schema.text("retain me", [schema.mark("underline")]),
    ),
  ]);
  expect(markdown(doc).exact).toBe(false);
  const untrusted = parseMarkdown(
    "[bad](javascript:alert) ![remote](https://example.test/x) <script>danger()</script>",
  );
  expect(untrusted.firstChild!.firstChild!.marks).toHaveLength(0);
  expect(untrusted.textContent).toContain("<script>");
  expect(() =>
    parseMarkdown("| A | B |\n| --- | --- |\n| a | b | hidden |"),
  ).toThrow(/number of cells/);
  expect(() => parseMarkdown("#### unsupported")).toThrow();
  expect(() => parseMarkdown("5. offset")).toThrow(/Start numbered/);
  expect(() => parseMarkdown('[link](https://example.test "title")')).toThrow(
    /link titles/,
  );
  expect(() => parseMarkdown("x".repeat(205000))).toThrow();
});
it("checks rectangular table limits and nesting before dispatch", () => {
  expect(validateTree(table(40, 10))).toBe(3);
  expect(() => table(40, 11)).toThrow();
  expect(() => table(1, 17)).toThrow();
  const invalid = schema.node("table", null, [
    table(1, 2).firstChild!,
    table(1, 3).firstChild!,
  ]);
  expect(() => validateTree(invalid)).toThrow();
  let deep = schema.node("paragraph");
  for (let i = 0; i < 17; i++) deep = schema.node("blockquote", null, deep);
  expect(() => validateTree(deep)).toThrow();
});
it("moves and duplicates intact blocks", () => {
  let s = EditorState.create({ doc: parseMarkdown("first\n\n**second**") });
  for (const op of ["Move down", "Duplicate block", "Delete block"])
    expect(
      arrange(op)(s, (tr) => {
        s = s.apply(tr);
      }),
    ).toBe(true);
  expect(plainText(s.doc)).toBe("second\nfirst");
  expect(s.doc.firstChild!.firstChild!.marks[0]!.type.name).toBe("strong");
});
it("loads local syntax grammars and falls back for large or unknown blocks", async () => {
  for (const [lang, text] of Object.entries({
    javascript: "const x = 3",
    typescript: "type X = string",
    python: "def test():",
    rust: "fn main() {}",
    html: "<p>Hello</p>",
    css: "body { color: red; }",
    json: '{"x":1}',
    sql: "SELECT 1",
    bash: "echo hello",
    java: "public class Main {}",
    go: "func main() {}",
  })) {
    expect((await tokens(lang, text)).length, lang).toBeGreaterThan(0);
  }
  expect(await tokens("unknown", "var a")).toEqual([]);
  expect(await tokens("rust", "let ".repeat(6100))).toEqual([]);
});

it("preserves nested fences and retains text in simplified merged tables", () => {
  const quote = parseMarkdown("> ```js\n> const x = 1\n> ```");
  expect(markdown(quote).exact).toBe(true);
  const header = schema.node(
    "table_header",
    { colspan: 2 },
    schema.node("paragraph", null, schema.text("Both")),
  );
  const body = table(1, 2, [["one", "two"]]);
  const doc = schema.node(
    "doc",
    null,
    schema.node("table", null, [
      schema.node("table_row", null, header),
      body.firstChild!,
    ]),
  );
  const result = markdown(doc);
  expect(result.exact).toBe(false);
  expect(parseMarkdown(result.text).textContent).toBe("Bothonetwo");
});

it("bounds the projection across task and Unicode boundaries without changing the document", () => {
  const doc = parseMarkdown("- [x] 🌊\n\n" + "海🌊".repeat(500) + "\n\nEnd");
  expect(serialize(doc, "海", 1).text).toBe(
    Array.from(plainText(doc)).slice(0, 320).join(""),
  );
  expect(plainText(doc)).toMatch(/End$/);
  expect(() =>
    serialize(
      schema.node("doc", null, [
        schema.node("paragraph", null, schema.text("海".repeat(55000))),
      ]),
      "title",
      1,
    ),
  ).toThrow(/160 KiB/);
});
