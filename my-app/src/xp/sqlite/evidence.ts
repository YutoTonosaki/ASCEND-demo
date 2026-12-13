import { isActual, isSession } from "../../sessions/domain";
import { isCompletionContext } from "../../sessions/calendar";
import { canonical, sha256, validDate, validId } from "../../xp/v3/codec";
import { eligibleXPActual } from "../../xp/domain";
import type {
  ActualResult,
  CompletionContext,
  WorkoutSession,
} from "../../types/session";
import { check } from "./database";
export { canonical };
export interface SetEvidence {
  setId: string;
  confirmedAt: string;
  actual: ActualResult;
}
export interface Evidence {
  version: 1;
  sessionId: string;
  startedAt: string;
  completion: CompletionContext;
  sets: SetEvidence[];
}
export function project(session: WorkoutSession): Evidence {
  check(
    isSession(session) &&
      session.status === "completed" &&
      session.completionContext,
  );
  const evidence: Evidence = {
    version: 1,
    sessionId: session.id,
    startedAt: session.startedAt,
    completion: { ...session.completionContext },
    sets: session.exercises
      .flatMap((e) =>
        e.sets.map((s) => ({
          setId: s.id,
          confirmedAt: s.result!.confirmedAt,
          actual: { ...s.result!.actual },
        })),
      )
      .sort((a, b) => (a.setId < b.setId ? -1 : 1)),
  };
  validateEvidence(evidence);
  return evidence;
}
export function validateEvidence(e: Evidence): void {
  check(
    e.version === 1 &&
      validId(e.sessionId) &&
      validDate(e.startedAt) &&
      isCompletionContext(e.completion, e.completion.completedAt),
  );
  check(
    e.startedAt <= e.completion.completedAt &&
      e.sets.length >= 1 &&
      e.sets.length <= 600,
  );
  const ids = new Set<string>();
  let last = e.startedAt;
  for (const set of e.sets) {
    check(
      validId(set.setId) &&
        !ids.has(set.setId) &&
        validDate(set.confirmedAt) &&
        set.confirmedAt >= e.startedAt &&
        set.confirmedAt <= e.completion.completedAt &&
        isActual(set.actual, set.actual.type),
    );
    check(["reps", "weight_reps", "time"].includes(set.actual.type));
    ids.add(set.setId);
    if (set.confirmedAt > last) last = set.confirmedAt;
  }
  check(last === e.completion.completedAt);
}
export const fingerprint = (e: Evidence) => sha256(canonical(e));
export const eligible = (s: SetEvidence) =>
  eligibleXPActual(s.actual, s.actual.type) ? 1 : 0;
