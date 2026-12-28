import { useEffect, useState, type ReactNode } from "react";
import type { Node } from "prosemirror-model";
import { read, type Source } from "../native/preview";
import { size } from "../assets/filePaint";

const languages: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  py: "python",
  rs: "rust",
  sh: "bash",
};
const limit = 32768;
function markdown(n: Node, key = 0): ReactNode {
  if (n.isText)
    return n.marks.reduce<ReactNode>(
      (c, m) =>
        m.type.name === "strong" ? (
          <strong>{c}</strong>
        ) : m.type.name === "em" ? (
          <em>{c}</em>
        ) : m.type.name === "code" ? (
          <code>{c}</code>
        ) : (
          c
        ),
      n.text,
    );
  const children: ReactNode[] = [];
  n.forEach((child, _, i) => children.push(markdown(child, i)));
  switch (n.type.name) {
    case "heading":
      return <h3 key={key}>{children}</h3>;
    case "paragraph":
      return <p key={key}>{children}</p>;
    case "blockquote":
      return <blockquote key={key}>{children}</blockquote>;
    case "bullet_list":
      return <ul key={key}>{children}</ul>;
    case "ordered_list":
      return <ol key={key}>{children}</ol>;
    case "list_item":
      return <li key={key}>{children}</li>;
    case "code_block":
      return <pre key={key}>{n.textContent}</pre>;
    case "doc":
      return children;
    default:
      throw Error("Use source");
  }
}
async function format(ext: string, text: string, whole: boolean) {
  if (ext === "csv" || ext === "tsv") {
    const { default: csv } = await import("papaparse");
    const { data, errors } = csv.parse<string[]>(text, {
      delimiter: ext === "csv" ? "," : "\t",
      preview: 501,
    });
    if (
      errors.length ||
      data.length > 500 ||
      data.some((r) => r.length > 128) ||
      data.reduce((v, r) => v + r.length, 0) > 3500
    )
      return;
    return (
      <table>
        <tbody>
          {data.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (whole && (ext === "md" || ext === "markdown")) {
    const { parseMarkdown } = await import("../editor/markdown");
    return <article>{markdown(parseMarkdown(text))}</article>;
  }
  if (
    ![
      "json",
      "ts",
      "js",
      "py",
      "rs",
      "css",
      "sql",
      "sh",
      "go",
      "java",
      "html",
    ].includes(ext)
  )
    return;
  const { tokens } = await import("../editor/syntax");
  const ranges = await tokens(languages[ext] ?? ext, text);
  const values: ReactNode[] = [];
  let last = 0;
  for (const [a, b, cls] of ranges) {
    if (a < last) continue;
    values.push(
      text.slice(last, a),
      <span key={a} className={cls}>
        {text.slice(a, b)}
      </span>,
    );
    last = b;
  }
  return (
    <pre>
      {values}
      {text.slice(last)}
    </pre>
  );
}
type Page = { text: string; next: number; formatted?: ReactNode };
async function section(s: Source, start: number): Promise<Page> {
  const bytes = s.asset.bytes;
  const chunk = bytes
    ? await read(s, start, Math.min(bytes - start, limit))
    : new Uint8Array();
  let n = chunk.length;
  if (start + n < bytes) {
    const split = /\.(csv|tsv)$/i.test(s.asset.name) ? Math.min(n, 8192) : n;
    const line = chunk.lastIndexOf(10, split - 1);
    if (line > split / 2) n = line + 1;
    else {
      let i = n - 1;
      while (i > 0 && (chunk[i]! & 192) === 128) i--;
      const lead = chunk[i]!;
      if (n - i < (lead >= 240 ? 4 : lead >= 224 ? 3 : lead >= 192 ? 2 : 1))
        n = i;
    }
  }
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: start !== 0,
  }).decode(chunk.subarray(0, n));
  if (text.includes("\0")) throw Error();
  const ext = s.asset.name.split(".").pop()!.toLowerCase();
  const formatted = await format(ext, text, n === bytes).catch(() => undefined);
  return { text, next: start + n, formatted };
}
function Section({
  source: s,
  start,
  move,
  back,
}: {
  source: Source;
  start: number;
  move: (n: number) => void;
  back: () => void;
}) {
  const [page, load] = useState<Page>(),
    [failed, fail] = useState(false),
    [raw, toggle] = useState(false);
  useEffect(() => {
    let active = true;
    void section(s, start)
      .then((p) => {
        if (active) load(p);
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [s, start]);
  if (failed)
    return (
      <p role="alert">
        Cannot read this section. Check the file and its UTF-8 encoding.{" "}
        <button onClick={back}>Back</button>
      </p>
    );
  if (!page) return <p role="status">Reading…</p>;
  return (
    <>
      <div className="doc-body">
        {!raw && page.formatted ? (
          page.formatted
        ) : (
          <pre>{page.text || "Empty file"}</pre>
        )}
      </div>
      <div className="viewer-tools">
        <button disabled={!start} onClick={back}>
          Previous section
        </button>
        <span>
          {size(start)} – {size(page.next)}
        </span>
        <button
          disabled={page.next >= s.asset.bytes}
          onClick={() => move(page.next)}
        >
          Next section
        </button>
        {page.formatted && (
          <button onClick={() => toggle(!raw)}>
            {raw ? "Formatted" : "Source"}
          </button>
        )}
      </div>
    </>
  );
}
export default function Document({ source }: { source: Source }) {
  const [offsets, set] = useState([0]);
  const start = offsets.at(-1)!;
  return (
    <Section
      source={source}
      key={start}
      start={start}
      move={(n) => set([...offsets.slice(-255), n])}
      back={() => set(offsets.length > 1 ? offsets.slice(0, -1) : [0])}
    />
  );
}
