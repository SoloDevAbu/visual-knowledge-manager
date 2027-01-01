import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Clipboard, FilePlus, Link, StickyNote, Text, X } from "lucide-react";
import {
  dismiss,
  pick,
  save,
  targets,
  type Draft,
  type Selection,
  type Targets,
} from "../native/capture";
import { useCaptureDraft } from "../drafts/capture";
import "../style.css";
import "./capture.css";

const modes = [
  ["note", "Note", StickyNote],
  ["text", "Text", Text],
  ["bookmark", "Link", Link],
  ["file", "File", FilePlus],
] as const;
const modifier = navigator.platform.includes("Mac") ? "⌘" : "Ctrl";
const link = /^https?:\/\/\S+$/i;
const bytes = (value: string) => new TextEncoder().encode(value).length;
const identity = () => crypto.randomUUID().replaceAll("-", "");

const dark = matchMedia("(prefers-color-scheme: dark)");
function syncTheme() {
  document.querySelector("main")!.dataset.theme = dark.matches
    ? "dark"
    : "light";
}
function Capture() {
  const [id, setId] = useState(identity);
  const [kind, setKind] = useState<Draft["kind"]>("note");
  const [file, setFile] = useState<Selection | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [list, setList] = useState<Targets>();
  const [board, setBoard] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [more, setMore] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const ticket = useRef(0);
  const hidden = useRef(false);
  const endSession = useCaptureDraft(
    { id, kind, title, body },
    setId,
    setKind,
    setTitle,
    setBody,
    setBoard,
    setTags,
    setError,
  );
  const workspace = list?.selected;
  const isFile = kind === "file";

  function load(w: string | null, offset = 0) {
    setLoading(true);
    setError("");
    void fetchPage(w, offset);
  }
  async function fetchPage(w: string | null, offset: number) {
    const request = ++ticket.current;
    try {
      const page = await targets(w, offset);
      if (request !== ticket.current) return;
      setMore(
        [page.workspaces, page.boards, page.tags].some(
          (rows) => rows.length === 40,
        )
          ? offset + 40
          : 0,
      );
      if (!offset) {
        setList(page);
        setTags([]);
        setBoard(
          page.last?.workspace === page.selected ? (page.last.board ?? "") : "",
        );
      } else {
        setList(
          (prev) =>
            prev && {
              ...prev,
              workspaces: [...prev.workspaces, ...page.workspaces],
              boards: [...prev.boards, ...page.boards],
              tags: [...prev.tags, ...page.tags],
            },
        );
      }
    } catch {
      if (request === ticket.current)
        setError("Cannot load destinations. Retry.");
    } finally {
      if (request === ticket.current) setLoading(false);
    }
  }

  function attach(selection: Selection | null) {
    if (!selection) return setError("Drop one local file at a time.");
    if (body) return setError("Save or clear text to attach a file.");
    setError("");
    setFile(selection);
    setKind("file");
  }
  async function chooseFile() {
    if (body) return setError("Save or clear text to attach a file.");
    setBusy(true);
    try {
      const selected = await pick();
      if (selected) attach(selected);
    } catch {
      setError("Choose another file.");
    } finally {
      setBusy(false);
    }
  }

  // Only a button gesture can ask the webview to read text. Standard paste
  // remains available on platforms that block the browser clipboard API.
  async function paste() {
    setBusy(true);
    try {
      const text = (await navigator.clipboard.readText()).replace(
        /\r\n?/g,
        "\n",
      );
      if (!text.trim()) return setError("Copy some text or a URL first.");
      if (bytes(body + text) > 65536) return setError("Copy up to 64 KiB.");
      if (!body && link.test(text.trim())) setKind("bookmark");
      setBody(body + text);
      setError("");
    } catch {
      setError("Copy selected text, then press " + modifier + "+V.");
    } finally {
      // Re-enable before focus. A next-frame callback can steal a title edit.
      flushSync(() => setBusy(false));
      editor.current?.focus();
    }
  }

  async function close() {
    if (hidden.current) return;
    ticket.current++;
    setList(undefined);
    setBusy(true);
    await endSession();
    setId(identity());
    setKind("note");
    setBody("");
    setTitle("");
    setTags([]);
    setFile(null);
    setError("");
    setDiscard(false);
    hidden.current = true;
    try {
      await dismiss();
    } catch {
      hidden.current = false;
      setError("Could not close. Retry with Esc.");
    } finally {
      setBusy(false);
    }
  }

  const ready =
    workspace &&
    !busy &&
    !loading &&
    (isFile ? file : body.trim() || (kind === "note" && title.trim()));
  async function submit() {
    if (!ready || !workspace) return;
    if (bytes(body) > 65536 || bytes(title) > 256)
      return setError("Use up to 256 bytes for the title and 64 KiB for text.");
    if (kind === "bookmark" && !link.test(body.trim()))
      return setError("Use a single http or https URL.");
    const fallback =
      kind === "text" || kind === "note"
        ? Array.from(body.trim().split("\n")[0] ?? "")
            .slice(0, 55)
            .join("")
            .replaceAll("\t", " ")
        : "";
    setBusy(true);
    try {
      await save(
        {
          id,
          kind,
          workspace,
          board: board || null,
          title: title.trim() || fallback,
          body: kind === "bookmark" ? body.trim() : body,
          tags,
        },
        isFile ? file?.token : undefined,
      );
      await close();
    } catch (reason) {
      setError(
        reason === "denied"
          ? "File access expired. Choose the file again."
          : reason === "invalid"
            ? "Check the content, title and destination."
            : "Could not save. Check your destination and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  function cancel() {
    if (busy) return;
    if (!discard && (title || body || file)) setDiscard(true);
    else void close();
  }
  const requestDismiss = useEffectEvent(() => {
    if (!discard && !document.querySelector("dialog[open]")) cancel();
  });
  const drop = useEffectEvent((e: Event) => {
    // Rust has already revoked the previous selection. Commit the new ticket
    // before a keyboard save can observe the old one.
    if (!busy && !document.querySelector("dialog[open]"))
      flushSync(() => attach((e as CustomEvent<Selection | null>).detail));
  });
  const open = useEffectEvent(() => {
    if (hidden.current) {
      hidden.current = false;
      void load(null);
    }
    editor.current?.focus();
  });
  const command = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      document.querySelector("dialog[open]")
    )
      return;
    // Hiding can steal the keyup on WebKit. A fresh Escape on an empty
    // window must still work, but holding a key must never discard or save.
    if (e.repeat && (e.key !== "Escape" || title || body || file)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  });
  useEffect(() => {
    syncTheme();
    dark.addEventListener("change", syncTheme);
    const quit = () => requestDismiss();
    window.addEventListener("vkm-dismiss", quit);
    void fetchPage(null, 0);
    const dropped = (e: Event) => drop(e);
    const show = () => open();
    const key = (e: KeyboardEvent) => command(e);
    window.addEventListener("capture-file", dropped);
    window.addEventListener("capture-show", show);
    window.addEventListener("keydown", key);
    return () => {
      dark.removeEventListener("change", syncTheme);
      window.removeEventListener("vkm-dismiss", quit);
      window.removeEventListener("capture-file", dropped);
      window.removeEventListener("capture-show", show);
      window.removeEventListener("keydown", key);
    };
  }, []);

  return (
    <main
      className="shell capture"
      onInput={() => {
        setDiscard(false);
        setError("");
      }}
    >
      <div className="cap-top">
        <h1>Quick capture</h1>
        {!isFile && (
          <button disabled={busy} onClick={paste} title="Paste copied text">
            <Clipboard />
            Paste
          </button>
        )}
        <button aria-label="Dismiss" disabled={busy} onClick={cancel}>
          <X />
        </button>
      </div>
      <fieldset disabled={busy}>
        <div className="cap-modes">
          {modes.map(([value, label, Icon]) => (
            <button
              key={value}
              aria-pressed={kind === value}
              onClick={() => {
                if (value === "file") void chooseFile();
                else {
                  setFile(null);
                  flushSync(() => setKind(value));
                  setError("");
                  editor.current?.focus();
                }
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
        <div className="cap-entry">
          <input
            aria-label="Title"
            placeholder="Title (optional)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {isFile ? (
            <button className="cap-file" onClick={chooseFile}>
              <FilePlus />
              {file?.name} · Change file
            </button>
          ) : (
            <textarea
              autoFocus
              ref={editor}
              aria-label="Content"
              placeholder={
                kind === "bookmark"
                  ? "https://…"
                  : "Write a thought, paste a selection or drop a file…"
              }
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onPaste={(e) => {
                if (
                  !body &&
                  kind === "note" &&
                  link.test(e.clipboardData.getData("text/plain").trim())
                )
                  setKind("bookmark");
              }}
            />
          )}
        </div>
        <div className="cap-destination">
          <label>
            Workspace
            <select
              disabled={loading}
              value={workspace ?? ""}
              onChange={(e) => void load(e.target.value)}
            >
              {list?.workspaces.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Destination
            <select
              disabled={loading}
              value={board}
              onChange={(e) => setBoard(e.target.value)}
            >
              <option value="">Inbox</option>
              {list?.boards.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="cap-tags">
          <select
            aria-label="Add tag"
            disabled={loading || tags.length >= 32 || !list?.tags.length}
            value=""
            onChange={(e) => setTags([...tags, e.target.value])}
          >
            <option disabled value="">
              + Tag
            </option>
            {list?.tags
              .filter((row) => !tags.includes(row.id))
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
          </select>
          {tags.map((tag) => (
            <button
              key={tag}
              title="Remove tag"
              onClick={() => setTags(tags.filter((t) => t !== tag))}
            >
              {list?.tags.find((row) => row.id === tag)?.name}
              <X />
            </button>
          ))}
          {!!more && (
            <button
              disabled={loading}
              onClick={() => void load(workspace ?? null, more)}
            >
              More destinations & tags
            </button>
          )}
        </div>
      </fieldset>
      <div className="cap-end" aria-live="polite">
        {discard ? (
          <>
            <button
              className="remove"
              disabled={busy}
              onClick={() => void close()}
            >
              Discard
            </button>
            <button
              autoFocus
              onClick={() => {
                setDiscard(false);
                editor.current?.focus();
              }}
            >
              Keep editing
            </button>
          </>
        ) : error ? (
          <span role="alert">
            {error}{" "}
            <button onClick={() => void load(null)}>Reload destinations</button>
          </span>
        ) : (
          <small>
            {loading
              ? "Loading destinations…"
              : !workspace
                ? "Create a workspace in the main window."
                : isFile
                  ? "Managed copy · Original stays in place"
                  : "Esc to dismiss"}
          </small>
        )}
        <button className="primary" disabled={!ready} onClick={submit}>
          Save <kbd>{modifier}+Enter</kbd>
        </button>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Capture />);
