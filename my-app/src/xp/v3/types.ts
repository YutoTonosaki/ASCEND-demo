import type { ActualResult, CompletionContext } from "../../types/session";
export interface EvidenceSet {
    setId: string;
    confirmedAt: string;
    actual: ActualResult;
}
export interface MinimalReceipt {
    version: 1;
    rulesVersion: 1;
    sessionId: string;
    startedAt: string;
    completion: CompletionContext;
    /** Paged set evidence includes ineligible and zero actual results. */
    sets: IndexRef;
}
export interface IndexRef {
    ref: string;
    min: string;
    max: string;
    count: number;
    sum: number;
    height: number;
}
export interface Entry {
    key: string;
    value: unknown;
    sum: number;
}
export type Page = {
    version: 1;
    kind: "leaf";
    entries: Entry[];
} | {
    version: 1;
    kind: "branch";
    children: IndexRef[];
};
export interface DayDocument {
    version: 1;
    localDay: string;
    receipts: IndexRef | null;
    award: number;
    issues: string[];
}
export interface ActivationDocument {
    version: 1;
    activatedAt: string;
    excluded: IndexRef | null;
}
export interface Root {
    version: 3;
    revision: number;
    activation: string;
    days: IndexRef | null;
    sessions: IndexRef | null;
}
export interface Intent {
    version: 1;
    base: Root | null;
    next: Root;
}
export type Observation = {
    kind: "session";
    session: unknown;
} | {
    kind: "missing";
    sessionId: string;
};
export interface ApplyResult {
    root: Root;
    newlyRecoveredXP: number;
    globalIssues: string[];
}
