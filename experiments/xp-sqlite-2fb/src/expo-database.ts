import { openDatabaseAsync } from "expo-sqlite";
import { check, checkLabName, serialize, type LabDatabase, type SQLConnection, type SQLValue } from "./database";
/** Raw connection stays private: unrelated async queries cannot join its transaction. */
export async function openLabDatabase(name: string): Promise<LabDatabase> {
    checkLabName(name);
    return serialize(name, async () => {
        const db = await openDatabaseAsync(name, { useNewConnection: true });
        try {
            await db.execAsync("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
            const setting = await db.getFirstAsync<{
                foreign_keys: number;
            }>("PRAGMA foreign_keys");
            check(setting?.foreign_keys === 1, "Foreign key enforcement unavailable");
        }
        catch (error) {
            await db.closeAsync();
            throw error;
        }
        let closed = false;
        const connection: SQLConnection = {
            all: <T>(sql: string, params: readonly SQLValue[] = []) => db.getAllAsync<T>(sql, [...params]),
            run: async (sql, params = []) => { await db.runAsync(sql, [...params]); },
        };
        return {
            name,
            transaction: <T>(work: (tx: SQLConnection) => Promise<T>, readOnly = false) => serialize(name, async () => {
                check(!closed, "Lab database is closed");
                await db.execAsync(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
                let committed = false;
                try {
                    const value = await work(connection);
                    await db.execAsync("COMMIT");
                    committed = true;
                    return value;
                }
                catch (error) {
                    if (!committed) {
                        try {
                            await db.execAsync("ROLLBACK");
                        }
                        catch {
                            closed = true;
                            await db.closeAsync();
                        }
                    }
                    throw error;
                }
            }),
            close: () => serialize(name, async () => { if (!closed) {
                await db.closeAsync();
                closed = true;
            } }),
        };
    });
}
