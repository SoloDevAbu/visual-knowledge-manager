// At most one writer. Acknowledgement covers only the captured generation.
export class Autosave {
  private timer?: ReturnType<typeof setTimeout>;
  private first?: number;
  private flight?: Promise<boolean>;
  private generation = 0;
  private saved = 0;
  private stopped = false;
  private composing = false;
  private failed = false;
  constructor(
    private persist: (copy: boolean) => Promise<void>,
    private report: (state: string, error?: unknown) => void,
  ) {}
  get dirty() {
    return this.saved !== this.generation;
  }
  get busy() {
    return !!this.flight;
  }
  change() {
    if (this.stopped) return;
    this.generation++;
    this.first ??= performance.now();
    if (!this.failed && !this.flight) this.schedule();
  }
  composition(active: boolean) {
    this.composing = active;
    if (active) clearTimeout(this.timer);
    else if (this.dirty && !this.flight && !this.failed) this.schedule();
  }
  private schedule() {
    clearTimeout(this.timer);
    if (this.composing) return;
    this.report("Unsaved");
    this.timer = setTimeout(
      () => void this.flush(),
      Math.max(0, Math.min(650, 3000 - (performance.now() - this.first!))),
    );
  }
  async flush(copy = false): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.stopped || this.composing) return false;
    if (this.flight) {
      if (!(await this.flight)) return false;
      return this.flush(copy);
    }
    if (!this.dirty) return true;
    this.first = undefined;
    const sent = this.generation;
    this.report("Saving…");
    this.flight = Promise.resolve()
      .then(() => this.persist(copy))
      .then(
        () => {
          this.saved = sent;
          this.failed = false;
          if (!this.stopped) {
            if (this.dirty) this.schedule();
            else this.report("Saved");
          }
          return true;
        },
        (e) => {
          this.failed = true;
          if (!this.stopped) this.report("Save failed", e);
          return false;
        },
      )
      .finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }
  dispose() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
