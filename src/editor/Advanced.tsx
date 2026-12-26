import {
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Plus, Ellipsis, FileCode2, Copy, Check } from "lucide-react";
import { TextSelection, type Command } from "prosemirror-state";
import { Fragment, Slice, type Node as Doc } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import type { Draft } from "../canvas/Tools";
import { references } from "../data/references";
import { reveal } from "../app/leave";
import { storageMessage } from "../data/storage";
import type { Destination } from "../data/contracts";
import { schema, serialize } from "./model";
import {
  ancestor,
  arrange,
  codeBlock,
  insertBlock,
  table,
  task,
  toggle,
} from "./actions";
import { structure } from "./commands";
import { languages } from "./blocks";
import "./Advanced.css";

type Markdown = typeof import("./markdown");
export type Bridge = { read?: () => Doc; update?: () => void };
type Panel =
  | "insert"
  | "block"
  | "dimensions"
  | "cells"
  | "source"
  | "references"
  | "slash"
  | "warn"
  | "paste";
const actions = [
  "Paragraph",
  "Heading 1",
  "Heading 2",
  "Heading 3",
  "Task list",
  "Bulleted list",
  "Numbered list",
  "Quote",
  "Divider",
  "Code block",
  "Table",
  "Note reference",
];
const blockActions = [
  "Duplicate block",
  "Move up",
  "Move down",
  "Delete block",
];
function promptAt(v: EditorView) {
  const { empty, $from } = v.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code)
    return;
  const text = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - 264),
    $from.parentOffset,
    "",
    "\ufffc",
  );
  const m = /(\[\[[^[\]\n]{0,256}(?:\]\]?)?|^\/[\w ]{0,24})$/.exec(text);
  if (m) return m[1];
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    try {
      if (!document.execCommand("copy"))
        throw Error(
          "Clipboard unavailable. Select the text and copy it manually.",
        );
    } finally {
      area.remove();
    }
  }
}
export function Advanced({
  v,
  draft,
  bridge,
  change,
  finish,
  locked,
}: {
  v: EditorView;
  draft: Draft;
  bridge: RefObject<Bridge | null>;
  change: () => void;
  finish: () => Promise<boolean>;
  locked: boolean;
}) {
  const [panel, setPanel] = useState<Panel>(),
    [prompt, setPrompt] = useState(""),
    [index, setIndex] = useState(0),
    [choices, setChoices] = useState<Destination[]>([]);
  const [context, setContext] = useState(""),
    [problem, warn] = useState(""),
    [copied, setCopied] = useState(false);
  const [source, setSource] = useState(""),
    [copyOnly, setCopyOnly] = useState(false);
  const [ops, setOps] = useState<Record<string, Command>>({});
  const markdown = useRef<Markdown | null>(null),
    area = useRef<HTMLTextAreaElement>(null);
  const refresh = useRef<() => void>(undefined);
  const { target, native } = draft.data;
  const report = (e: unknown) =>
    warn(e instanceof Error ? e.message : storageMessage(e));
  const [kind, lang, wrap, numbers] = context.split(" ");
  const close = () => {
    setPanel(undefined);
    setPrompt("");
    warn("");
    v.focus();
  };
  const run = (cmd: Command) => {
    if (locked || v.isDestroyed) return;
    close();
    if (!cmd(v.state, v.dispatch, v))
      warn("This action is unavailable for the current selection.");
  };
  const lookup = (query: string, item?: string) =>
    references(target, native, query, item);
  async function follow(item: string) {
    try {
      const [dest] = await lookup("", item);
      if (v.isDestroyed) return;
      if (!dest)
        throw Error(
          "This note is missing or no longer placed in this workspace.",
        );
      if (dest.shape.item === draft.shape?.item)
        throw Error("You are already editing this note.");
      if (await finish()) reveal(dest);
    } catch (e) {
      report(e);
    }
  }
  const read = () =>
    area.current && area.current.value !== source
      ? markdown.current!.parseMarkdown(area.current.value)
      : v.state.doc;
  const insertReference = (d: Destination) => {
    const card = d.shape.card!;
    const { from, to } = v.state.selection;
    const start =
      from - (promptAt(v)?.startsWith("[[") ? promptAt(v)!.length : 0);
    close();
    v.dispatch(
      v.state.tr
        .replaceWith(
          start,
          to,
          schema.node("reference", { item: d.shape.item, label: card.title }),
        )
        .scrollIntoView(),
    );
  };
  const query = prompt.replace(/^\[\[/, "").replace(/\]+$/, "");
  const filtered = actions.filter(
    (name) =>
      panel !== "slash" ||
      name.toLowerCase().includes(prompt.slice(1).toLowerCase()),
  );
  const choose = (name: string) => {
    if (panel === "slash" && promptAt(v) === prompt) {
      const end = v.state.selection.from;
      v.dispatch(v.state.tr.delete(end - prompt.length, end));
    }
    close();
    if (name === "Table") return setPanel("dimensions");
    if (name === "Note reference") {
      v.dispatch(v.state.tr.insertText("[["));
      return;
    }
    if (name === "Task list") return run(task);
    if (name === "Divider")
      return run(insertBlock(schema.node("horizontal_rule")));
    if (name === "Code block") {
      if (
        v.state.selection.$from.parent.children.some(
          (n) => !n.isText || n.marks.length,
        )
      ) {
        warn("Clear marks and move references before converting to code.");
        return;
      }
      return run(codeBlock);
    }
    const blocks: Record<string, string> = {
      Paragraph: "paragraph",
      "Heading 1": "h1",
      "Heading 2": "h2",
      "Heading 3": "h3",
      "Bulleted list": "bullet_list",
      "Numbered list": "ordered_list",
      Quote: "blockquote",
    };
    run(structure(blocks[name]!));
  };
  const paste = async (text: string, tsv = false) => {
    const initial = v.state;
    try {
      let slice: Slice;
      if (tsv) {
        const cells = text
          .replace(/\r\n?/g, "\n")
          .replace(/\n$/, "")
          .split("\n")
          .map((row) => row.split("\t"));
        const cols = Math.max(...cells.map((r) => r.length));
        const node = table(cells.length, cols, cells);
        const tables = await import("./tables");
        if (v.isDestroyed) return;
        if (
          v.state.doc !== initial.doc ||
          !v.state.selection.eq(initial.selection)
        )
          throw Error("Selection changed. Paste again.");
        tables.install(v);
        if (tables.pasteCells(v, node)) return;
        slice = new Slice(Fragment.from(node), 0, 0);
      } else {
        const md = await import("./markdown");
        const doc = md.parseMarkdown(text);
        serialize(doc, "Paste", 0);
        slice =
          doc.childCount === 1 &&
          doc.firstChild!.type === schema.nodes.paragraph
            ? new Slice(doc.firstChild!.content, 0, 0)
            : new Slice(doc.content, 0, 0);
      }
      if (v.isDestroyed) return;
      if (
        !tsv &&
        (v.state.doc !== initial.doc ||
          !v.state.selection.eq(initial.selection))
      )
        throw Error("The selection changed. Paste again.");
      close();
      v.dispatch(v.state.tr.replaceSelection(slice).scrollIntoView());
    } catch (e) {
      report(e);
    }
  };
  useLayoutEffect(() => {
    let previous = "",
      mode = "",
      loaded = false;

    function update() {
      const code = ancestor(v.state, "code_block"),
        cell = ancestor(v.state, "table"),
        li = ancestor(v.state, "list_item");
      const next = code
        ? [
            "code",
            code.node.attrs.language,
            code.node.attrs.wrap,
            code.node.attrs.numbers,
          ].join(" ")
        : cell
          ? "table"
          : li?.node.attrs.checked != null
            ? "task"
            : "";
      if (mode !== next) {
        mode = next;
        setContext(next);
        setCopied(false);
      }
      if (
        !loaded &&
        (cell || v.state.doc.children.some((n) => n.type.name === "table"))
      ) {
        loaded = true;
        void import("./tables")
          .then((t) => {
            if (!v.isDestroyed) {
              t.install(v);
              setOps(t.operations);
            }
          })
          .catch(report);
      }
      const token = v.composing ? "" : (promptAt(v) ?? "");
      if (token !== previous) {
        previous = token;
        setPrompt(token);
        setIndex(0);
        setChoices([]);
        setPanel((p) =>
          token
            ? token.startsWith("/")
              ? "slash"
              : "references"
            : p === "references" || p === "slash"
              ? undefined
              : p,
        );
      }
    }
    refresh.current = update;
    update();
    return () => {
      refresh.current = undefined;
    };
  }, [v, bridge]);
  useImperativeHandle(bridge, () => ({
    update: refresh.current,
    read: panel === "source" ? read : undefined,
  }));
  useLayoutEffect(() => {
    if (panel === "source") area.current?.focus();
  }, [panel]);
  const accept = useEffectEvent(insertReference);
  useLayoutEffect(() => {
    if (panel !== "references" || query.endsWith("]")) return;
    let live = true;
    const timer = setTimeout(
      () =>
        void references(target, native, query)
          .then((rows) => {
            if (!live || v.isDestroyed) return;
            setChoices(rows);
            if (
              prompt.endsWith("]]") &&
              rows.length === 1 &&
              rows[0]!.shape.card?.title.toLowerCase() === query.toLowerCase()
            )
              accept(rows[0]!);
          })
          .catch((e) => {
            if (live) report(e);
          }),
      120,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [panel, prompt, query, target, native, v]);
  useLayoutEffect(() => {
    const controller = new AbortController(),
      options = { signal: controller.signal, capture: true };
    const el = v.dom;
    if (panel && panel !== "source")
      el.closest(".rich-note")?.addEventListener(
        "keydown",
        (event) => {
          const e = event as KeyboardEvent;
          if (e.key === "Escape" && !e.isComposing) {
            e.stopPropagation();
            e.preventDefault();
            close();
          }
        },
        options,
      );
    el.addEventListener(
      "keydown",
      (e) => {
        if (e.isComposing || v.composing) return;
        const item = (e.target as Element).closest<HTMLElement>("[data-note]")
          ?.dataset.note;
        if (item && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          void follow(item);
          return;
        }
        if (panel === "slash" || panel === "references") {
          const count = panel === "slash" ? filtered.length : choices.length;
          if (!["ArrowUp", "ArrowDown", "Escape", "Enter"].includes(e.key))
            return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") close();
          else if (count && e.key === "Enter") {
            if (panel === "slash") choose(filtered[index]!);
            else insertReference(choices[index]!);
          } else if (count)
            setIndex(
              (index + (e.key === "ArrowDown" ? 1 : -1) + count) % count,
            );
        }
      },
      options,
    );
    el.addEventListener(
      "click",
      (e) => {
        const target = e.target as Element;
        const checkbox = target.closest('[role="checkbox"]');
        const item = target.closest<HTMLElement>("[data-note]")?.dataset.note;
        if (checkbox) {
          const pos = v.posAtDOM(checkbox.parentElement!, 0) - 1;
          const li = v.state.doc.nodeAt(pos);
          if (li?.type.name === "list_item")
            v.dispatch(
              v.state.tr.setNodeMarkup(pos, undefined, {
                checked: !li.attrs.checked,
              }),
            );
        } else if (item) void follow(item);
      },
      options,
    );
    el.addEventListener(
      "paste",
      (e) => {
        const text = e.clipboardData?.getData("text/plain");
        if (!text || e.clipboardData?.getData("text/html") || kind === "code")
          return;
        const tsv =
          text.includes("\t") && (kind === "table" || text.includes("\n"));
        if (
          tsv ||
          /^(?:#{1,3} |[-*] |\d+\. |> |```|---$)|\*\*[^*]+\*\*/m.test(text)
        ) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (text.length > 160 * 1024) warn("Paste a smaller selection.");
          else void paste(text, tsv);
        }
      },
      options,
    );
    return () => controller.abort();
  });
  function codeAttr(attrs: Record<string, unknown>) {
    const code = ancestor(v.state, "code_block");
    if (!code) return;
    v.dispatch(
      v.state.tr.setNodeMarkup(code.pos, undefined, {
        ...code.node.attrs,
        ...attrs,
      }),
    );
    v.focus();
  }
  async function switchMode(copyMode = false) {
    try {
      warn("");
      if (panel === "source") {
        const doc = read();
        serialize(doc, "Note", 0);
        if (!v.state.doc.eq(doc)) {
          const tr = v.state.tr.replaceWith(
            0,
            v.state.doc.content.size,
            doc.content,
          );
          v.dispatch(
            tr
              .setSelection(TextSelection.atStart(tr.doc))
              .setMeta("source", true),
          );
        }
        close();
        requestAnimationFrame(() => {
          if (!v.isDestroyed) v.focus();
        });
        return;
      }
      const md = (markdown.current = await import("./markdown"));
      if (v.isDestroyed) return;
      const out = md.markdown(v.state.doc);
      setSource(out.text);
      setCopyOnly(copyMode);
      if (!out.exact) {
        setPanel("warn");
        return;
      }
      if (copyMode) {
        await copy(out.text);
        close();
        setCopied(true);
      } else setPanel("source");
    } catch (e) {
      report(e);
    }
  }
  const togglePanel = (p: Panel) => {
    warn("");
    setPanel(panel === p ? undefined : p);
  };
  return (
    <>
      <div
        className="note-actions"
        onKeyDown={(e) => {
          if (e.key === "Escape" && panel && panel !== "source") {
            e.stopPropagation();
            close();
          }
        }}
      >
        {panel !== "source" && (
          <>
            <button
              title="Insert block (/)"
              aria-label="Insert block"
              disabled={locked}
              onClick={() => togglePanel("insert")}
            >
              <Plus />
            </button>
            <button
              title="Block actions"
              aria-label="Block actions"
              disabled={locked}
              onClick={() => togglePanel("block")}
            >
              <Ellipsis />
            </button>
          </>
        )}
        <button
          aria-label={panel === "source" ? "Formatted view" : "Markdown source"}
          title={panel === "source" ? "Formatted view" : "Markdown source"}
          disabled={locked}
          onClick={() => void switchMode()}
        >
          {panel === "source" ? "Formatted" : <FileCode2 />}
        </button>
      </div>
      {panel === "source" && (
        <textarea
          className="md-source"
          ref={area}
          aria-label="Markdown source"
          readOnly={locked}
          defaultValue={source}
          onInput={change}
        />
      )}
      {kind === "task" && panel !== "source" && (
        <div className="block-controls">
          <button onClick={() => run(toggle)}>Toggle task</button>
          <span>Tab to indent · Shift+Tab to outdent</span>
        </div>
      )}
      {kind === "code" && panel !== "source" && (
        <div className="block-controls">
          <select
            aria-label="Code language"
            value={lang}
            onChange={(e) => codeAttr({ language: e.target.value })}
          >
            {lang && !languages.includes(lang) && <option>{lang}</option>}
            {languages.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
          <button
            aria-pressed={numbers === "true"}
            onClick={() => codeAttr({ numbers: numbers !== "true" })}
          >
            Line numbers
          </button>
          <button
            aria-pressed={wrap === "true"}
            onClick={() => codeAttr({ wrap: wrap !== "true" })}
          >
            Wrap
          </button>
          <button
            aria-label="Copy code"
            onClick={() =>
              void copy(ancestor(v.state, "code_block")!.node.textContent)
                .then(() => setCopied(true))
                .catch(report)
            }
          >
            {copied ? <Check /> : <Copy />} Code
          </button>
        </div>
      )}
      {kind === "table" && panel !== "source" && (
        <div className="block-controls">
          <button onClick={() => togglePanel("cells")}>Table actions</button>
          <span>Tab to navigate · Drag to select cells</span>
        </div>
      )}
      {panel && panel !== "source" && (
        <div
          className="block-menu"
          role="group"
          aria-label="Block menu"
          onMouseDown={(e) => {
            if ((e.target as Element).closest("button")) e.preventDefault();
          }}
        >
          {panel === "dimensions" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                try {
                  run(
                    insertBlock(
                      table(Number(f.get("rows")), Number(f.get("columns"))),
                    ),
                  );
                } catch (e) {
                  report(e);
                }
              }}
            >
              <label>
                Rows
                <input
                  type="number"
                  name="rows"
                  min="1"
                  max="40"
                  defaultValue="3"
                  required
                />
              </label>
              <label>
                Columns
                <input
                  type="number"
                  name="columns"
                  min="1"
                  max="16"
                  defaultValue="3"
                  required
                />
              </label>
              <button>Create table</button>
            </form>
          )}
          {(panel === "insert" || panel === "slash") &&
            filtered.map((name, i) => (
              <button
                key={name}
                data-current={panel === "slash" && i === index}
                onClick={() => choose(name)}
              >
                {name}
              </button>
            ))}
          {panel === "block" && (
            <>
              {blockActions.map((name) => (
                <button key={name} onClick={() => run(arrange(name))}>
                  {name}
                </button>
              ))}
              <button onClick={() => void switchMode(true)}>
                Copy as Markdown
              </button>
              <button onClick={() => togglePanel("paste")}>
                Paste Markdown
              </button>
            </>
          )}
          {panel === "paste" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void paste(String(new FormData(e.currentTarget).get("md")));
              }}
            >
              <textarea
                name="md"
                aria-label="Paste Markdown"
                autoFocus
                required
              />
              <button>Insert Markdown</button>
            </form>
          )}
          {panel === "cells" &&
            Object.entries(ops).map(([name, cmd]) => (
              <button key={name} onClick={() => run(cmd)}>
                {name}
              </button>
            ))}
          {panel === "warn" && (
            <>
              <p>
                Markdown cannot represent all formatting or table structure
                here.{" "}
                {copyOnly
                  ? "The copy will simplify it."
                  : "Editing the source will replace it with simplified formatting."}
              </p>
              <button
                onClick={() =>
                  copyOnly
                    ? void copy(source).then(close).catch(report)
                    : setPanel("source")
                }
              >
                {copyOnly ? "Copy simplified" : "Edit anyway"}
              </button>
            </>
          )}
          {panel === "references" &&
            (!choices.length ? (
              <span>No matching notes</span>
            ) : (
              choices.map((d, i) => (
                <button
                  key={d.shape.item}
                  data-current={i === index}
                  onClick={() => insertReference(d)}
                >
                  {d.shape.card!.title}
                </button>
              ))
            ))}
          <button onClick={close}>Cancel</button>
        </div>
      )}
      {problem && (
        <button
          type="button"
          className="block-warning"
          role="alert"
          onClick={() => warn("")}
        >
          {problem}
        </button>
      )}
    </>
  );
}
