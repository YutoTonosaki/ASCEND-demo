import type { StorageAdapter } from "../../storage";
import { withStorageQueue } from "../../storage/queue";
import { isSession } from "../../sessions/domain";
import { parseActivationData } from "../activation";
import type { XPActivation } from "../types";
import { canonical, check, isRecord, isRef, MAX_BYTES, safe, utf8, validId } from "./codec";
import { entries, insert, lookup, Objects } from "./pages";
import { activationAt, dayAt, entitlement, makeReceipt, parseRoot, receiptAt, verifyReceipt } from "./model";
import type { ActivationDocument, ApplyResult, DayDocument, Intent, Observation, Root } from "./types";
/** Isolated foundation. No production namespace, adapters or activation are implicit. */
export class XPV3Repository {
    readonly rootKey: string;
    readonly intentKey: string;
    readonly originKey: string;
    constructor(private adapter: StorageAdapter<string>, private namespace: string) {
        check(/^ascend\.xp3\.lab\.[a-z0-9-]{1,40}$/.test(namespace), "XP v3 requires an isolated lab namespace");
        this.rootKey = `${namespace}/root`;
        this.intentKey = `${namespace}/pending`;
        this.originKey = `${namespace}/origin`;
    }
    private async root(allowPendingInitialization = false): Promise<Root | null> {
        const root = parseRoot(await this.adapter.read(this.rootKey));
        const origin = await this.adapter.read(this.originKey);
        if (origin !== null) {
            const value: unknown = JSON.parse(origin);
            check(isRecord(value) && Object.keys(value).sort().join() === "activation,version" && value.version === 1 && isRef(value.activation));
            check(root ? root.activation === value.activation : allowPendingInitialization, "XP root missing after initialization");
        }
        else
            check(root === null, "XP initialization origin missing");
        return root;
    }
    private async establishOrigin(root: Root): Promise<void> {
        const raw = canonical({ version: 1, activation: root.activation });
        const existing = await this.adapter.read(this.originKey);
        check(existing === null || existing === raw, "XP initialization identity conflict");
        if (existing === null)
            await this.adapter.write(this.originKey, raw);
        check(await this.adapter.read(this.originKey) === raw, "XP origin readback failed");
    }
    private async verifyDay(objects: Objects, day: DayDocument, sessionIndex: Root["sessions"], activation: ActivationDocument): Promise<number> {
        let count = 0;
        for await (const item of entries(objects, day.receipts)) {
            check(isRecord(item.value) && Object.keys(item.value).sort().join() === "receiptRef" && isRef(item.value.receiptRef));
            const r = await verifyReceipt(objects, item.value.receiptRef);
            check(r.sessionId === item.key && r.completion.localDay === day.localDay && r.sets.sum === item.sum && r.completion.completedAt >= activation.activatedAt && !await lookup(objects, activation.excluded, r.sessionId));
            const locator = await lookup(objects, sessionIndex, r.sessionId);
            check(locator && locator.sum === 0 && canonical(locator.value) === canonical({ localDay: day.localDay, receiptRef: item.value.receiptRef }), "XP Session index disagrees with day");
            count++;
        }
        return count;
    }
    private async auditRoot(objects: Objects, root: Root): Promise<void> {
        const activation = await activationAt(objects, root.activation);
        for await (const e of entries(objects, activation.excluded))
            check(validId(e.key) && e.value === true && e.sum === 0);
        let count = 0;
        for await (const e of entries(objects, root.days)) {
            check(isRecord(e.value) && Object.keys(e.value).sort().join() === "dayRef" && isRef(e.value.dayRef));
            const day = await dayAt(objects, e.value.dayRef);
            check(day.localDay === e.key && day.award === e.sum);
            count += await this.verifyDay(objects, day, root.sessions, activation);
        }
        check(count === (root.sessions?.count ?? 0), "XP Session index has orphan entries");
        for await (const e of entries(objects, root.sessions))
            check(validId(e.key) && e.sum === 0 && isRecord(e.value) && Object.keys(e.value).sort().join() === "localDay,receiptRef");
    }
    private async verifyTransition(objects: Objects, base: Root | null, next: Root): Promise<void> {
        await this.auditRoot(objects, next);
        if (!base)
            return;
        await this.auditRoot(objects, base);
        for await (const entry of entries(objects, base.days)) {
            check(isRecord(entry.value) && isRef(entry.value.dayRef));
            const oldDay = await dayAt(objects, entry.value.dayRef);
            const replacement = await lookup(objects, next.days, entry.key);
            check(replacement && isRecord(replacement.value) && isRef(replacement.value.dayRef), "Pending XP update discards a day");
            const newDay = await dayAt(objects, replacement.value.dayRef);
            check(newDay.award >= oldDay.award && oldDay.issues.every(issue => newDay.issues.includes(issue)), "Pending XP update discards an award or quarantine");
            for await (const receipt of entries(objects, oldDay.receipts)) {
                const saved = await lookup(objects, newDay.receipts, receipt.key);
                check(saved && canonical(saved) === canonical(receipt), "Pending XP update replaces confirmed evidence");
            }
        }
    }
    private async recoverLocked(): Promise<Root | null> {
        const raw = await this.adapter.read(this.intentKey);
        const current = await this.root(raw !== null && raw !== "null");
        if (raw === null || raw === "null")
            return current;
        check(utf8(raw).length <= MAX_BYTES);
        const value: unknown = JSON.parse(raw);
        check(isRecord(value) && Object.keys(value).sort().join() === "base,next,version" && value.version === 1);
        const base = parseRoot(value.base === null ? null : canonical(value.base));
        const next = parseRoot(canonical(value.next));
        check(next && next.revision === (base?.revision ?? 0) + 1 && (!base || next.activation === base.activation) &&
            (next.days?.sum ?? 0) >= (base?.days?.sum ?? 0), "Invalid XP pending transition");
        check(canonical(current) === canonical(base) || canonical(current) === canonical(next), "XP pending root conflict");
        await this.verifyTransition(new Objects(this.adapter, this.namespace), base, next);
        if (!base)
            await this.establishOrigin(next);
        if (canonical(current) !== canonical(next))
            await this.adapter.write(this.rootKey, canonical(next));
        check(canonical(await this.root()) === canonical(next), "XP root readback failed");
        await this.adapter.write(this.intentKey, "null");
        check(await this.adapter.read(this.intentKey) === "null", "XP pending clear readback failed");
        return next;
    }
    private async commit(objects: Objects, base: Root | null, next: Root): Promise<Root> {
        check(safe(next.revision));
        await objects.flush(next);
        const intent: Intent = { version: 1, base, next };
        const raw = canonical(intent);
        check(utf8(raw).length <= MAX_BYTES);
        await this.adapter.write(this.intentKey, raw);
        check(await this.adapter.read(this.intentKey) === raw, "XP pending readback failed");
        // New revisions were individually read back; recovery independently audits
        // the entire candidate graph before finishing an interrupted root switch.
        if (!base)
            await this.establishOrigin(next);
        await this.adapter.write(this.rootKey, canonical(next));
        check(canonical(await this.root()) === canonical(next), "XP root readback failed");
        await this.adapter.write(this.intentKey, "null");
        check(await this.adapter.read(this.intentKey) === "null", "XP pending clear readback failed");
        return next;
    }
    recover(): Promise<Root | null> { return withStorageQueue(this.adapter, () => this.recoverLocked()); }
    load(): Promise<Root | null> {
        return withStorageQueue(this.adapter, async () => {
            const root = await this.root();
            if (root) {
                const objects = new Objects(this.adapter, this.namespace);
                await activationAt(objects, root.activation);
                // Validate top pages without replaying cold history. audit() checks all references.
                if (root.days)
                    await lookup(objects, root.days, root.days.min);
                if (root.sessions)
                    await lookup(objects, root.sessions, root.sessions.min);
            }
            return root;
        });
    }
    audit(): Promise<Root | null> {
        return withStorageQueue(this.adapter, async () => {
            const root = await this.root();
            if (root)
                await this.auditRoot(new Objects(this.adapter, this.namespace), root);
            return root;
        });
    }
    readDay(localDay: string): Promise<DayDocument | null> {
        return withStorageQueue(this.adapter, async () => {
            const root = await this.root();
            if (!root)
                return null;
            const objects = new Objects(this.adapter, this.namespace);
            const entry = await lookup(objects, root.days, localDay);
            if (!entry)
                return null;
            check(isRecord(entry.value) && isRef(entry.value.dayRef));
            const day = await dayAt(objects, entry.value.dayRef);
            check(day.localDay === localDay && day.award === entry.sum);
            await this.verifyDay(objects, day, root.sessions, await activationAt(objects, root.activation));
            return day;
        });
    }
    initialize(input: XPActivation): Promise<Root> {
        const captured = JSON.parse(canonical(input)) as XPActivation;
        return withStorageQueue(this.adapter, async () => {
            const current = await this.recoverLocked();
            if (current) {
                await activationAt(new Objects(this.adapter, this.namespace), current.activation);
                return current;
            }
            const activation = parseActivationData(JSON.stringify({ version: 1, activation: captured })).activation!;
            const objects = new Objects(this.adapter, this.namespace);
            let excluded = null;
            for (const id of [...activation.excludedSessionIds].sort())
                excluded = await insert(objects, excluded, { key: id, value: true, sum: 0 });
            const ref = objects.stage({ version: 1, activatedAt: activation.activatedAt, excluded });
            return this.commit(objects, null, { version: 3, revision: 1, activation: ref, days: null, sessions: null });
        });
    }
    apply(input: readonly Observation[]): Promise<ApplyResult> {
        const observations = JSON.parse(canonical(input)) as Observation[];
        return withStorageQueue(this.adapter, async () => {
            const base = await this.recoverLocked();
            check(base, "XP v3 activation required");
            const objects = new Objects(this.adapter, this.namespace);
            const activation = await activationAt(objects, base.activation);
            const additions = new Map<string, {
                ref: string;
                eligible: number;
                day: string;
            }>();
            const quarantine = new Map<string, Set<string>>();
            const globalIssues: string[] = [];
            const mark = (day: string, reason: string) => {
                const reasons = quarantine.get(day) ?? new Set<string>();
                reasons.add(reason);
                quarantine.set(day, reasons);
            };
            for (const observation of observations) {
                if (observation.kind === "missing") {
                    check(validId(observation.sessionId));
                    const locator = await lookup(objects, base.sessions, observation.sessionId);
                    if (locator && isRecord(locator.value) && typeof locator.value.localDay === "string")
                        mark(locator.value.localDay, `missing:${observation.sessionId}`);
                    else
                        globalIssues.push(`unknown-missing:${observation.sessionId}`);
                    continue;
                }
                if (observation.kind !== "session" || !isSession(observation.session)) {
                    globalIssues.push("invalid-session");
                    continue;
                }
                const session = observation.session;
                if (session.status !== "completed")
                    continue;
                if (session.completedAt < activation.activatedAt || await lookup(objects, activation.excluded, session.id))
                    continue;
                const locator = await lookup(objects, base.sessions, session.id);
                if (!session.completionContext) {
                    globalIssues.push(`missing-calendar:${session.id}`);
                    continue;
                }
                const evidence = await makeReceipt(objects, session);
                const day = session.completionContext.localDay;
                const prior = additions.get(session.id);
                if (prior && prior.ref !== evidence.ref) {
                    mark(prior.day, `conflict:${session.id}`);
                    mark(day, `conflict:${session.id}`);
                }
                if (locator) {
                    check(isRecord(locator.value) && Object.keys(locator.value).sort().join() === "localDay,receiptRef" && typeof locator.value.localDay === "string" && isRef(locator.value.receiptRef));
                    // A missing revision is storage corruption, not a source-deletion observation.
                    const saved = await receiptAt(objects, locator.value.receiptRef);
                    check(saved.sessionId === session.id && saved.completion.localDay === locator.value.localDay);
                    if (locator.value.receiptRef !== evidence.ref) {
                        mark(locator.value.localDay, `conflict:${session.id}`);
                        mark(day, `conflict:${session.id}`);
                    }
                }
                additions.set(session.id, { ...evidence, day });
            }
            if (globalIssues.length)
                return { root: base, newlyRecoveredXP: 0, globalIssues: [...new Set(globalIssues)].sort() };
            const affected = new Set([...quarantine.keys(), ...Array.from(additions.values(), v => v.day)]);
            let days = base.days, sessions = base.sessions;
            for (const localDay of [...affected].sort()) {
                const indexed = await lookup(objects, days, localDay);
                let day: DayDocument | null = null;
                if (indexed) {
                    check(isRecord(indexed.value) && isRef(indexed.value.dayRef));
                    day = await dayAt(objects, indexed.value.dayRef);
                    check(day.localDay === localDay && day.award === indexed.sum);
                    await this.verifyDay(objects, day, base.sessions, activation);
                }
                const reasons = [...new Set([...(day?.issues ?? []), ...(quarantine.get(localDay) ?? [])])].sort();
                // Previously unknown destination days with a conflict need a persistent
                // quarantine marker; no invented receipt or zero-valued evidence is added.
                if (reasons.length && !day)
                    day = { version: 1, localDay, receipts: null, award: 0, issues: [] };
                if (reasons.length) {
                    check(reasons.length <= 32, "XP quarantine reason capacity reached");
                    day = { ...day!, issues: reasons };
                }
                else {
                    let receipts = day?.receipts ?? null;
                    for (const [id, evidence] of [...additions].sort(([a], [b]) => a < b ? -1 : 1)) {
                        if (evidence.day !== localDay)
                            continue;
                        receipts = await insert(objects, receipts, { key: id, value: { receiptRef: evidence.ref }, sum: evidence.eligible });
                        sessions = await insert(objects, sessions, { key: id, value: { localDay, receiptRef: evidence.ref }, sum: 0 });
                    }
                    check(receipts);
                    day = { version: 1, localDay, receipts, award: entitlement(receipts.sum), issues: [] };
                }
                const dayRef = objects.stage(day);
                days = await insert(objects, days, { key: localDay, value: { dayRef }, sum: day.award });
            }
            if (globalIssues.length)
                return { root: base, newlyRecoveredXP: 0, globalIssues };
            if (canonical(days) === canonical(base.days) && canonical(sessions) === canonical(base.sessions))
                return { root: base, newlyRecoveredXP: 0, globalIssues: [] };
            const next: Root = { ...base, revision: base.revision + 1, days, sessions };
            check((days?.sum ?? 0) >= (base.days?.sum ?? 0));
            const root = await this.commit(objects, base, next);
            return { root, newlyRecoveredXP: (days?.sum ?? 0) - (base.days?.sum ?? 0), globalIssues: [] };
        });
    }
}
