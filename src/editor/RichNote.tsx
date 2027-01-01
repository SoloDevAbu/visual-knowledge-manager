import { Advanced, type Bridge } from "./Advanced";
import { shortcuts } from "./actions";
import { highlights } from "./highlight";
import { validateTree } from "./blocks";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  CodeXml,
  Highlighter,
  Link2,
  List,
  ListOrdered,
  TextQuote,
  RemoveFormatting,
  X,
  Check,
  AlignLeft,
  AlignRight,
  AlignCenter,
  AlignJustify,
  Palette,
  CloudOff,
} from "lucide-react";
import { EditorView } from "prosemirror-view";
import { EditorState, TextSelection, type Command } from "prosemirror-state";
import { keymap } from "prosemirror-keymap";
import { history } from "prosemirror-history";
import { guardNote } from "../app/leave";
import { screen } from "../canvas/geometry";
import type { Draft } from "../canvas/Tools";
import { editing } from "../native/initialize";
import { storageMessage } from "../data/storage";
import {
  readDoc,
  sanitize,
  safeURL,
  schema,
  serialize,
  tones,
  alignments,
} from "./model";
import {
  activeMark,
  align,
  bindings,
  clear,
  hasBlock,
  mark,
  structure,
} from "./commands";
import { NoteDraft } from "../drafts/note";
import { Autosave } from "./autosave";
import "prosemirror-view/style/prosemirror.css";
import "./RichNote.css";

const buttons = [
  ["strong", "Bold", Bold],
  ["em", "Italic", Italic],
  ["underline", "Underline", Underline],
  ["strike", "Strikethrough", Strikethrough],
  ["code", "Inline code", CodeXml],
  ["highlight", "Highlight", Highlighter],
  ["link", "Link", Link2],
  ["bullet_list", "Bulleted list", List],
  ["ordered_list", "Numbered list", ListOrdered],
  ["blockquote", "Blockquote", TextQuote],
] as const;
function place(el: HTMLElement, d: Draft) {
  const { c, size } = d.view(),
    p = d.shape;
  const anchor = screen(
    c,
    size,
    p ? { x: p.x + p.width / 2, y: p.y + p.height / 2 } : d.at,
  );
  const width = Math.min(
    Math.max(590, (p?.width ?? 240) * c.zoom),
    720,
    size.width - 20,
  );
  const height = Math.min(
    Math.max(486, (p?.height ?? 156) * c.zoom),
    560,
    size.height - 20,
  );
  const axis = (pos: number, span: number, max: number) =>
    Math.round(Math.max(10, Math.min(max - 10 - span, pos - span / 2))) + "px";
  Object.assign(el.style, {
    width: width + "px",
    height: height + "px",
    left: axis(anchor.x, width, size.width),
    top: axis(anchor.y, height, size.height),
  });
}
export default function RichNote({
  draft,
  close,
}: {
  draft: Draft;
  close: () => void;
}) {
  const root = useRef<HTMLDivElement>(null),
    host = useRef<HTMLDivElement>(null),
    title = useRef<HTMLInputElement>(null);
  const view = useRef<EditorView | null>(null);
  const bridge = useRef<Bridge | null>(null);
  const [instance, setInstance] = useState<EditorView>();
  const paused = useRef(false);
  const actions = useRef<{
    finish: (explicit?: boolean) => Promise<boolean>;
    changed: () => void;
    cancel: () => void;
    retry: (copy: boolean) => void;
    discard: () => void;
    resume: () => void;
    link: () => void;
  }>(null);
  const [near, setNear] = useState(false);
  const [status, setStatus] = useState("Opening…"),
    [error, setError] = useState(""),
    [url, setUrl] = useState<string>(),
    [invalid, setInvalid] = useState(false);
  const [ready, setReady] = useState(false),
    [discard, setDiscard] = useState(false),
    [locked, setLocked] = useState(false);
  const [format, setFormat] = useState("paragraph left");
  const [existing] = useState(!!draft.shape);
  useLayoutEffect(() => {
    const el = root.current!,
      input = title.current!,
      surface = el.parentElement!.querySelector(".surface")!;
    const events = new AbortController(),
      opts = { signal: events.signal };
    const live = () => !events.signal.aborted;
    let editor: EditorView | undefined,
      closing = false,
      armed = false,
      quitting = false,
      composing = false;
    const native = draft.data.native;
    const report = (state: string, e?: unknown) => {
      setStatus(state);
      setError(e ? (e instanceof Error ? e.message : storageMessage(e)) : "");
    };
    const backup = new NoteDraft(
      draft,
      () => {
        if (!editor) throw "missing";
        return serialize(
          bridge.current?.read?.() ?? editor.state.doc,
          input.value,
          draft.shape?.card?.revision ?? 0,
          (bytes) => setNear(bytes > 144 * 1024),
        );
      },
      () => {
        if (live())
          setError("Draft protection unavailable. Save before closing.");
      },
    );
    const saves = new Autosave((copy) => backup.save(copy), report);
    const resume = () => {
      paused.current = false;
      setDiscard(false);
      saves.composition(composing);
    };
    const changed = () => {
      if (paused.current) resume();
      setDiscard(false);
      saves.change();
      backup.change();
    };
    function describe() {
      if (!editor) return;
      const s = editor.state,
        p = s.selection.$from.parent;
      const flags = buttons
        .filter(([name]) =>
          schema.marks[name] ? activeMark(s, name) : hasBlock(s, name),
        )
        .map(([name]) => name);
      const next = [
        p.attrs.level ? "h" + p.attrs.level : "paragraph",
        p.attrs.align,
        schema.marks.color!.isInSet(s.storedMarks ?? s.selection.$from.marks())
          ?.attrs.tone ?? "default",
        ...flags,
      ].join(" ");
      if (el.dataset.format !== next) {
        el.dataset.format = next;
        setFormat(next);
      }
    }
    function link() {
      if (!editor) return;
      const { $from } = editor.state.selection;
      const type = schema.marks.link!;
      const m =
        type.isInSet($from.marks()) ??
        type.isInSet($from.nodeAfter?.marks ?? []) ??
        type.isInSet($from.nodeBefore?.marks ?? []);
      setInvalid(false);
      setUrl(m?.attrs.href ?? "");
    }
    async function leave() {
      lock(true);
      if (armed) {
        try {
          await editing(false, quitting);
        } catch (e) {
          lock(false);
          throw e;
        }
        armed = false;
      }
      guardNote();
      close();
    }
    function lock(on: boolean) {
      closing = on;
      setLocked(on);
      input.readOnly = on;
      editor?.setProps({ editable: () => !closing });
    }
    async function finish(explicit = false) {
      if (closing || !editor || composing || editor.composing) return false;
      lock(true);
      if (explicit && !draft.shape && !saves.dirty) saves.change();
      try {
        if ((await saves.flush()) && live() && !saves.dirty) {
          await leave();
          return true;
        }
      } catch (e) {
        report("Save failed", e);
      }
      lock(false);
      quitting = false;
      return false;
    }
    guardNote(finish);
    function cancel() {
      if (saves.busy || closing || composing || editor?.composing) return;
      if (saves.dirty) {
        paused.current = true;
        saves.composition(true);
        setDiscard(true);
        return;
      }
      void leave().catch((e) => report("Close failed", e));
    }
    actions.current = {
      finish,
      resume,
      changed,
      cancel,
      discard: () => {
        if (!saves.busy) {
          void backup.clear();
          void leave().catch((e) => report("Close failed", e));
        }
      },
      link,
      retry: (copy) => void saves.flush(copy),
    };
    draft.track(() => place(el, draft));
    place(el, draft);
    window.addEventListener(
      "vkm-close",
      () => {
        quitting = true;
        if (editor) void finish();
        else if (armed) cancel();
      },
      opts,
    );
    window.addEventListener(
      "beforeunload",
      (e) => {
        if (saves.dirty) {
          e.preventDefault();
          e.returnValue = true;
        }
      },
      opts,
    );
    window.addEventListener(
      "blur",
      () => {
        if (!composing && saves.dirty) void saves.flush();
      },
      opts,
    );
    surface.addEventListener("click", () => void finish(), opts);
    el.addEventListener(
      "compositionstart",
      () => {
        composing = true;
        saves.composition(true);
      },
      opts,
    );
    el.addEventListener(
      "compositionend",
      () => {
        composing = false;
        saves.composition(false);
      },
      opts,
    );
    input.addEventListener("input", changed, opts);
    async function start() {
      if (native) {
        await editing(true);
        if (!live()) {
          await editing(false);
          return;
        }
        armed = true;
      }
      const p = draft.shape ? await draft.data.detail(draft.shape) : undefined;
      if (!live()) return;
      const recovered = await backup.recover(events.signal);
      if (!live()) return;
      if (recovered) input.value = recovered.title;
      const doc = readDoc(recovered ?? p?.card);
      // Reversible first conversion of an existing v1 note.
      if (p?.card)
        draft.loaded({
          ...p,
          card: p.card.document
            ? p.card
            : serialize(readDoc(p.card), p.card.title, p.card.revision),
        });
      editor = new EditorView(host.current!, {
        state: EditorState.create({
          schema,
          doc,
          plugins: [
            history({ depth: 100 }),
            ...shortcuts(),
            highlights(),
            keymap(bindings(link)),
          ],
        }),
        attributes: {
          role: "textbox",
          "aria-label": "Card text",
          "aria-multiline": "true",
          dir: "auto",
        },
        transformPastedHTML: sanitize,
        handleKeyDown: (_, e) => {
          if (e.key === "Enter" && !e.shiftKey && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void finish(true);
            return true;
          }
          return false;
        },
        handleDOMEvents: {
          paste: (_, e) => {
            const html = e.clipboardData?.getData("text/html") ?? "";
            if (
              html.length > 512 * 1024 ||
              (e.clipboardData?.getData("text/plain").length ?? 0) > 160 * 1024
            ) {
              e.preventDefault();
              setError("Paste a smaller selection.");
              return true;
            }
            if (/<t[dh]\b/i.test(html)) {
              const template = document.createElement("template");
              template.innerHTML = sanitize(html);
              const cells = template.content.querySelectorAll("td,th");
              if (
                cells.length > 400 ||
                Array.from(cells).some((c) =>
                  ["colspan", "rowspan"].some((name, i) => {
                    const n = Number(c.getAttribute(name) ?? 1);
                    return !Number.isInteger(n) || n < 1 || n > (i ? 40 : 16);
                  }),
                )
              ) {
                e.preventDefault();
                setError("Paste up to 40 rows, 16 columns and 400 cells.");
                return true;
              }
            }
            return false;
          },
          drop: (_, e) => {
            e.preventDefault();
            return true;
          },
          click: (view, e) => {
            if ((e.target as Element).closest("a")) {
              e.preventDefault();
              const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
              if (at)
                view.dispatch(
                  view.state.tr.setSelection(
                    TextSelection.near(view.state.doc.resolve(at.pos)),
                  ),
                );
              link();
              return true;
            }
            return false;
          },
          auxclick: (_, e) => {
            e.preventDefault();
            return true;
          },
        },
        dispatchTransaction(tr) {
          if (!live()) return;
          if (tr.docChanged) {
            try {
              validateTree(tr.doc);
            } catch (e) {
              setError((e as Error).message);
              return;
            }
          }
          editor!.updateState(editor!.state.apply(tr));
          if (tr.docChanged && !tr.getMeta("source")) changed();
          bridge.current?.update?.();
          describe();
        },
      });
      view.current = editor;
      setInstance(editor);
      describe();
      setReady(true);
      report(existing ? "Saved" : "New note");
      if (recovered) saves.change();
      if (existing) editor.focus();
      else input.focus();
    }
    void start().catch((e) => {
      if (live()) report("Unable to open", e);
    });
    return () => {
      events.abort();
      guardNote();
      if (armed) void editing(false);
      saves.dispose();
      backup.dispose();
      draft.track();
      editor?.destroy();
      view.current = null;
      actions.current = null;
    };
  }, [draft, existing, close]);
  const run = (cmd: Command) => {
    const v = view.current;
    if (!v || locked) return;
    cmd(v.state, v.dispatch, v);
    v.focus();
  };
  const [block, alignment, tone, ...active] = format.split(" ");
  const Alignment =
    [AlignLeft, AlignCenter, AlignRight, AlignJustify][
      alignments.indexOf(alignment!)
    ] ?? AlignLeft;
  const applyLink = (href?: string) => {
    run(mark("link", href));
    setUrl(undefined);
  };
  return (
    <div
      role="dialog"
      aria-label="Edit note"
      ref={root}
      className="rich-note"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          if (url !== undefined) {
            setUrl(undefined);
            view.current?.focus();
          } else if (discard) actions.current?.resume();
          else actions.current?.cancel();
        } else if (
          (e.metaKey || e.ctrlKey) &&
          e.key === "Enter" &&
          !e.shiftKey &&
          url === undefined
        ) {
          e.preventDefault();
          void actions.current?.finish(true);
        }
      }}
    >
      <div className="note-title">
        <input
          ref={title}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && view.current) {
              e.preventDefault();
              view.current.focus();
            }
          }}
          aria-label="Title"
          placeholder="Untitled"
          defaultValue={draft.shape?.card?.title}
          readOnly={!ready || locked}
        />
        <button
          title="Close (Esc)"
          aria-label="Close note"
          onClick={() => actions.current?.cancel()}
        >
          <X />
        </button>
      </div>
      {instance && (
        <Advanced
          v={instance}
          draft={draft}
          locked={locked}
          bridge={bridge}
          change={() => actions.current?.changed()}
          finish={() => actions.current!.finish()}
        />
      )}
      <div className="note-scroll" ref={host} />
      <fieldset
        aria-label="Formatting"
        disabled={!ready || locked}
        className="note-format"
        onMouseDown={(e) => {
          if ((e.target as Element).closest("button")) e.preventDefault();
        }}
      >
        <select
          aria-label="Text style"
          value={block}
          onChange={(e) => run(structure(e.target.value))}
        >
          <option value="paragraph">Text</option>
          {[1, 2, 3].map((n) => (
            <option key={n} value={"h" + n}>
              H{n}
            </option>
          ))}
        </select>
        {buttons.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-label={label}
            title={label}
            aria-pressed={active.includes(key)}
            onClick={() =>
              key === "link"
                ? actions.current?.link()
                : run(schema.marks[key] ? mark(key) : structure(key))
            }
          >
            <Icon />
          </button>
        ))}
        <label title="Text color" data-tone={tone}>
          <Palette />
          <select
            aria-label="Text color"
            value={tone ?? "default"}
            onChange={(e) =>
              run(
                mark(
                  "color",
                  e.target.value === "default" ? undefined : e.target.value,
                ),
              )
            }
          >
            <option disabled value="">
              Color
            </option>
            <option value="default">Default</option>
            {tones.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label title="Alignment">
          <Alignment />
          <select
            aria-label="Alignment"
            value={alignment}
            onChange={(e) => run(align(e.target.value))}
          >
            {alignments.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <button
          title="Clear formatting"
          aria-label="Clear formatting"
          onClick={() => run(clear)}
        >
          <RemoveFormatting />
        </button>
      </fieldset>
      {url !== undefined && (
        <form
          className="note-link"
          onSubmit={(e) => {
            e.preventDefault();
            const href = safeURL(url.trim());
            if (href) applyLink(href);
            else setInvalid(true);
          }}
        >
          <input
            aria-label="Link URL"
            autoFocus
            placeholder="https://…"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setInvalid(false);
            }}
          />
          <button>Apply link</button>
          <button type="button" onClick={() => applyLink()}>
            Unlink
          </button>
          {invalid && (
            <span role="alert">Enter a valid HTTP or HTTPS address.</span>
          )}
        </form>
      )}
      <div className="note-footer">
        {discard ? (
          <>
            <span>Discard unsaved changes?</span>
            <button onClick={() => actions.current?.resume()}>
              Keep editing
            </button>
            <button
              onClick={() => {
                actions.current?.discard();
              }}
            >
              Discard
            </button>
          </>
        ) : (
          <>
            <span aria-live="polite">
              {error ? <CloudOff /> : status === "Saved" ? <Check /> : null}
              {status}
            </span>
            {near && !error && <span>Near 160 KiB. Split long notes.</span>}
            {error && <span role="alert">{error}</span>}
            {status === "Save failed" && (
              <>
                <button onClick={() => actions.current?.retry(false)}>
                  Retry
                </button>
                <button onClick={() => actions.current?.retry(true)}>
                  Save as copy
                </button>
              </>
            )}
            <button
              className="primary"
              disabled={!ready || locked}
              onClick={() => void actions.current?.finish(true)}
            >
              {existing ? "Save" : "Add card"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
