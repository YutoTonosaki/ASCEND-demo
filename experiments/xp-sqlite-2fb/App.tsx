import { useRef, useState } from 'react';
import { Button, ScrollView, Text, View } from 'react-native';
import { openLabDatabase } from './src/expo-database';
import type { LabDatabase } from './src/database';
import { SQLiteXPRepository } from './src/repository';
import { syntheticSession } from './src/synthetic';
const NAME = 'ascend-xp-sqlite-lab-native.db';
export default function App() {
    const connection = useRef<LabDatabase | null>(null);
    const running = useRef(false);
    const [busy, setBusy] = useState(false);
    const [log, setLog] = useState('専用SQLite実験。OPENで開始します。');
    const run = async (work: () => Promise<unknown>) => {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        try {
            setLog(JSON.stringify(await work(), null, 2));
        }
        catch (e) {
            setLog(e instanceof Error ? `${e.message}\n${e.stack}` : String(e));
        }
        finally {
            running.current = false;
            setBusy(false);
        }
    };
    const repo = () => { if (!connection.current)
        throw Error('OPENが必要です'); return new SQLiteXPRepository(connection.current); };
    return <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 64, gap: 18, paddingBottom: 60 }}>
    <Text style={{ fontSize: 24 }}>ASCEND SQLite XP Lab</Text>
    <Text>{NAME}</Text>
    <Text>合成データ専用。productionの履歴・XPへ接続しません。</Text>
    <Button disabled={busy} title="OPEN / REOPEN" onPress={() => void run(async () => {
            if (!connection.current)
                connection.current = await openLabDatabase(NAME);
            const r = repo();
            await r.initialize();
            return r.read();
        })}/>
    <Button disabled={busy} title="ACTIVATE + SYNTHETIC SESSION" onPress={() => void run(async () => {
            const r = repo();
            await r.activate({ activatedAt: '2026-09-21T00:00:00.000Z', excludedSessionIds: [] });
            return r.apply([{ kind: 'session', session: syntheticSession() }]);
        })}/>
    <Button disabled={busy} title="READ-ONLY FULL AUDIT" onPress={() => void run(() => repo().audit())}/>
    <Button disabled={busy} title="ROLLBACK PROBE" onPress={() => void run(async () => {
            if (!connection.current)
                throw Error('OPENが必要です');
            try {
                await connection.current.transaction(async (tx) => {
                    await tx.run("INSERT INTO xp_daily_awards VALUES ('2099-01-01','uncommitted-probe',0)");
                    throw Error('EXPECTED_ROLLBACK');
                });
            }
            catch (e) {
                if (!(e instanceof Error) || e.message !== 'EXPECTED_ROLLBACK')
                    throw e;
            }
            return { rollback: 'verified', state: await repo().audit() };
        })}/>
    <Button disabled={busy} title="HOLD UNCOMMITTED TRANSACTION 10s" onPress={() => void run(async () => {
            if (!connection.current)
                throw Error('OPENが必要です');
            setLog('未commitの行を挿入します。10秒以内にこの実験を終了すると、次回OPENでrollbackを確認できます。');
            await connection.current.transaction(async (tx) => {
                await tx.run("INSERT INTO xp_daily_awards VALUES ('2099-01-01','uncommitted-probe',0)");
                await new Promise(resolve => setTimeout(resolve, 10000));
                throw Error('EXPECTED_ROLLBACK_AFTER_HOLD');
            });
            return 'unreachable';
        })}/>
    <Button disabled={busy} title="CLOSE CONNECTION" onPress={() => void run(async () => {
            if (connection.current) {
                await connection.current.close();
                connection.current = null;
            }
            return { closed: true };
        })}/>
    <View accessible accessibilityRole="text"><Text selectable style={{ fontSize: 14, lineHeight: 21 }}>{log}</Text></View>
  </ScrollView>;
}
