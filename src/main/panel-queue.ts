/**
 * The slide-up panel's transitions, one at a time: opening it (the menu or the screen-in-screen
 * pop-up), switching its view, returning from it to the app (Back), and a start chosen in the
 * pop-up. Each is a step. A new step supersedes every step queued or running before it: newest
 * wins. A superseded step that is running stops at its next `step.wait()` (it throws
 * `Superseded`), so it does nothing more: no show, focus, hide, camera raise, toast or keyboard.
 * Only then does the next step start. A hide that happens at once (an action handing the focus
 * on, the panel losing focus, Home) supersedes in the same way, with `supersede()`.
 *
 * Something a superseded step had set going natively (an app opening, the pair being arranged)
 * may still finish afterwards and take the focus. `later()` queues its clean-up behind whatever
 * is queued now, and `settle()` / `reassert()` give the focus back to where the last finished
 * transition left it, unless anything newer has happened since.
 */
export class Superseded extends Error {
  constructor() { super('Superseded by a newer panel transition'); }
}

const SUPERSEDED = Symbol('superseded');

export interface PanelStep {
  /** Still the newest: nothing has superseded it. */
  readonly live: boolean;
  /** Waits for `promise`, unless this step is superseded first: then throws `Superseded` (at once). */
  wait<T>(promise: Promise<T>): Promise<T>;
  /** Throws `Superseded` if this step is no longer the newest. */
  check(): void;
}

export class PanelQueue {
  private token = 0;
  private tail: Promise<void> = Promise.resolve();
  private running = 0;
  private leftovers = 0;
  private changed = PanelQueue.signal();
  /** Where the last finished transition left the focus, for `reassert()`; valid while nothing newer has happened. */
  private settled: { token: number; refocus: (still: () => boolean) => Promise<void> } | null = null;

  private static signal(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  }

  /** A step is running (the panel is in transition). */
  get busy(): boolean { return this.running > 0; }

  /**
   * Something a superseded step set going (an app opening, the pair being arranged) has not
   * finished, or its clean-up has not run: a window it activates is expected, and the focus is
   * reasserted after it (`afterLeftover`), so losing the focus to it is no reason to hide the panel.
   */
  get leftoverPending(): boolean { return this.leftovers > 0; }

  /** When every step queued now (clean-ups included) has finished. */
  whenIdle(): Promise<void> { return this.tail; }

  /** The newest transition's number. */
  get current(): number { return this.token; }

  /** Supersedes everything queued or running; returns the new number. */
  supersede(): number {
    this.token++;
    const was = this.changed;
    this.changed = PanelQueue.signal();
    was.resolve();
    return this.token;
  }

  private step(token: number): PanelStep {
    const live = () => token === this.token;
    const check = () => { if (!live()) throw new Superseded(); };
    return {
      get live() { return live(); },
      check,
      wait: async <T>(promise: Promise<T>): Promise<T> => {
        check();
        // Superseding resolves `changed`: the wait ends then, whatever `promise` is still doing.
        try {
          return await Promise.race([promise, this.changed.promise.then(() => SUPERSEDED)]) as T;
        } finally {
          // A late rejection belongs to the old step too.
          check();
        }
      },
    };
  }

  /**
   * Queues a step that supersedes all before it. Resolves with its result, or null if it was
   * superseded before or while it ran. Its other errors are passed on.
   */
  run<T>(body: (step: PanelStep) => Promise<T>): Promise<T | null> {
    return this.enqueue(this.supersede(), body);
  }

  /**
   * Queues a clean-up behind every step queued now, without superseding them: it runs in its turn
   * (and is superseded, like any step, by anything newer while it runs).
   */
  later(body: (step: PanelStep) => Promise<void>): Promise<void> {
    return this.enqueue(null, body).then(() => undefined);
  }

  /** `token`: the step's own number, or null to take the newest when its turn comes. */
  private enqueue<T>(token: number | null, body: (step: PanelStep) => Promise<T>): Promise<T | null> {
    const result = this.tail.then(async () => {
      const step = this.step(token ?? this.token);
      if (!step.live) return null;
      this.running++;
      try { return await body(step); }
      catch (error) { if (error instanceof Superseded) return null; throw error; }
      finally { this.running--; }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  /**
   * The newest finished transition (a panel step, or Home) has left the focus where `refocus`
   * puts it again.
   */
  settle(refocus: (still: () => boolean) => Promise<void>): void {
    this.settled = { token: this.token, refocus };
  }

  /**
   * `work`, set going by a step that was then superseded, may still take the focus when it ends.
   * Once it has ended (however), `cleanup` runs in the queue's turn; it is expected to undo the
   * work and `reassert()`, waiting with `step.wait` so that a newer press supersedes it.
   */
  afterLeftover(work: Promise<unknown>, cleanup: (step: PanelStep) => Promise<void>): void {
    this.leftovers++;
    void work.then(() => undefined, () => undefined)
      .then(() => this.later(cleanup))
      .catch(() => undefined)
      .finally(() => { this.leftovers--; });
  }

  /**
   * Puts the focus back where the last finished transition left it, if nothing newer has
   * happened since (a newer step or hide decides the focus itself).
   */
  async reassert(): Promise<void> {
    const settled = this.settled;
    // `still`: for a refocus that must look first (an app's window): nothing newer meanwhile.
    if (settled && settled.token === this.token) await settled.refocus(() => this.settled === settled && settled.token === this.token);
  }
}
