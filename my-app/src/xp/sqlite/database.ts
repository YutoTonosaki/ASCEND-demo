export type SQLValue = string | number | null;
export interface SQLConnection {
  all<T>(sql: string, params?: readonly SQLValue[]): Promise<T[]>;
  run(sql: string, params?: readonly SQLValue[]): Promise<void>;
}
export interface LabDatabase {
  readonly name: string;
  transaction<T>(
    work: (connection: SQLConnection) => Promise<T>,
    readOnly?: boolean,
  ): Promise<T>;
  close(): Promise<void>;
}
export class XPValidationError extends Error {}
export function check(
  condition: unknown,
  message = "Invalid isolated XP database",
): asserts condition {
  if (!condition) throw new XPValidationError(message);
}
export function checkLabName(name: string): void {
  check(
    /^ascend-xp-sqlite-lab-[a-z0-9-]{1,48}\.db$/.test(name),
    "Test-only SQLite database name required",
  );
}
// All queries on private connections enter this gate. SQLite still arbitrates
// external connections/processes; this map is not a distributed transaction lock.
const queues = new Map<string, Promise<unknown>>();
export function serialize<T>(name: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(name) ?? Promise.resolve()).then(work);
  const settled = result.catch(() => undefined);
  queues.set(name, settled);
  void settled.then(() => {
    if (queues.get(name) === settled) queues.delete(name);
  });
  return result;
}
