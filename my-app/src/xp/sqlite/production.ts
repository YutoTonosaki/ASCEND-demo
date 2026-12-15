import type { StorageAdapter } from "../../storage";
import { withStorageQueue } from "../../storage/queue";
import { readSessionData } from "../../storage/session-repository";
import { XP_KEY } from "../../storage/xp-repository";
import { parseXPData } from "../activation";
import { newId } from "../../training/plans";
import { canonical, sha256 } from "../v3/codec";
import { project, fingerprint, eligible } from "./evidence";
import { check, XPValidationError, type LabDatabase } from "./database";
import {
  SQLiteXPRepository,
  type Summary,
  type Reconciliation,
} from "./repository";
import type { XPActivation } from "../types";
export const PRODUCTION_XP_DATABASE = "ascend-experience.db";
export function authorizeProductionName(name: string): void {
  check(
    name === PRODUCTION_XP_DATABASE,
    "Production XP database identity mismatch",
  );
}
interface Authority {
  version: 3;
  backend: "sqlite";
  database: typeof PRODUCTION_XP_DATABASE;
  identity: string;
  state: "preparing" | "ready";
}
export type ProductionXPState =
  | { kind: "uninitialized" }
  | { kind: "migration-required"; legacyVersion: 1 | 2; fingerprint: string }
  | { kind: "migration-interrupted"; identity: string }
  | { kind: "inactive" | "active" | "evidence-conflict"; summary: Summary }
  | {
      kind: "temporarily-unavailable" | "corrupt-or-unsupported";
      error: string;
    };
function authority(raw: string): Authority {
  const v = JSON.parse(raw);
  check(
    v &&
      Object.keys(v).sort().join() ===
        "backend,database,identity,state,version" &&
      v.version === 3 &&
      v.backend === "sqlite" &&
      v.database === PRODUCTION_XP_DATABASE &&
      typeof v.identity === "string" &&
      v.identity.length > 0 &&
      v.identity.length <= 150 &&
      ["preparing", "ready"].includes(v.state),
    "Invalid XP authority marker",
  );
  return v;
}
export type SessionXPState =
  | { kind: "inactive" | "excluded" | "pending" | "conflict" }
  | { kind: "saved"; eligibleSets: number; dayXP: number };
export interface XPTiming {
  operation: string;
  queueWaitMs: number;
  workMs: number;
}
/** Durable production boundary; UI can submit only identities, never actual evidence. */
export class ProductionXPRepository {
  private db: LabDatabase | null = null;
  private sql: SQLiteXPRepository | null = null;
  constructor(
    private adapter: StorageAdapter<string>,
    private open: () => Promise<LabDatabase>,
    private clock = () => new Date().toISOString(),
    private onTiming?: (timing: XPTiming) => void,
  ) {}
  private queued<T>(operation: string, work: () => Promise<T>): Promise<T> {
    const queuedAt = performance.now();
    return withStorageQueue(this.adapter, async () => {
      const started = performance.now();
      try {
        return await work();
      } finally {
        this.onTiming?.({
          operation,
          queueWaitMs: started - queuedAt,
          workMs: performance.now() - started,
        });
      }
    });
  }
  private async connection(): Promise<LabDatabase> {
    if (!this.db) {
      const db = await this.open();
      try {
        authorizeProductionName(db.name);
      } catch (e) {
        await db.close();
        throw e;
      }
      this.db = db;
      this.sql = new SQLiteXPRepository(db, authorizeProductionName);
    }
    return this.db;
  }
  private async identity(marker: Authority): Promise<void> {
    const db = await this.connection();
    await db.transaction(async (tx) => {
      const rows = await tx.all<{ identity: string }>(
        "SELECT identity FROM xp_authority",
      );
      check(
        rows.length === 1 && rows[0].identity === marker.identity,
        "XP SQLite authority identity missing or inconsistent",
      );
    }, true);
  }
  private async ready(): Promise<Authority> {
    const raw = await this.adapter.read(XP_KEY);
    check(raw !== null, "XP storage is uninitialized");
    const marker = authority(raw);
    check(marker.state === "ready", "XP storage preparation is incomplete");
    await this.identity(marker);
    await this.sql!.read();
    return marker;
  }
  private failure(error: unknown): ProductionXPState {
    return {
      kind:
        error instanceof XPValidationError
          ? "corrupt-or-unsupported"
          : "temporarily-unavailable",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  private async stateLocked(): Promise<ProductionXPState> {
    let raw: string | null;
    try {
      raw = await this.adapter.read(XP_KEY);
    } catch (e) {
      return this.failure(e);
    }
    if (raw === null) return { kind: "uninitialized" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        kind: "corrupt-or-unsupported",
        error: "XP storage is unreadable; original bytes preserved",
      };
    }
    if ((parsed as { version?: number })?.version !== 3) {
      try {
        const legacy = parseXPData(raw);
        check(legacy.activation);
        return {
          kind: "migration-required",
          legacyVersion: legacy.version,
          fingerprint: sha256(raw),
        };
      } catch {
        return {
          kind: "corrupt-or-unsupported",
          error: "Unsupported or invalid legacy XP; original bytes preserved",
        };
      }
    }
    try {
      const marker = authority(raw);
      if (marker.state === "preparing")
        return { kind: "migration-interrupted", identity: marker.identity };
      await this.ready();
      const summary = await this.sql!.read();
      return {
        kind: summary.quarantinedDays
          ? "evidence-conflict"
          : summary.activatedAt
            ? "active"
            : "inactive",
        summary,
      };
    } catch (e) {
      return this.failure(e);
    }
  }
  load(): Promise<ProductionXPState> {
    return this.queued("load", () => this.stateLocked());
  }
  inspect(): Promise<ProductionXPState> {
    return this.load();
  }
  prepare(): Promise<ProductionXPState> {
    return this.queued("prepare", async () => {
      const state = await this.stateLocked();
      if (
        state.kind !== "uninitialized" &&
        state.kind !== "migration-interrupted"
      )
        return state;
      try {
        const db = await this.connection();
        let marker: Authority;
        if (state.kind === "uninitialized") {
          const tables = await db.transaction(
            (tx) =>
              tx.all(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
              ),
            true,
          );
          check(
            tables.length === 0,
            "Existing SQLite data without XP authority; initialization blocked",
          );
          marker = {
            version: 3,
            backend: "sqlite",
            database: PRODUCTION_XP_DATABASE,
            identity: newId(),
            state: "preparing",
          };
          await this.adapter.write(XP_KEY, canonical(marker));
          check(
            (await this.adapter.read(XP_KEY)) === canonical(marker),
            "XP authority preparation readback failed",
          );
        } else {
          marker = authority((await this.adapter.read(XP_KEY))!);
        }
        await this.sql!.initialize();
        const summary = await this.sql!.read();
        check(
          summary.activatedAt === null &&
            summary.receipts === 0 &&
            summary.sets === 0 &&
            summary.totalXP === 0 &&
            summary.quarantinedDays === 0,
          "Unexpected data in uncommitted XP database",
        );
        await db.transaction(async (tx) => {
          await tx.run(
            "CREATE TABLE IF NOT EXISTS xp_authority (identity TEXT PRIMARY KEY NOT NULL)",
          );
          const rows = await tx.all<{ identity: string }>(
            "SELECT identity FROM xp_authority",
          );
          check(
            rows.length <= 1 &&
              (!rows.length || rows[0].identity === marker.identity),
            "Conflicting XP SQLite origin",
          );
          if (!rows.length)
            await tx.run("INSERT INTO xp_authority VALUES (?)", [
              marker.identity,
            ]);
        });
        await this.identity(marker);
        await this.sql!.audit();
        check(
          (await this.adapter.read(XP_KEY)) === canonical(marker),
          "XP authority changed before publication",
        );
        const committed: Authority = { ...marker, state: "ready" };
        await this.adapter.write(XP_KEY, canonical(committed));
        check(
          (await this.adapter.read(XP_KEY)) === canonical(committed),
          "XP authority commit readback failed",
        );
        return this.stateLocked();
      } catch (e) {
        return this.failure(e);
      }
    });
  }
  activate(): Promise<XPActivation> {
    return this.queued("activate", async () => {
      await this.ready();
      const current = await this.sql!.read();
      // A repeat uses the original boundary even if the clock or history is unavailable.
      const sessions = current.activatedAt
        ? null
        : await readSessionData(this.adapter);
      const input = current.activatedAt
        ? { activatedAt: current.activatedAt, excludedSessionIds: [] }
        : {
            activatedAt: this.clock(),
            excludedSessionIds: sessions!.completed.map((s) => s.id).sort(),
          };
      const saved = await this.sql!.activate(input);
      await this.sql!.read();
      const readback = await this.db!.transaction(async (tx) => {
        const rows = await tx.all<{ activated_at: string }>(
          "SELECT activated_at FROM xp_activation",
        );
        const ids = await tx.all<{ session_id: string }>(
          "SELECT session_id FROM xp_excluded_sessions ORDER BY session_id",
        );
        check(rows.length === 1, "XP activation readback missing");
        return {
          activatedAt: rows[0].activated_at,
          excludedSessionIds: ids.map((r) => r.session_id),
        };
      }, true);
      check(
        canonical(readback) === canonical(saved),
        "XP activation readback mismatch",
      );
      return readback;
    });
  }
  reconcile(): Promise<Reconciliation> {
    return this.queued("reconcile", async () => {
      await this.ready();
      const sessions = await readSessionData(this.adapter);
      const known = await this.db!.transaction(
        (tx) =>
          tx.all<{ session_id: string }>(
            "SELECT session_id FROM xp_session_receipts",
          ),
        true,
      );
      const ids = new Set(sessions.completed.map((s) => s.id));
      return this.confirmAward(
        await this.sql!.apply([
          ...sessions.completed.map((session) => ({
            kind: "session" as const,
            session,
          })),
          ...known
            .filter((r) => !ids.has(r.session_id))
            .map((r) => ({
              kind: "missing" as const,
              sessionId: r.session_id,
            })),
        ]),
      );
    });
  }
  apply(sessionIds: readonly string[]): Promise<Reconciliation> {
    const ids = [...new Set(sessionIds)];
    return this.queued("apply", async () => {
      await this.ready();
      const sessions = await readSessionData(this.adapter);
      return this.confirmAward(
        await this.sql!.apply(
          ids.map((id) => {
            const session = sessions.completed.find((s) => s.id === id);
            if (!session) return { kind: "missing" as const, sessionId: id };
            return { kind: "session" as const, session };
          }),
        ),
      );
    });
  }
  private async confirmAward(result: Reconciliation): Promise<Reconciliation> {
    const saved = await this.sql!.read();
    check(
      canonical(saved) === canonical(result.state),
      "XP award readback mismatch",
    );
    return { ...result, state: saved };
  }
  /** Read-only receipt verification; no reconciliation or historical attribution. */
  sessionState(sessionId: string): Promise<SessionXPState> {
    return this.queued("sessionState", async () => {
      await this.ready();
      const state = await this.sql!.read();
      if (!state.activatedAt) return { kind: "inactive" };
      const excluded = await this.db!.transaction(
        (tx) =>
          tx.all("SELECT 1 FROM xp_excluded_sessions WHERE session_id=?", [
            sessionId,
          ]),
        true,
      );
      if (excluded.length) return { kind: "excluded" };
      const data = await readSessionData(this.adapter);
      const session = data.completed.find((s) => s.id === sessionId);
      if (!session || session.status !== "completed")
        return { kind: "pending" };
      if (session.completedAt < state.activatedAt) return { kind: "excluded" };
      const saved = await this.sql!.receipt(sessionId);
      if (!saved) return { kind: "pending" };
      if (
        !session.completionContext ||
        fingerprint(project(session)) !== fingerprint(saved)
      )
        return { kind: "conflict" };
      const rows = await this.db!.transaction(
        (tx) =>
          tx.all<{ amount: number; issues: number }>(
            `SELECT amount,(SELECT COUNT(*) FROM xp_quarantine_issues WHERE local_day=?) AS issues FROM xp_daily_awards WHERE local_day=?`,
            [saved.completion.localDay, saved.completion.localDay],
          ),
        true,
      );
      check(rows.length === 1, "Missing XP day");
      if (rows[0].issues) return { kind: "conflict" };
      return {
        kind: "saved",
        eligibleSets: saved.sets.reduce((n, s) => n + eligible(s), 0),
        dayXP: rows[0].amount,
      };
    });
  }
  audit(): Promise<Summary> {
    return this.queued("audit", async () => {
      await this.ready();
      return this.sql!.audit();
    });
  }
  close(): Promise<void> {
    return this.queued("close", async () => {
      if (this.db) await this.db.close();
      this.db = null;
      this.sql = null;
    });
  }
}
