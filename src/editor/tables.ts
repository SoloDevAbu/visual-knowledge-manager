import {
  columnResizing,
  tableEditing,
  goToNextCell,
  addRowAfter,
  addRowBefore,
  deleteRow,
  addColumnAfter,
  addColumnBefore,
  deleteColumn,
  deleteTable,
  toggleHeader,
  mergeCells,
  splitCell,
  setCellAttr,
} from "prosemirror-tables";
import { keymap } from "prosemirror-keymap";
import type { Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import "prosemirror-tables/style/tables.css";
const enabled = new WeakSet<EditorView>();
export function install(v: EditorView) {
  if (enabled.has(v) || v.isDestroyed) return;
  enabled.add(v);
  v.updateState(
    v.state.reconfigure({
      plugins: [
        columnResizing({ cellMinWidth: 48, defaultCellMinWidth: 110 }),
        keymap({ Tab: goToNextCell(1), "Shift-Tab": goToNextCell(-1) }),
        ...v.state.plugins,
        tableEditing(),
      ],
    }),
  );
}
export const operations: Record<string, Command> = {
  "Row above": addRowBefore,
  "Row below": addRowAfter,
  "Remove row": deleteRow,
  "Column left": addColumnBefore,
  "Column right": addColumnAfter,
  "Remove column": deleteColumn,
  "Header row": toggleHeader("row"),
  "Header column": toggleHeader("column"),
  "Merge cells": mergeCells,
  "Split cell": splitCell,
  "Align left": setCellAttr("align", "left"),
  "Align center": setCellAttr("align", "center"),
  "Align right": setCellAttr("align", "right"),
  "Delete table": deleteTable,
};
import type { Node } from "prosemirror-model";
import { Fragment, Slice } from "prosemirror-model";
import { handlePaste, isInTable } from "prosemirror-tables";
export function pasteCells(v: EditorView, node: Node) {
  return (
    isInTable(v.state) &&
    handlePaste(
      v,
      new ClipboardEvent("paste"),
      new Slice(Fragment.from(node), 0, 0),
    )
  );
}
