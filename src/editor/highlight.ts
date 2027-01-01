import type { Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Range } from "./syntax";
const key = new PluginKey<DecorationSet>("syntax");
export function highlights() {
  const cache = new WeakMap<Node, Promise<Range[]>>();
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, prev) =>
        tr.getMeta(key) ??
        (tr.docChanged ? prev.map(tr.mapping, tr.doc) : prev),
    },
    props: { decorations: (s) => key.getState(s) },
    view(v) {
      let timer: ReturnType<typeof setTimeout>,
        closed = false;
      async function paint() {
        const { doc } = v.state;
        const styles: Decoration[] = [],
          pending: Promise<void>[] = [];
        doc.descendants((node, p) => {
          if (node.type.name !== "code_block") return;
          const text = node.textContent;
          if (node.attrs.numbers && text.length <= 24000) {
            let offset = 0;
            for (const [i, line] of text.split("\n").entries()) {
              if (i === 500) break;
              styles.push(
                Decoration.widget(
                  p + 1 + offset,
                  () => {
                    const el = document.createElement("span");
                    el.className = "line-number";
                    el.dataset.line = String(i + 1);
                    el.setAttribute("aria-hidden", "true");
                    return el;
                  },
                  { side: -1, key: "line" + i },
                ),
              );
              offset += line.length + 1;
            }
          }
          if (node.attrs.language !== "plain" && text.length <= 24000) {
            let ranges = cache.get(node);
            if (!ranges) {
              ranges = import("./syntax")
                .then((m) => m.tokens(node.attrs.language, text))
                .catch(() => []);
              cache.set(node, ranges);
            }
            pending.push(
              ranges.then((list) => {
                if (closed || v.state.doc !== doc) return;
                for (const [a, b, cls] of list)
                  styles.push(
                    Decoration.inline(p + 1 + a, p + 1 + b, { class: cls }),
                  );
              }),
            );
          }
          return false;
        });
        await Promise.all(pending);
        if (
          !closed &&
          doc === v.state.doc &&
          (styles.length || key.getState(v.state) !== DecorationSet.empty)
        )
          v.dispatch(
            v.state.tr
              .setMeta(key, DecorationSet.create(doc, styles))
              .setMeta("addToHistory", false),
          );
      }
      function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => void paint(), 110);
      }
      schedule();
      return {
        update(view, prev) {
          if (prev.doc !== view.state.doc) schedule();
        },
        destroy() {
          closed = true;
          clearTimeout(timer);
        },
      };
    },
  });
}
