import { parseActivationData, type XPActivationData } from "./activation";
import { calculateDailyXP, eligibleXPActual, xpSetIdentity } from "./domain";
import { isSession, isSessionData, copySession } from "../sessions/domain";
import type { WorkoutSession, SessionData } from "../types/session";

export interface XPReceipt {
  version: 1;
  /** Detached factual evidence permits auditing an award after source deletion. */
  session: WorkoutSession;
  eligibleSetIds: string[];
}
export interface XPDailyAward { version: 1; id: string; localDay: string; amount: number }
export interface XPLedger {
  version: 2;
  activation: NonNullable<XPActivationData["activation"]>;
  receipts: XPReceipt[];
  dailyAwards: XPDailyAward[];
}
export type XPData = XPActivationData | XPLedger;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
function receipt(session: WorkoutSession): XPReceipt {
  return { version: 1, session: copySession(session), eligibleSetIds: session.exercises.flatMap(e =>
    e.sets.filter(s => s.result && eligibleXPActual(s.result.actual, s.target.type))
      .map(s => xpSetIdentity(session.id, s.id))).sort() };
}
function awards(receipts: XPReceipt[], activation: XPLedger["activation"]): XPDailyAward[] {
  return calculateDailyXP(receipts.map(r => ({ session: r.session,
    completionDay: r.session.completionContext ?? null })), activation)
    .map(d => ({ version: 1, id: d.awardId, localDay: d.localDay, amount: d.entitlement }));
}
export function totalXP(data: XPData): number {
  const total = data.version === 2 ? data.dailyAwards.reduce((n, d) => n + d.amount, 0) : 0;
  if (!Number.isSafeInteger(total) || total < 0) throw Error("Unsafe XP total");
  return total;
}
export function parseLedger(raw: string | null): XPData {
  if (raw === null) return parseActivationData(null);
  const v = JSON.parse(raw);
  if (v?.version !== 2) return parseActivationData(raw);
  const activation = parseActivationData(JSON.stringify({ version: 1, activation: v.activation })).activation!;
  if (Object.keys(v).sort().join() !== "activation,dailyAwards,receipts,version" ||
      !Array.isArray(v.receipts) || !Array.isArray(v.dailyAwards)) throw Error("Invalid XP ledger");
  const ids = new Set<string>();
  for (const r of v.receipts) {
    if (!r || r.version !== 1 || !isSession(r.session) || r.session.status !== "completed" ||
        !r.session.completionContext || ids.has(r.session.id) ||
        activation.excludedSessionIds.includes(r.session.id) || r.session.completedAt < activation.activatedAt ||
        canonical(r) !== canonical(receipt(r.session))) throw Error("Invalid XP receipt");
    ids.add(r.session.id);
  }
  if (canonical(v.dailyAwards) !== canonical(awards(v.receipts, activation)))
    throw Error("XP awards disagree with receipt evidence");
  totalXP(v);
  return v;
}
export interface XPReconciliation {
  data: XPData;
  newlyRecoveredXP: number;
  issues: { sessionId: string; reason: "missing-context" | "missing-source" | "conflicting-source" }[];
}
export function reconcileXP(data: XPData, sessions: SessionData): XPReconciliation {
  if (!data.activation) throw Error("XP activation required");
  if (!isSessionData(sessions)) throw Error("Invalid durable Session evidence");
  const existing = data.version === 2 ? data.receipts : [];
  const issues: XPReconciliation["issues"] = [];
  const sources = new Map(sessions.completed.map(s => [s.id, s]));
  for (const r of existing) {
    const source = sources.get(r.session.id);
    if (!source) issues.push({ sessionId: r.session.id, reason: "missing-source" });
    else if (canonical(receipt(source)) !== canonical(r))
      issues.push({ sessionId: r.session.id, reason: "conflicting-source" });
  }
  const relevant = sessions.completed.filter(s => !data.activation!.excludedSessionIds.includes(s.id) &&
    s.completedAt! >= data.activation!.activatedAt);
  for (const s of relevant) if (!s.completionContext)
    issues.push({ sessionId: s.id, reason: "missing-context" });
  if (issues.length) return { data, newlyRecoveredXP: 0, issues };
  const receipts = relevant.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(receipt);
  if (!receipts.length && data.version === 1) return { data, newlyRecoveredXP: 0, issues };
  const next: XPLedger = { version: 2, activation: data.activation,
    receipts, dailyAwards: awards(receipts, data.activation) };
  parseLedger(JSON.stringify(next));
  const newlyRecoveredXP = totalXP(next) - totalXP(data);
  if (newlyRecoveredXP < 0) throw Error("XP reconciliation would reduce confirmed XP");
  return { data: next, newlyRecoveredXP, issues };
}
/** Attribution is recomputed, not a second balance or the amount recovered by a call. */
export function sessionXPAttribution(data: XPData): { sessionId: string; localDay: string; attributedXP: number }[] {
  if (data.version !== 2) return [];
  const remaining = new Map(data.dailyAwards.map(d => [d.localDay, d.amount]));
  const ordered = [...data.receipts].sort((a,b) => {
    const left = `${a.session.completedAt}/${a.session.id}`;
    const right = `${b.session.completedAt}/${b.session.id}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return ordered.map(r => {
    const day = r.session.completionContext!.localDay;
    // Reuse XP-1 to determine the session entitlement rather than introducing rules.
    const entitlement = awards([r], data.activation)[0].amount;
    const attributedXP = Math.min(entitlement, remaining.get(day) ?? 0);
    remaining.set(day, (remaining.get(day) ?? 0) - attributedXP);
    return { sessionId: r.session.id, localDay: day, attributedXP };
  });
}
