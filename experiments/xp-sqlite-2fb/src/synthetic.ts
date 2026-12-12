import { standardExercises } from "../../../my-app/src/data/exercises";
import { newEntry, newWorkout } from "../../../my-app/src/training/plans";
import { confirmSet, position, startSession } from "../../../my-app/src/sessions/domain";
import type { WorkoutSession } from "../../../my-app/src/types/session";
/** Deterministic synthetic evidence only; never reads any app repository. */
export function syntheticSession(): WorkoutSession {
    const exercise = standardExercises.find(e => e.id === 'squat')!;
    const entry = newEntry(exercise);
    const plan = { ...newWorkout(), name: 'SQLite synthetic fixture', exercises: [{ ...entry, restSeconds: 0, sets: [entry.sets[0]] }] };
    const active = startSession(plan, standardExercises, '2026-09-21T12:00:00.000Z');
    const session = confirmSet(active, position(active)!.set.id, { type: 'reps', reps: 5 }, '2026-09-21T12:01:00.000Z');
    session.id = 'sqlite-native-synthetic-session';
    session.exercises[0].sets[0].id = 'sqlite-native-synthetic-set';
    session.completionContext = { version: 1, completedAt: '2026-09-21T12:01:00.000Z', localDay: '2026-09-21', timeZone: 'UTC', offsetMinutes: 0 };
    return session;
}
