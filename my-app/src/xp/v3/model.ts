import { isActual, isSession } from "../../sessions/domain";
import { isCompletionContext } from "../../sessions/calendar";
import type { WorkoutSession } from "../../types/session";
import { DAILY_XP_CAP, eligibleXPActual, XP_PER_ELIGIBLE_SET } from "../domain";
import { check, isRecord, isRef, safe, utf8, validDate, validId } from "./codec";
import { entries, insert, Objects, validIndex } from "./pages";
import type { ActivationDocument, DayDocument, EvidenceSet, IndexRef, MinimalReceipt, Root } from "./types";
export const entitlement = (sets: number) => Math.min(sets, DAILY_XP_CAP / XP_PER_ELIGIBLE_SET) * XP_PER_ELIGIBLE_SET;
export function validDay(day: unknown): day is string {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day))
        return false;
    const date = new Date(`${day}T12:00:00.000Z`);
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
}
export function parseRoot(raw: string | null): Root | null {
    if (raw === null)
        return null;
    check(utf8(raw).length <= 4096, "XP root exceeds byte bound");
    const r: unknown = JSON.parse(raw);
    check(isRecord(r) && Object.keys(r).sort().join() === "activation,days,revision,sessions,version" && r.version === 3 && safe(r.revision) && r.revision > 0 && isRef(r.activation) &&
        (r.days === null || validIndex(r.days)) && (r.sessions === null || (validIndex(r.sessions) && r.sessions.sum === 0)) && (r.days === null || r.days.sum % XP_PER_ELIGIBLE_SET === 0));
    return r as unknown as Root;
}
export async function activationAt(objects: Objects, ref: string): Promise<ActivationDocument> {
    const a = await objects.get(ref);
    check(isRecord(a) && Object.keys(a).sort().join() === "activatedAt,excluded,version" && a.version === 1 && validDate(a.activatedAt) && (a.excluded === null || validIndex(a.excluded)));
    return a as unknown as ActivationDocument;
}
export async function makeReceipt(objects: Objects, session: WorkoutSession): Promise<{
    ref: string;
    eligible: number;
}> {
    check(isSession(session) && session.status === "completed" && session.completionContext);
    let sets: IndexRef | null = null;
    const evidence = session.exercises.flatMap(e => e.sets.map(s => ({ setId: s.id, confirmedAt: s.result!.confirmedAt, actual: { ...s.result!.actual } })));
    for (const set of evidence.sort((a, b) => a.setId < b.setId ? -1 : 1))
        sets = await insert(objects, sets, { key: set.setId, value: set, sum: eligibleXPActual(set.actual, set.actual.type) ? 1 : 0 });
    check(sets);
    const receipt: MinimalReceipt = { version: 1, rulesVersion: 1, sessionId: session.id, startedAt: session.startedAt, completion: { ...session.completionContext }, sets };
    return { ref: objects.stage(receipt), eligible: sets.sum };
}
export async function receiptAt(objects: Objects, ref: string): Promise<MinimalReceipt> {
    const r = await objects.get(ref);
    check(isRecord(r) && Object.keys(r).sort().join() === "completion,rulesVersion,sessionId,sets,startedAt,version" && r.version === 1 && r.rulesVersion === 1 && validId(r.sessionId) && validDate(r.startedAt) &&
        isRecord(r.completion) && typeof r.completion.completedAt === "string" && isCompletionContext(r.completion, r.completion.completedAt) && r.startedAt <= r.completion.completedAt && validIndex(r.sets) && r.sets.count <= 600);
    return r as unknown as MinimalReceipt;
}
export async function verifyReceipt(objects: Objects, ref: string): Promise<MinimalReceipt> {
    const receipt = await receiptAt(objects, ref);
    let last = receipt.startedAt;
    for await (const e of entries(objects, receipt.sets)) {
        const s = e.value;
        check(isRecord(s) && Object.keys(s).sort().join() === "actual,confirmedAt,setId" && validId(s.setId) && s.setId === e.key && validDate(s.confirmedAt) &&
            s.confirmedAt >= receipt.startedAt && s.confirmedAt <= receipt.completion.completedAt && isRecord(s.actual) &&
            ["reps", "weight_reps", "time"].includes(String(s.actual.type)) && isActual(s.actual, s.actual.type as EvidenceSet["actual"]["type"]));
        check(e.sum === (eligibleXPActual(s.actual, s.actual.type) ? 1 : 0));
        if (s.confirmedAt > last)
            last = s.confirmedAt;
    }
    check(last === receipt.completion.completedAt, "XP completion differs from final confirmed set");
    return receipt;
}
export async function dayAt(objects: Objects, ref: string): Promise<DayDocument> {
    const d = await objects.get(ref);
    check(isRecord(d) && Object.keys(d).sort().join() === "award,issues,localDay,receipts,version" && d.version === 1 && validDay(d.localDay) && (d.receipts === null || validIndex(d.receipts)) &&
        Array.isArray(d.issues) && d.issues.length <= 32 && d.issues.every(i => typeof i === "string" && i.length > 0 && i.length <= 400) &&
        new Set(d.issues).size === d.issues.length && safe(d.award) && d.award === entitlement(d.receipts === null ? 0 : d.receipts.sum) && (d.receipts !== null || d.issues.length > 0));
    return d as unknown as DayDocument;
}
