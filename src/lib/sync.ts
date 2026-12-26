/**
 * The single synchronisation loop of a room client. At most one request is ever
 * in flight; wake-ups that arrive meanwhile collapse into one follow-up.
 */
export type LinkState = "online" | "reconnecting" | "offline";

export interface SyncOptions {
  /** Performs one synchronisation. Throwing means "try again later". */
  run(signal: AbortSignal): Promise<void>;
  /** Milliseconds until the next run, or null to sleep until poked. */
  interval(): number | null;
  onLink?(state: LinkState): void;
  isOnline?(): boolean;
  timeoutMs?: number;
  random?(): number;
}

export function backoffMs(failures: number, random: number): number {
  const base = Math.min(10_000, 700 * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.7 + random * 0.6));
}

export class SyncCoordinator {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private again = false;
  private stopped = false;
  private failures = 0;

  constructor(private readonly options: SyncOptions) {}

  /** Run now (or immediately after the request already in flight). */
  poke(): void {
    if (this.stopped) return;
    if (this.controller) {
      this.again = true;
      return;
    }
    this.clear();
    void this.cycle();
  }

  stop(): void {
    this.stopped = true;
    this.clear();
    this.controller?.abort();
  }

  get busy(): boolean {
    return this.controller !== null;
  }

  private clear() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async cycle(): Promise<void> {
    if (this.stopped || this.controller) return;
    if (this.options.isOnline && !this.options.isOnline()) {
      this.options.onLink?.("offline");
      return; // the "online" event pokes us back
    }
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 8_000);
    let next: number | null;
    try {
      await this.options.run(controller.signal);
      this.failures = 0;
      if (!this.stopped) this.options.onLink?.("online");
      next = this.options.interval();
    } catch {
      this.failures++;
      if (!this.stopped) {
        this.options.onLink?.(this.options.isOnline?.() === false ? "offline" : "reconnecting");
      }
      next = backoffMs(this.failures, (this.options.random ?? Math.random)());
    } finally {
      clearTimeout(timeout);
      this.controller = null;
    }
    if (this.stopped) return;
    if (this.again) {
      this.again = false;
      next = 0;
    }
    if (next !== null) this.timer = setTimeout(() => void this.cycle(), next);
  }
}
