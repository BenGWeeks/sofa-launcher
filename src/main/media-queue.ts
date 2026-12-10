/**
 * One queue for every decision that pauses or plays media behind the app in front: the
 * background rule (background-player.ts: leaves, sweeps, the strip, the remote's Play/Pause on
 * Home) and the voice hold (media-hold.ts: hold and release). One job at a time, so none of them
 * can act in the middle of another.
 *
 * A job asked with `settle` (the background rule's) starts only once Sofa's navigation has
 * settled (AppManager.navigating: an open, Home, Menu, Back, screen-in-screen), so it never sees
 * the app in front half-changed. While one waits, jobs without `settle` (the voice hold's: a
 * navigation may wait on them) still run. No job waits for longer than `maxWaitMs`: after that it
 * runs anyway, and its own guards refuse to send anything while navigation is still under way.
 */
export interface Navigation {
  /** Navigations under way now. */
  navigating(): number;
  /** Resolves when no navigation is under way. */
  settled(): Promise<void>;
}

interface Job {
  task: () => Promise<unknown>;
  settle: boolean;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

export class MediaQueue {
  private jobs: Job[] = [];
  private running = false;
  private wake: (() => void) | null = null;

  constructor(
    private readonly navigation?: Navigation,
    private readonly maxWaitMs = 5000,
    private readonly log: (line: string) => void = () => undefined,
  ) {}

  /** Run `task` in turn. `settle`: not before navigation has settled (see above). Never blocks the jobs after it on a rejection. */
  run<T>(task: () => Promise<T>, options: { settle?: boolean } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.jobs.push({ task, settle: options.settle ?? false, resolve: resolve as (value: unknown) => void, reject });
      this.wake?.();
      // Never started inside the caller's own turn: what it does right after asking comes first.
      queueMicrotask(() => void this.pump());
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.jobs.length) {
        let index = this.jobs.findIndex((job) => !job.settle || !this.navigation || this.navigation.navigating() === 0);
        if (index < 0) {
          const outcome = await this.waitForSettle();
          if (outcome === 'woken' || outcome === 'settled') continue;
          this.log('Media queue: navigation still under way after waiting: running the next job (it sends nothing while it lasts)');
          index = 0;
        }
        const [job] = this.jobs.splice(index, 1);
        try { job!.resolve(await job!.task()); } catch (error) { job!.reject(error); }
      }
    } finally {
      this.running = false;
    }
  }

  private waitForSettle(): Promise<'settled' | 'woken' | 'timeout'> {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => finish('timeout'), this.maxWaitMs);
      const finish = (outcome: 'settled' | 'woken' | 'timeout') => {
        if (done) return; // a later wait owns `wake` now
        done = true;
        clearTimeout(timer);
        this.wake = null;
        resolve(outcome);
      };
      this.wake = () => finish('woken');
      void this.navigation!.settled().then(() => finish('settled'));
    });
  }
}
