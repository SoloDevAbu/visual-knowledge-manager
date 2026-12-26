import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
  undoInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { splitListItem, wrapInList } from "prosemirror-schema-list";
import { setBlockType } from "prosemirror-commands";
import {
  TextSelection,
  type EditorState,
  type Command,
  type Transaction,
} from "prosemirror-state";
import { Fragment, type Node as Doc } from "prosemirror-model";
import { schema } from "./model";
import { language, dimensions } from "./blocks";
const n = schema.nodes;
export function ancestor(s: EditorState, name: string) {
  const { $from } = s.selection;
  for (let depth = $from.depth; depth > 0; depth--)
    if ($from.node(depth).type.name === name)
      return { node: $from.node(depth), pos: $from.before(depth) };
}
export const task: Command = (s, d) => {
  const item = ancestor(s, "list_item");
  if (item) {
    d?.(
      s.tr.setNodeMarkup(item.pos, undefined, {
        checked: item.node.attrs.checked == null ? false : null,
      }),
    );
    return true;
  }
  return wrapInList(n.bullet_list!)(s, (tr) => {
    const p = tr.selection.$from;
    d?.(tr.setNodeMarkup(p.before(p.depth - 1), undefined, { checked: false }));
  });
};
export const toggle: Command = (s, d) => {
  const item = ancestor(s, "list_item");
  if (item?.node.attrs.checked == null) return false;
  d?.(
    s.tr.setNodeMarkup(item.pos, undefined, {
      checked: !item.node.attrs.checked,
    }),
  );
  return true;
};
export function table(rows: number, cols: number, values?: string[][]) {
  dimensions(rows, cols);
  return schema.node(
    "table",
    null,
    Array.from({ length: rows }, (_, r) =>
      schema.node(
        "table_row",
        null,
        Array.from({ length: cols }, (_, c) => {
          const text = values?.[r]?.[c];
          return schema.node(
            !values && !r ? "table_header" : "table_cell",
            null,
            schema.node(
              "paragraph",
              null,
              text ? schema.text(text) : undefined,
            ),
          );
        }),
      ),
    ),
  );
}
export function insertBlock(node: Doc): Command {
  return (s, d) => {
    const tr = s.tr.replaceSelectionWith(node);
    const end = tr.selection.from;
    let pos: number | undefined;
    tr.doc.nodesBetween(
      0,
      Math.min(tr.doc.content.size, end + 1),
      (child, p) => {
        if (child === node) pos = p;
      },
    );
    if (pos !== undefined && node.content.size)
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
    d?.(tr.scrollIntoView());
    return true;
  };
}
export const codeBlock = setBlockType(n.code_block!);
export function arrange(action: string): Command {
  return (s, d) => {
    const top = s.doc,
      idx = s.selection.$from.index(0);
    if (idx >= top.childCount) return false;
    const rows = Array.from({ length: top.childCount }, (_, i) => top.child(i));
    const at =
      action === "Move up" ? idx - 1 : action === "Move down" ? idx + 1 : idx;
    if (at < 0 || at >= rows.length) return false;
    const start = s.selection.$from.posAtIndex(idx, 0),
      node = rows[idx]!;
    const tr = s.tr;
    let next = start;
    if (action === "Duplicate block") {
      next += node.nodeSize;
      tr.insert(next, node);
    } else if (action === "Delete block") {
      tr.delete(start, start + node.nodeSize);
    } else {
      const other = rows[at]!;
      const left = at < idx ? start - other.nodeSize : start;
      next = at < idx ? left : start + other.nodeSize;
      tr.replaceWith(
        left,
        left + node.nodeSize + other.nodeSize,
        Fragment.fromArray(at < idx ? [node, other] : [other, node]),
      );
    }
    tr.setSelection(
      TextSelection.near(
        tr.doc.resolve(Math.min(tr.doc.content.size, next + 1)),
      ),
    );
    d?.(tr.scrollIntoView());
    return true;
  };
}
function indent(back: boolean): Command {
  return (s, d) => {
    const { $from, from, to } = s.selection;
    if (!$from.parent.type.spec.code) return false;
    if (!back && from === to) {
      d?.(s.tr.insertText("  "));
      return true;
    }
    const start =
      $from.start() +
      $from.parent.textContent.lastIndexOf("\n", $from.parentOffset - 1) +
      1;
    const lines = s.doc.textBetween(start, to).split("\n");
    let pos = start;
    const tr = s.tr;
    for (const line of lines) {
      const count = back ? (/^( {1,2}|\t)/.exec(line)?.[0].length ?? 0) : 0;
      if (back) tr.delete(pos, pos + count);
      else tr.insertText("  ", pos);
      pos += line.length + 1 + (back ? -count : 2);
    }
    d?.(tr);
    return true;
  };
}
const inline = (pattern: RegExp, name: string) =>
  new InputRule(pattern, (s, m, from, to) => {
    if (s.doc.textBetween(from, to, "", "\ufffc").includes("\ufffc"))
      return null;
    const text = m[1]!;
    return s.tr
      .replaceWith(from, to, schema.text(text, [schema.mark(name)]))
      .removeStoredMark(schema.marks[name]!);
  });
export function shortcuts() {
  return [
    inputRules({
      rules: [
        textblockTypeInputRule(/^(#{1,3}) $/, n.heading!, (m) => ({
          level: m[1]!.length,
        })),
        wrappingInputRule(/^> $/, n.blockquote!),
        wrappingInputRule(/^[-+*] $/, n.bullet_list!),
        wrappingInputRule(/^\d+\. $/, n.ordered_list!),
        textblockTypeInputRule(/^```([\w#+.-]*) $/, n.code_block!, (m) => ({
          language: language(m[1]!),
        })),
        new InputRule(/^--- $/, (s, _, a, b) =>
          s.tr
            .delete(a, b)
            .replaceSelectionWith(schema.node("horizontal_rule")),
        ),
        new InputRule(/^\[([ xX])\] $/, (s, m, from, to) => {
          const item = ancestor(s, "list_item");
          if (item)
            return s.tr
              .delete(from, to)
              .setNodeMarkup(item.pos, undefined, { checked: m[1] !== " " });
          let result: Transaction | null = null;
          wrapInList(n.bullet_list!)(s, (tr) => {
            const p = tr.selection.$from;
            result = tr
              .delete(p.start(), p.pos)
              .setNodeMarkup(p.before(p.depth - 1), undefined, {
                checked: m[1] !== " ",
              });
          });
          return result;
        }),
        inline(/\*\*([^*]+)\*\*$/, "strong"),
        inline(/__([^_]+)__$/, "strong"),
        inline(/(?<!\*)\*([^*]+)\*$/, "em"),
        inline(/(?<!_)_([^_]+)_$/, "em"),
        inline(/~~([^~]+)~~$/, "strike"),
        inline(/`([^`]+)`$/, "code"),
      ],
    }),
    keymap({
      Backspace: undoInputRule,
      "Mod-Shift-9": task,
      "Mod-Shift-Enter": toggle,
      Tab: indent(false),
      "Shift-Tab": indent(true),
      "Alt-ArrowUp": arrange("Move up"),
      "Alt-ArrowDown": arrange("Move down"),
      "Mod-Shift-d": arrange("Duplicate block"),
      Enter: (s, d) => {
        if (ancestor(s, "list_item")?.node.attrs.checked != null)
          return splitListItem(n.list_item!, { checked: false })(s, d);
        const p = s.selection.$from;
        const fence =
          p.parent.type === n.paragraph &&
          /^```([\w#+.-]*)$/.exec(p.parent.textContent);
        if (!fence || p.parentOffset !== p.parent.content.size) return false;
        const tr = s.tr.delete(p.start(), p.end());
        if (
          !p
            .node(-1)
            .canReplaceWith(p.index(-1), p.index(-1) + 1, n.code_block!)
        )
          return false;
        d?.(
          tr.setBlockType(p.start(), p.start(), n.code_block!, {
            language: language(fence[1]!),
          }),
        );
        return true;
      },
    }),
  ];
}
