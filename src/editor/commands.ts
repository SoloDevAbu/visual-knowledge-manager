import {
  baseKeymap,
  chainCommands,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import {
  liftListItem,
  wrapInList,
  splitListItem,
  sinkListItem,
} from "prosemirror-schema-list";
import { undo, redo } from "prosemirror-history";
import type { Command, EditorState } from "prosemirror-state";
import { schema } from "./model";
const { nodes, marks } = schema;
export function hasBlock(s: EditorState, name: string) {
  const { $from } = s.selection;
  for (let i = $from.depth; i > 0; i--)
    if ($from.node(i).type.name === name) return true;
  return false;
}
export function activeMark(s: EditorState, name: string) {
  const { empty, from, to, $from } = s.selection;
  return empty
    ? !!marks[name]!.isInSet(s.storedMarks ?? $from.marks())
    : s.doc.rangeHasMark(from, to, marks[name]!);
}
export function structure(name: string): Command {
  return (s, d) => {
    if (name === "blockquote")
      return (hasBlock(s, name) ? lift : wrapIn(nodes.blockquote!))(s, d);
    if (name.endsWith("_list")) {
      if (hasBlock(s, name)) return liftListItem(nodes.list_item!)(s, d);
      const { $from } = s.selection;
      for (let i = $from.depth; i > 0; i--)
        if ($from.node(i).type.name.endsWith("_list")) {
          d?.(s.tr.setNodeMarkup($from.before(i), nodes[name]));
          return true;
        }
      return wrapInList(nodes[name]!)(s, d);
    }
    return setBlockType(
      name === "paragraph" ? nodes.paragraph! : nodes.heading!,
      {
        level: Number(name.slice(1)),
        align: s.selection.$from.parent.attrs.align,
      },
    )(s, d);
  };
}
export const align =
  (align: string): Command =>
  (s, d) => {
    const { from, to } = s.selection,
      tr = s.tr;
    s.doc.nodesBetween(from, to, (n, p) => {
      if (n.isTextblock) tr.setNodeMarkup(p, undefined, { ...n.attrs, align });
    });
    d?.(tr);
    return true;
  };
export const clear: Command = (s, d) => {
  const { from, to, empty } = s.selection,
    tr = s.tr;
  if (!empty) tr.removeMark(from, to);
  s.doc.nodesBetween(from, to, (n, p) => {
    if (n.isTextblock) tr.setNodeMarkup(p, nodes.paragraph);
  });
  d?.(tr.setStoredMarks([]));
  return true;
};
export function mark(name: string, value?: string): Command {
  if (name !== "link" && name !== "color") return toggleMark(marks[name]!);
  return (s, d) => {
    const type = marks[name]!,
      tr = s.tr;
    let { from, to } = s.selection;
    if (from === to && name === "link") {
      const { $from } = s.selection;
      const link =
        type.isInSet($from.marks()) ??
        type.isInSet($from.nodeAfter?.marks ?? []) ??
        type.isInSet($from.nodeBefore?.marks ?? []);
      if (link) {
        let start = $from.index();
        if (!link.isInSet($from.parent.maybeChild(start)?.marks ?? [])) start--;
        let end = start + 1;
        while (start > 0 && link.isInSet($from.parent.child(start - 1).marks))
          start--;
        while (
          end < $from.parent.childCount &&
          link.isInSet($from.parent.child(end).marks)
        )
          end++;
        from = $from.posAtIndex(start);
        to = $from.posAtIndex(end);
      } else if (value) {
        tr.insertText(value);
        to = from + value.length;
      }
    }
    const m = value
      ? type.create(name === "link" ? { href: value } : { tone: value })
      : null;
    if (from === to) {
      if (m) tr.addStoredMark(m);
      else tr.removeStoredMark(type);
    } else {
      tr.removeMark(from, to);
      if (m) tr.addMark(from, to, m);
    }
    d?.(tr);
    return true;
  };
}
export function bindings(link: () => void): Record<string, Command> {
  const item = nodes.list_item!;
  return {
    ...baseKeymap,
    "Mod-b": mark("strong"),
    "Mod-i": mark("em"),
    "Mod-u": mark("underline"),
    "Mod-Shift-x": mark("strike"),
    "Mod-e": mark("code"),
    "Mod-Shift-h": mark("highlight"),
    "Mod-k": () => {
      link();
      return true;
    },
    "Mod-\\": clear,
    "Mod-z": undo,
    "Mod-Shift-z": redo,
    "Ctrl-y": redo,
    "Mod-Alt-1": structure("h1"),
    "Mod-Alt-2": structure("h2"),
    "Mod-Alt-3": structure("h3"),
    "Mod-Alt-0": structure("paragraph"),
    "Mod-Shift-7": structure("ordered_list"),
    "Mod-Shift-8": structure("bullet_list"),
    Enter: chainCommands(splitListItem(item), baseKeymap.Enter!),
    Tab: sinkListItem(item),
    "Shift-Tab": liftListItem(item),
  };
}
