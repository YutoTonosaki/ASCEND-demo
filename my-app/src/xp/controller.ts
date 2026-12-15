import type {
  ProductionXPRepository,
  ProductionXPState,
  SessionXPState,
} from "./sqlite/production";
import type { Summary } from "./sqlite/repository";
import { levelProgress } from "./level";
export type SessionHydration = "pending" | "ready" | "error";
export interface XPView {
  status: ProductionXPState["kind"] | "loading" | "session-unavailable";
  summary: Summary | null;
  stale: boolean;
  busy: boolean;
  error: string | null;
  globalIssues: readonly string[];
  lastSuccessfulReconciliation: string | null;
  sessions: Readonly<Record<string, SessionXPState | { kind: "unavailable" }>>;
}
export const initialXPView = (): XPView => ({
  status: "loading",
  summary: null,
  stale: false,
  busy: false,
  error: null,
  globalIssues: [],
  lastSuccessfulReconciliation: null,
  sessions: {},
});
export type XPPort = Pick<
  ProductionXPRepository,
  | "load"
  | "prepare"
  | "activate"
  | "apply"
  | "reconcile"
  | "sessionState"
  | "close"
>;
/** Root-owned, bounded event drain. No persistence other than the production repository. */
export class XPController {
  view = initialXPView();
  private hydration: SessionHydration = "pending";
  private disposed = false;
  private loadRequested = false;
  private recoveryRequested = false;
  private activationRequested = false;
  private ids = new Set<string>();
  private inspected = new Set<string>();
  private inspectRequested = false;
  private task: Promise<void> | null = null;
  private activating = false;
  constructor(
    private repo: XPPort,
    private publish: (state: XPView) => void,
    private clock = () => new Date().toISOString(),
  ) {}
  private update(patch: Partial<XPView>) {
    if (!this.disposed) {
      this.view = { ...this.view, ...patch };
      this.publish(this.view);
    }
  }
  private accept(state: ProductionXPState) {
    const summary = "summary" in state ? state.summary : null;
    this.update({
      status: state.kind,
      summary: summary ?? this.view.summary,
      stale: !summary && !!this.view.summary,
      error: "error" in state ? state.error : null,
    });
  }
  setHydration(h: SessionHydration) {
    if (this.hydration === h) return this.idle();
    this.hydration = h;
    this.loadRequested = true;
    if (h === "ready") this.recoveryRequested = true;
    return this.drain();
  }
  start() {
    this.loadRequested = true;
    return this.drain();
  }
  retry() {
    this.loadRequested = true;
    this.recoveryRequested = true;
    this.inspectRequested = true;
    return this.drain();
  }
  foreground() {
    return this.retry();
  }
  completed(id: string) {
    this.ids.add(id);
    return this.drain();
  }
  release(id: string) {
    this.inspected.delete(id);
    const sessions = { ...this.view.sessions };
    delete sessions[id];
    this.update({ sessions });
  }
  inspect(id: string) {
    this.inspected.add(id);
    this.inspectRequested = true;
    return this.drain();
  }
  activate() {
    if (this.activating || this.activationRequested) return this.idle();
    this.activationRequested = true;
    return this.drain();
  }
  idle() {
    return this.task ?? Promise.resolve();
  }
  private drain(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.task) return this.task;
    this.task = Promise.resolve()
      .then(async () => {
        this.update({ busy: true });
        while (
          !this.disposed &&
          (this.loadRequested ||
            this.recoveryRequested ||
            this.activationRequested ||
            this.ids.size ||
            this.inspectRequested)
        ) {
          const load = this.loadRequested,
            activate = this.activationRequested;
          let recover = this.recoveryRequested;
          const ids = [...this.ids];
          // A partial apply must not erase a known unknown-calendar/global block.
          if (ids.length && this.view.globalIssues.length) recover = true;
          this.loadRequested = false;
          this.recoveryRequested = false;
          this.activationRequested = false;
          this.ids.clear();
          this.inspectRequested = false;
          try {
            const retryFromCompletion =
              ids.length > 0 &&
              !["active", "evidence-conflict"].includes(this.view.status);
            if (retryFromCompletion) recover = true;
            if (load || activate || retryFromCompletion)
              this.accept(await this.repo.load());
            if (this.disposed) break;
            if (this.hydration !== "ready") {
              this.update({
                status: "session-unavailable",
                stale: !!this.view.summary,
                error: this.hydration,
              });
              continue;
            }
            if (activate) {
              this.activating = true;
              const state = await this.repo.prepare();
              this.accept(state);
              if (
                state.kind === "inactive" ||
                state.kind === "active" ||
                state.kind === "evidence-conflict"
              ) {
                if (this.disposed || this.hydration !== "ready") {
                  this.activating = false;
                  this.update({
                    status: "session-unavailable",
                    stale: !!this.view.summary,
                    error: this.hydration,
                  });
                  continue;
                }
                await this.repo.activate();
                this.accept(await this.repo.load());
                this.recoveryRequested = true;
              }
              this.activating = false;
            }
            if (this.disposed) break;
            if (
              this.view.summary?.activatedAt &&
              ["active", "evidence-conflict"].includes(this.view.status)
            ) {
              if (recover || ids.length) {
                const result = recover
                  ? await this.repo.reconcile()
                  : await this.repo.apply(ids);
                this.update({
                  summary: result.state,
                  stale: false,
                  status:
                    result.state.quarantinedDays || result.globalIssues.length
                      ? "evidence-conflict"
                      : "active",
                  globalIssues: result.globalIssues,
                  error: null,
                  lastSuccessfulReconciliation: this.clock(),
                });
              }
              const sessions = { ...this.view.sessions };
              for (const id of this.inspected) {
                try {
                  sessions[id] = await this.repo.sessionState(id);
                } catch (error) {
                  sessions[id] = { kind: "unavailable" };
                  this.update({
                    status: "temporarily-unavailable",
                    stale: !!this.view.summary,
                    error:
                      error instanceof Error ? error.message : String(error),
                  });
                }
              }
              this.update({
                sessions: Object.fromEntries(
                  Object.entries(sessions).filter(([id]) =>
                    this.inspected.has(id),
                  ),
                ),
              });
            }
          } catch (error) {
            this.activating = false;
            // One bounded read can discover a committed write whose acknowledgment was lost.
            try {
              this.accept(await this.repo.load());
            } catch {
              /* Preserve last confirmed summary. */
            }
            this.update({
              status: ["corrupt-or-unsupported", "migration-required"].includes(
                this.view.status,
              )
                ? this.view.status
                : "temporarily-unavailable",
              stale: !!this.view.summary,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        this.update({ busy: false });
      })
      .finally(() => {
        this.task = null;
        if (
          !this.disposed &&
          (this.loadRequested ||
            this.recoveryRequested ||
            this.activationRequested ||
            this.ids.size ||
            this.inspectRequested)
        )
          void this.drain();
      });
    return this.task;
  }
  progress() {
    return this.view.summary ? levelProgress(this.view.summary.totalXP) : null;
  }
  async stop() {
    this.disposed = true;
    await this.idle();
    await this.repo.close();
  }
}
