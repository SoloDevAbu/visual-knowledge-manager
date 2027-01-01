import { expect, it, vi } from "vitest";
import { EditorState } from "prosemirror-state";
import { EditorView, Decoration } from "prosemirror-view";
import { schema } from "./model";
import { highlights } from "./highlight";
import { tokens, type Range } from "./syntax";
vi.mock("./syntax", () => ({ tokens: vi.fn() }));

it("ignores late grammar results without constructing decorations after disposal", async () => {
  let resolve!: (ranges: Range[]) => void;
  const result = new Promise<Range[]>((done) => {
    resolve = done;
  });
  vi.mocked(tokens).mockReturnValue(result);
  const inline = vi.spyOn(Decoration, "inline");
  const doc = schema.node("doc", null, [
    schema.node("code_block", { language: "rust" }, schema.text("let x = 1;")),
  ]);
  const view = new EditorView(null, {
    state: EditorState.create({ doc, plugins: [highlights()] }),
  });
  try {
    await vi.waitFor(() => expect(tokens).toHaveBeenCalled());
    view.destroy();
    resolve([[0, 3, "keyword"]]);
    await new Promise((done) => setTimeout(done, 0));
    expect(inline).not.toHaveBeenCalled();
  } finally {
    if (!view.isDestroyed) view.destroy();
    inline.mockRestore();
  }
});
