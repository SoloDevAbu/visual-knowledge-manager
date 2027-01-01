import { checkpoint, type Checkpoint, type Slot } from "../native/drafts";
import "./drafts.css";

// Resolve only by explicit choice. Closing the prompt defers recovery and
// protects the earlier checkpoint from a new editor session.
function offer(draft: Checkpoint, signal: AbortSignal) {
  return new Promise<string>((resolve) => {
    const rich = draft.kind === "rich";
    const dialog = document.createElement("dialog");
    dialog.className = "draft-offer shell";
    dialog.dataset.theme =
      document.querySelector<HTMLElement>(".shell")?.dataset.theme ?? "";
    const title = document.createElement("h2");
    title.id = "recover-draft";
    title.textContent = rich ? "Unfinished note" : "Unfinished capture";
    dialog.setAttribute("aria-labelledby", title.id);
    const message = document.createElement("p");
    message.textContent = rich
      ? "This local draft may be older than the saved note. Recover a copy to keep both."
      : "Recover the text and review the destination and tags before saving.";
    const sample = document.createElement("pre");
    sample.textContent = [
      draft.title,
      rich ? draft.text : draft.body.slice(0, 320),
    ]
      .filter(Boolean)
      .join("\n");
    const buttons = document.createElement("div");
    for (const [choice, label] of [
      ["accept", rich ? "Recover a copy" : "Recover text"],
      ["later", "Later"],
      ["delete", "Discard draft"],
    ] as const) {
      const b = document.createElement("button");
      b.textContent = label;
      if (choice === "accept") b.className = "primary";
      b.onclick = () => dialog.close(choice);
      buttons.append(b);
    }
    dialog.append(title, message, sample, buttons);
    const stop = () => dialog.close("later");
    signal.addEventListener("abort", stop, { once: true });
    dialog.onclose = () => {
      signal.removeEventListener("abort", stop);
      dialog.remove();
      resolve(dialog.returnValue);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

export class Journal {
  private timer?: ReturnType<typeof setTimeout>;
  private first?: number;
  private token: number[] | null = null;
  private active = false;
  private chain = Promise.resolve();
  private generation = 0;

  constructor(
    private target: Slot,
    private warn: () => void,
  ) {}

  begin() {
    this.active = true;
  }
  async restore(signal: AbortSignal, canOffer = () => true) {
    try {
      const row = await checkpoint<{
        token: number[];
        draft: Checkpoint;
      } | null>(this.target, { op: "read" });
      if (signal.aborted) return;
      this.active = true;
      if (!row) return;
      if (!canOffer()) {
        this.active = false;
        return;
      }
      this.token = row.token;
      const choice = await offer(row.draft, signal);
      if (choice === "accept") return row.draft;
      if (choice === "delete") await this.clear();
      else this.active = false;
    } catch {
      this.active = false;
      if (!signal.aborted) this.warn();
    }
  }
  private queue(task: () => Promise<void>) {
    this.chain = this.chain.then(task).catch(this.warn);
    return this.chain;
  }
  private cancel() {
    clearTimeout(this.timer);
    this.first = undefined;
  }
  change(read: () => Checkpoint | null, now = false) {
    this.generation++;
    if (!this.active) return;
    clearTimeout(this.timer);
    this.first ??= performance.now();
    const save = () => {
      this.cancel();
      try {
        const draft = read();
        if (!draft) {
          void this.clear();
          return;
        }
        const target = this.target;
        void this.queue(async () => {
          this.token = await checkpoint<number[]>(target, {
            op: "write",
            expected: this.token,
            draft,
          });
        });
      } catch {
        this.warn();
      }
    };
    if (now) save();
    else
      this.timer = setTimeout(
        save,
        Math.min(450, Math.max(0, 2300 - (performance.now() - this.first))),
      );
  }
  async save(write: () => Promise<void>) {
    const sent = this.generation;
    await write();
    if (this.generation === sent) await this.clear();
    return this.generation !== sent;
  }
  clear() {
    this.cancel();
    if (!this.active) return this.chain;
    return this.queue(async () => {
      if (!this.token) return;
      await checkpoint(this.target, { op: "clear", expected: this.token });
      this.token = null;
    });
  }
  dispose() {
    this.cancel();
  }
}
