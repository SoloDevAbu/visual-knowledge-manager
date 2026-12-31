import type { Draft } from "../canvas/Tools";
import type { Card } from "../canvas/geometry";
import { Journal } from "./checkpoint";

export class NoteDraft {
  private journal?: Journal;
  private copy = false;
  constructor(
    private draft: Draft,
    private read: () => Card,
    private warn: () => void,
  ) {
    if (draft.data.native) this.journal = this.create();
  }
  private create() {
    return new Journal(
      { ...this.draft.data.target, item: this.draft.shape?.item },
      this.warn,
    );
  }
  async recover(signal: AbortSignal) {
    const draft = await this.journal?.restore(signal);
    if (draft?.kind === "rich") {
      this.copy = true;
      return draft;
    }
  }
  change(now = false) {
    this.journal?.change(() => {
      const { title, text, revision, document } = this.read();
      return { kind: "rich", title, text, revision, document };
    }, now);
  }
  async save(copy: boolean) {
    const item = this.draft.shape?.item;
    const write = () => this.draft.save(this.read(), copy || this.copy);
    if (!this.journal) return write();
    try {
      const changed = await this.journal.save(write);
      this.copy = false;
      if (item !== this.draft.shape?.item) {
        await this.journal.clear();
        this.journal = this.create();
        this.journal.begin();
        if (changed) this.change(true);
      }
    } catch (e) {
      this.change(true);
      throw e;
    }
  }
  clear() {
    return this.journal?.clear();
  }
  dispose() {
    this.journal?.dispose();
  }
}
