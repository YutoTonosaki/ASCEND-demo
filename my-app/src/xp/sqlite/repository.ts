import { isSession } from "../../sessions/domain";
import { validDay } from "../../xp/v3/model";
import { validId, validDate } from "../../xp/v3/codec";
import {
  DAILY_XP_CAP,
  XP_PER_ELIGIBLE_SET,
  dailyXPAwardIdentity,
} from "../../xp/domain";
import { levelProgress } from "../../xp/level";
import { parseActivationData } from "../../xp/activation";
import type { XPActivation } from "../../xp/types";
import type { Observation } from "../../xp/v3/types";
import type { LabDatabase, SQLConnection } from "./database";
import { check, checkLabName } from "./database";
import { schema, RULES_VERSION, SCHEMA_VERSION } from "./schema";
import {
  canonical,
  eligible,
  fingerprint,
  project,
  validateEvidence,
  type Evidence,
} from "./evidence";
interface ReceiptRow {
  session_id: string;
  local_day: string;
  started_at: string;
  completed_at: string;
  context_version: 1;
  time_zone: string | null;
  offset_minutes: number;
  evidence_hash: string;
  evidence_version: 1;
}
interface SetRow {
  set_id: string;
  confirmed_at: string;
  actual_json: string;
  eligible: number;
}
export interface Summary {
  totalXP: number;
  level: number;
  receipts: number;
  sets: number;
  quarantinedDays: number;
  activatedAt: string | null;
}
export interface Reconciliation {
  state: Summary;
  newlyRecoveredXP: number;
  globalIssues: string[];
}
export class SQLiteXPRepository {
  constructor(
    private database: LabDatabase,
    authorizeName: (name: string) => void = checkLabName,
  ) {
    authorizeName(database.name);
  }
  private async metadata(tx: SQLConnection): Promise<string | null> {
    const fk = await tx.all<{
      foreign_keys: number;
    }>("PRAGMA foreign_keys");
    check(fk[0]?.foreign_keys === 1, "SQLite foreign keys are not enforced");
    const version = await tx.all<{
      user_version: number;
    }>("PRAGMA user_version");
    check(
      version[0]?.user_version === SCHEMA_VERSION,
      "Unsupported XP SQLite schema",
    );
    const rows = await tx.all<{
      schema_version: number;
      rules_version: number;
      database_name: string;
      activation_committed: number;
    }>("SELECT * FROM xp_metadata");
    check(
      rows.length === 1 &&
        rows[0].schema_version === SCHEMA_VERSION &&
        rows[0].rules_version === RULES_VERSION &&
        rows[0].database_name === this.database.name,
      "XP database identity/version mismatch",
    );
    const activation = await tx.all<{
      activated_at: string;
    }>("SELECT activated_at FROM xp_activation");
    check(
      activation.length <= 1 &&
        (!activation.length || validDate(activation[0].activated_at)),
    );
    check(
      rows[0].activation_committed === (activation.length ? 1 : 0),
      "XP activation evidence missing or inconsistent",
    );
    if (!activation.length) {
      const [count] = await tx.all<{
        count: number;
      }>(
        "SELECT (SELECT COUNT(*) FROM xp_daily_awards)+(SELECT COUNT(*) FROM xp_excluded_sessions) AS count",
      );
      check(count.count === 0, "XP evidence exists without activation");
    }
    return activation[0]?.activated_at ?? null;
  }
  initialize(): Promise<void> {
    return this.database.transaction(async (tx) => {
      const fk = await tx.all<{
        foreign_keys: number;
      }>("PRAGMA foreign_keys");
      check(
        fk[0]?.foreign_keys === 1,
        "Foreign key setup required before initialization",
      );
      const version = await tx.all<{
        user_version: number;
      }>("PRAGMA user_version");
      const tables = await tx.all<{
        name: string;
      }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      );
      if (version[0].user_version === 0 && tables.length === 0) {
        for (const statement of schema) await tx.run(statement);
        await tx.run("INSERT INTO xp_metadata VALUES (1,?,?,?,0)", [
          SCHEMA_VERSION,
          RULES_VERSION,
          this.database.name,
        ]);
        await tx.run(`PRAGMA user_version=${SCHEMA_VERSION}`);
      }
      await this.metadata(tx);
    });
  }
  activate(input: XPActivation): Promise<XPActivation> {
    const captured = parseActivationData(
      canonical({ version: 1, activation: input }),
    ).activation!;
    return this.database.transaction(async (tx) => {
      const at = await this.metadata(tx);
      if (!at) {
        await tx.run("INSERT INTO xp_activation VALUES (1,?)", [
          captured.activatedAt,
        ]);
        await tx.run(
          "UPDATE xp_metadata SET activation_committed=1 WHERE singleton=1",
        );
        for (const id of [...captured.excludedSessionIds].sort())
          await tx.run("INSERT INTO xp_excluded_sessions VALUES (?)", [id]);
      }
      const excluded = await tx.all<{
        session_id: string;
      }>("SELECT session_id FROM xp_excluded_sessions ORDER BY session_id");
      return {
        activatedAt: at ?? captured.activatedAt,
        excludedSessionIds: excluded.map((e) => e.session_id),
      };
    });
  }
  private async summary(
    tx: SQLConnection,
    activatedAt: string | null,
  ): Promise<Summary> {
    const [row] = await tx.all<{
      total: number;
    }>("SELECT COALESCE(SUM(amount),0) AS total FROM xp_daily_awards");
    const progression = levelProgress(row.total);
    const [counts] = await tx.all<{
      receipts: number;
      sets: number;
      quarantinedDays: number;
    }>(`SELECT
      (SELECT COUNT(*) FROM xp_session_receipts) AS receipts,
      (SELECT COUNT(*) FROM xp_set_evidence) AS sets,
      (SELECT COUNT(DISTINCT local_day) FROM xp_quarantine_issues) AS quarantinedDays`);
    return {
      totalXP: row.total,
      level: progression.level,
      ...counts,
      activatedAt,
    };
  }
  read(): Promise<Summary> {
    return this.database.transaction(
      async (tx) => this.summary(tx, await this.metadata(tx)),
      true,
    );
  }
  private async evidence(
    tx: SQLConnection,
    row: ReceiptRow,
  ): Promise<Evidence> {
    const sets = await tx.all<SetRow>(
      "SELECT * FROM xp_set_evidence WHERE session_id=? ORDER BY set_id",
      [row.session_id],
    );
    const evidence: Evidence = {
      version: 1,
      sessionId: row.session_id,
      startedAt: row.started_at,
      completion: {
        version: row.context_version,
        completedAt: row.completed_at,
        localDay: row.local_day,
        timeZone: row.time_zone,
        offsetMinutes: row.offset_minutes,
      },
      sets: sets.map((s) => ({
        setId: s.set_id,
        confirmedAt: s.confirmed_at,
        actual: JSON.parse(s.actual_json),
      })),
    };
    validateEvidence(evidence);
    check(
      row.evidence_version === 1 && fingerprint(evidence) === row.evidence_hash,
      "Corrupt XP receipt evidence",
    );
    for (let i = 0; i < sets.length; i++)
      check(
        sets[i].eligible === eligible(evidence.sets[i]),
        "Corrupt XP eligibility cache",
      );
    return evidence;
  }
  private async auditDay(
    tx: SQLConnection,
    day: string,
    at: string,
  ): Promise<void> {
    check(validDay(day));
    const awards = await tx.all<{
      award_id: string;
      amount: number;
    }>("SELECT * FROM xp_daily_awards WHERE local_day=?", [day]);
    check(
      awards.length === 1 && awards[0].award_id === dailyXPAwardIdentity(day),
    );
    let count = 0;
    const receipts = await tx.all<ReceiptRow>(
      "SELECT * FROM xp_session_receipts WHERE local_day=?",
      [day],
    );
    for (const row of receipts) {
      const e = await this.evidence(tx, row);
      check(e.completion.completedAt >= at);
      check(
        (
          await tx.all(
            "SELECT 1 FROM xp_excluded_sessions WHERE session_id=?",
            [row.session_id],
          )
        ).length === 0,
      );
      count += e.sets.reduce((n, s) => n + eligible(s), 0);
    }
    check(
      awards[0].amount ===
        Math.min(count, DAILY_XP_CAP / XP_PER_ELIGIBLE_SET) *
          XP_PER_ELIGIBLE_SET,
      "Corrupt daily XP award",
    );
    if (!receipts.length)
      check(
        (
          await tx.all("SELECT 1 FROM xp_quarantine_issues WHERE local_day=?", [
            day,
          ])
        ).length > 0,
        "Unexplained empty XP day",
      );
    const issues = await tx.all<{
      session_id: string;
      reason: string;
      detail_json: string;
    }>("SELECT * FROM xp_quarantine_issues WHERE local_day=?", [day]);
    for (const issue of issues) {
      check(
        validId(issue.session_id) &&
          /^(missing-source|changed:[a-f0-9]{64}|duplicate:[a-f0-9]{64})$/.test(
            issue.reason,
          ),
      );
      const detail = JSON.parse(issue.detail_json);
      check(detail && typeof detail === "object" && !Array.isArray(detail));
    }
  }
  audit(): Promise<Summary> {
    return this.database.transaction(async (tx) => {
      const at = await this.metadata(tx);
      check(
        (await tx.all("PRAGMA foreign_key_check")).length === 0,
        "Broken XP foreign key references",
      );
      const integrity = await tx.all<{
        integrity_check: string;
      }>("PRAGMA integrity_check");
      check(
        integrity.length === 1 && integrity[0].integrity_check === "ok",
        "SQLite integrity check failed",
      );
      const excluded = await tx.all<{
        session_id: string;
      }>("SELECT * FROM xp_excluded_sessions");
      for (const row of excluded) check(validId(row.session_id));
      const days = await tx.all<{
        local_day: string;
      }>("SELECT local_day FROM xp_daily_awards ORDER BY local_day");
      check(
        at || (!days.length && !excluded.length),
        "XP evidence exists before activation",
      );
      for (const day of days) await this.auditDay(tx, day.local_day, at!);
      return this.summary(tx, at);
    }, true);
  }
  apply(input: readonly Observation[]): Promise<Reconciliation> {
    const captured = JSON.parse(canonical(input)) as Observation[];
    return this.database.transaction(async (tx) => {
      const at = await this.metadata(tx);
      check(at, "XP activation required");
      const before = await this.summary(tx, at);
      const additions = new Map<string, Evidence>();
      const issues = new Map<
        string,
        {
          sessionId: string;
          reason: string;
          detail: string;
        }[]
      >();
      const globalIssues: string[] = [];
      const mark = (
        day: string,
        sessionId: string,
        reason: string,
        detail: unknown,
      ) => {
        const list = issues.get(day) ?? [];
        list.push({ sessionId, reason, detail: canonical(detail) });
        issues.set(day, list);
      };
      for (const observation of captured) {
        if (observation.kind === "missing") {
          check(validId(observation.sessionId));
          const [row] = await tx.all<ReceiptRow>(
            "SELECT * FROM xp_session_receipts WHERE session_id=?",
            [observation.sessionId],
          );
          if (row) {
            await this.evidence(tx, row);
            mark(row.local_day, row.session_id, "missing-source", {});
          } else globalIssues.push(`unknown-missing:${observation.sessionId}`);
          continue;
        }
        if (observation.kind !== "session" || !isSession(observation.session)) {
          globalIssues.push("invalid-session");
          continue;
        }
        const s = observation.session;
        if (s.status !== "completed" || s.completedAt < at) continue;
        if (
          (
            await tx.all(
              "SELECT 1 FROM xp_excluded_sessions WHERE session_id=?",
              [s.id],
            )
          ).length
        )
          continue;
        if (!s.completionContext) {
          globalIssues.push(`missing-calendar:${s.id}`);
          continue;
        }
        const evidence = project(s),
          hash = fingerprint(evidence),
          day = evidence.completion.localDay;
        const prior = additions.get(s.id);
        if (prior && fingerprint(prior) !== hash) {
          const reason = `duplicate:${hash}`;
          mark(prior.completion.localDay, s.id, reason, {
            prior: fingerprint(prior),
            observed: hash,
          });
          mark(day, s.id, reason, {
            prior: fingerprint(prior),
            observed: hash,
          });
        }
        const [saved] = await tx.all<ReceiptRow>(
          "SELECT * FROM xp_session_receipts WHERE session_id=?",
          [s.id],
        );
        if (saved) {
          await this.evidence(tx, saved);
          if (saved.evidence_hash !== hash) {
            const reason = `changed:${hash}`,
              detail = { prior: saved.evidence_hash, observed: hash };
            mark(saved.local_day, s.id, reason, detail);
            mark(day, s.id, reason, detail);
          }
        }
        additions.set(s.id, evidence);
      }
      if (globalIssues.length)
        return {
          state: before,
          newlyRecoveredXP: 0,
          globalIssues: [...new Set(globalIssues)].sort(),
        };
      const days = [
        ...new Set([
          ...issues.keys(),
          ...[...additions.values()].map((e) => e.completion.localDay),
        ]),
      ].sort();
      for (const day of days) {
        const existing = await tx.all(
          "SELECT 1 FROM xp_daily_awards WHERE local_day=?",
          [day],
        );
        if (existing.length) await this.auditDay(tx, day, at);
        else
          await tx.run("INSERT INTO xp_daily_awards VALUES (?,?,0)", [
            day,
            dailyXPAwardIdentity(day),
          ]);
        for (const issue of issues.get(day) ?? [])
          await tx.run(
            "INSERT OR IGNORE INTO xp_quarantine_issues VALUES (?,?,?,?)",
            [day, issue.sessionId, issue.reason, issue.detail],
          );
        if (
          (
            await tx.all(
              "SELECT 1 FROM xp_quarantine_issues WHERE local_day=? LIMIT 1",
              [day],
            )
          ).length
        )
          continue;
        for (const evidence of additions.values()) {
          if (evidence.completion.localDay !== day) continue;
          if (
            (
              await tx.all(
                "SELECT 1 FROM xp_session_receipts WHERE session_id=?",
                [evidence.sessionId],
              )
            ).length
          )
            continue;
          const c = evidence.completion;
          await tx.run(
            "INSERT INTO xp_session_receipts VALUES (?,?,?,?,?,?,?,?,?)",
            [
              evidence.sessionId,
              day,
              evidence.startedAt,
              c.completedAt,
              c.version,
              c.timeZone,
              c.offsetMinutes,
              fingerprint(evidence),
              1,
            ],
          );
          for (const set of evidence.sets)
            await tx.run("INSERT INTO xp_set_evidence VALUES (?,?,?,?,?)", [
              evidence.sessionId,
              set.setId,
              set.confirmedAt,
              canonical(set.actual),
              eligible(set),
            ]);
        }
        const [count] = await tx.all<{
          eligible: number;
        }>(
          `SELECT COALESCE(SUM(e.eligible),0) AS eligible FROM xp_set_evidence e
          JOIN xp_session_receipts r ON r.session_id=e.session_id WHERE r.local_day=?`,
          [day],
        );
        const amount =
          Math.min(count.eligible, DAILY_XP_CAP / XP_PER_ELIGIBLE_SET) *
          XP_PER_ELIGIBLE_SET;
        await tx.run(
          "UPDATE xp_daily_awards SET amount=? WHERE local_day=? AND amount<>?",
          [amount, day, amount],
        );
      }
      const state = await this.summary(tx, at);
      check(state.totalXP >= before.totalXP, "XP would decrease");
      return {
        state,
        newlyRecoveredXP: state.totalXP - before.totalXP,
        globalIssues: [],
      };
    });
  }
  receipt(sessionId: string): Promise<Evidence | null> {
    check(validId(sessionId));
    return this.database.transaction(async (tx) => {
      await this.metadata(tx);
      const [row] = await tx.all<ReceiptRow>(
        "SELECT * FROM xp_session_receipts WHERE session_id=?",
        [sessionId],
      );
      return row ? this.evidence(tx, row) : null;
    }, true);
  }
  close(): Promise<void> {
    return this.database.close();
  }
}
