const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  ProductionXPRepository,
  PRODUCTION_XP_DATABASE,
  authorizeProductionName,
} = require("../src/xp/sqlite/production.ts");
const {
  NodeLabDatabase,
} = require("../../experiments/xp-sqlite-2fb/tests/node-database.cjs");
const { XP_KEY, XPRepository } = require("../src/storage/xp-repository.ts");
const {
  SESSION_KEY,
  SessionRepository,
} = require("../src/storage/session-repository.ts");
const {
  session,
  activation,
} = require("../../experiments/xp-sqlite-2fb/tests/fixtures.cjs");
const { workout } = require("./fixtures/session-progression.cjs");
function memory() {
  const values = new Map(),
    writes = [];
  return {
    values,
    writes,
    read: async (k) => values.get(k) ?? null,
    write: async (k, v) => {
      writes.push(k);
      values.set(k, v);
    },
    remove: async () => {
      throw Error("No deletion");
    },
  };
}
function setup(t) {
  const adapter = memory();
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "ascend-xp-production-test-")),
    PRODUCTION_XP_DATABASE,
  );
  const connections = [];
  let time = "2026-09-21T00:00:00.000Z";
  const opener = async () => {
    const db = new NodeLabDatabase(file, PRODUCTION_XP_DATABASE, {
      authorizeName: authorizeProductionName,
    });
    connections.push(db);
    return db;
  };
  const repo = new ProductionXPRepository(adapter, opener, () => time);
  t.after(async () => {
    await repo.close();
    for (const db of connections) await db.close();
  });
  return {
    adapter,
    repo,
    file,
    opener,
    connections,
    setTime: (v) => {
      time = v;
    },
  };
}
const save = (f, completed = [], active = null) =>
  f.adapter.values.set(
    SESSION_KEY,
    JSON.stringify({ version: 1, active, completed }),
  );
test("fresh preparation creates inactive production DB, no startup writes or automatic activation", async (t) => {
  const f = setup(t);
  assert.deepEqual(await f.repo.load(), { kind: "uninitialized" });
  assert.equal(f.connections.length, 0);
  const state = await f.repo.prepare();
  assert.equal(state.kind, "inactive");
  assert.equal(state.summary.totalXP, 0);
  assert.equal(state.summary.activatedAt, null);
  assert.equal((await f.repo.prepare()).kind, "inactive");
  assert.ok(f.adapter.writes.every((k) => k === XP_KEY));
  await assert.rejects(new XPRepository(f.adapter).activate());
  assert.equal(f.connections[0].name, PRODUCTION_XP_DATABASE);
});
for (const version of [1, 2])
  test(`valid legacy v${version} preserved with explicit migration-required`, async (t) => {
    const f = setup(t);
    let data = { version: 1, activation };
    if (version === 2) {
      const { reconcileXP } = require("../src/xp/ledger.ts");
      data = reconcileXP(data, {
        version: 1,
        active: null,
        completed: [session(0), session(4, 100), session(4, 200, "2026-09-22")],
      }).data;
      assert.equal(
        data.dailyAwards.reduce((n, a) => n + a.amount, 0),
        120,
      );
      assert.equal(data.receipts.length, 3);
    }
    const raw = JSON.stringify(data);
    f.adapter.values.set(XP_KEY, raw);
    const state = await f.repo.prepare();
    assert.equal(state.kind, "migration-required");
    assert.equal(state.legacyVersion, version);
    assert.equal(f.adapter.values.get(XP_KEY), raw);
    assert.equal(f.connections.length, 0);
    assert.equal(f.adapter.writes.length, 0);
    await assert.rejects(f.repo.activate());
    await assert.rejects(f.repo.reconcile());
  });
for (const raw of [
  "{bad",
  '{"version":99}',
  JSON.stringify({ version: 3, days: null }),
])
  test("corrupt/unsupported legacy blocks without writes " + raw, async (t) => {
    const f = setup(t);
    f.adapter.values.set(XP_KEY, raw);
    assert.equal((await f.repo.prepare()).kind, "corrupt-or-unsupported");
    assert.equal(f.adapter.values.get(XP_KEY), raw);
    assert.equal(f.connections.length, 0);
  });
test("unreadable marker is unavailable, not zero", async (t) => {
  const f = setup(t);
  f.adapter.read = async () => {
    throw Error("offline");
  };
  const state = await f.repo.prepare();
  assert.equal(state.kind, "temporarily-unavailable");
  assert.equal(state.summary, undefined);
});
for (const stage of [
  "preparing-before",
  "preparing-after",
  "ready-before",
  "ready-after",
  "readback",
])
  test("authority transition retry " + stage, async (t) => {
    const f = setup(t);
    const read = f.adapter.read,
      write = f.adapter.write;
    let once = true;
    f.adapter.write = async (k, v) => {
      const state = JSON.parse(v).state;
      const hit =
        once &&
        ((stage.startsWith("preparing") && state === "preparing") ||
          (stage.startsWith("ready") && state === "ready"));
      if (hit) {
        once = false;
        if (stage.endsWith("before")) throw Error("disk");
        await write(k, v);
        throw Error("ack");
      }
      await write(k, v);
    };
    f.adapter.read = async (k) => {
      const v = await read(k);
      if (stage === "readback" && once && v) {
        once = false;
        throw Error("readback");
      }
      return v;
    };
    assert.equal((await f.repo.prepare()).kind, "temporarily-unavailable");
    f.adapter.read = read;
    f.adapter.write = write;
    assert.equal((await f.repo.prepare()).kind, "inactive");
    assert.equal((await f.repo.audit()).totalXP, 0);
  });
test("missing authority with existing DB preserves saved XP; ready missing identity refuses zero", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  await f.repo.activate();
  save(f, [session(1)]);
  await f.repo.reconcile();
  const raw = f.adapter.values.get(XP_KEY);
  f.adapter.values.delete(XP_KEY);
  assert.equal((await f.repo.prepare()).kind, "corrupt-or-unsupported");
  assert.equal(
    (
      await f.connections[0].transaction(
        (tx) => tx.all("SELECT SUM(amount) AS xp FROM xp_daily_awards"),
        true,
      )
    )[0].xp,
    15,
  );
  f.adapter.values.set(XP_KEY, raw);
  await f.connections[0].transaction((tx) =>
    tx.run("DELETE FROM xp_authority"),
  );
  assert.equal((await f.repo.load()).kind, "corrupt-or-unsupported");
});
test("activation uses durable history and repeat preserves boundary; no backfill", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  const old = session(1),
    { active } = workout([["squat", [{ type: "reps", reps: 5 }]]], 80);
  save(f, [old], active);
  const at = await f.repo.activate();
  assert.deepEqual(at.excludedSessionIds, [old.id]);
  f.setTime("2026-09-22T00:00:00.000Z");
  assert.deepEqual(await f.repo.activate(), at);
  save(f, [old, session(1, 100)]);
  const result = await f.repo.reconcile();
  assert.equal(result.state.totalXP, 15);
  assert.equal(result.state.receipts, 1);
  assert.equal((await f.repo.reconcile()).newlyRecoveredXP, 0);
});
test("activation and real SessionRepository final confirmation share serialization", async (t) => {
  for (const first of [true, false]) {
    const f = setup(t);
    await f.repo.prepare();
    const { active } = workout([["squat", [{ type: "reps", reps: 5 }]]], 10);
    save(f, [], active);
    f.setTime("2026-09-21T12:00:00.000Z");
    const sessions = new SessionRepository(
      f.adapter,
      () => "2026-09-21T12:00:00.000Z",
      () => null,
    );
    await sessions.load();
    const command = {
      type: "confirm",
      sessionId: active.id,
      setId: active.exercises[0].sets[0].id,
      actual: { type: "reps", reps: 5 },
    };
    const work = first
      ? [f.repo.activate(), sessions.commit(command)]
      : [sessions.commit(command), f.repo.activate()];
    await Promise.all(work);
    const result = await f.repo.reconcile();
    assert.equal(result.state.totalXP, first ? 15 : 0);
  }
});
test("activation failure rolls back, late ack preserves activation and awards", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  const db = f.connections[0];
  db.fail = (sql) => {
    if (sql.startsWith("UPDATE xp_metadata SET activation_committed"))
      throw Error("activation fail");
  };
  await assert.rejects(f.repo.activate());
  db.fail = null;
  assert.equal((await f.repo.load()).kind, "inactive");
  await f.repo.activate();
  save(f, [session(2)]);
  let written = false;
  db.fail = (sql) => {
    if (sql.startsWith("INSERT INTO xp_session_receipts")) written = true;
  };
  db.afterCommit = () => {
    if (written) throw Error("ack lost");
  };
  await assert.rejects(f.repo.reconcile());
  db.fail = null;
  db.afterCommit = null;
  assert.equal((await f.repo.reconcile()).newlyRecoveredXP, 0);
  assert.equal((await f.repo.audit()).totalXP, 30);
});
test("durable source only: caller IDs cannot insert fabricated or incomplete Session evidence", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  await f.repo.activate();
  assert.ok((await f.repo.apply(["fake"])).globalIssues.length);
  assert.equal((await f.repo.audit()).totalXP, 0);
  save(f, [session(1)]);
  const id = JSON.parse(f.adapter.values.get(SESSION_KEY)).completed[0].id;
  assert.equal((await f.repo.apply([id, id])).state.totalXP, 15);
  save(f);
  const r = await f.repo.reconcile();
  assert.equal(r.state.totalXP, 15);
  assert.equal(r.state.quarantinedDays, 1);
  assert.equal((await f.repo.load()).kind, "evidence-conflict");
});
test("corrupt Session storage and unsupported DB preserve previous XP", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  await f.repo.activate();
  save(f, [session(1)]);
  await f.repo.reconcile();
  f.adapter.values.set(SESSION_KEY, "bad");
  await assert.rejects(f.repo.reconcile());
  assert.equal((await f.repo.audit()).totalXP, 15);
  await f.connections[0].transaction((tx) => tx.run("PRAGMA user_version=99"));
  assert.equal((await f.repo.load()).kind, "corrupt-or-unsupported");
});
test("reopen uses existing authority without activation or lab evidence", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  await f.repo.activate();
  save(f, [session(4)]);
  await f.repo.reconcile();
  const before = new Map(f.adapter.values);
  await f.repo.close();
  const other = new ProductionXPRepository(f.adapter, f.opener);
  t.after(() => other.close());
  assert.equal((await other.prepare()).summary.totalXP, 60);
  assert.deepEqual(f.adapter.values, before);
});
test("production rejects experiment connection and changed legacy fingerprint stays blocked", async (t) => {
  const f = setup(t);
  const raw = JSON.stringify({ version: 1, activation });
  f.adapter.values.set(XP_KEY, raw);
  const first = await f.repo.load();
  f.adapter.values.set(
    XP_KEY,
    JSON.stringify({
      version: 1,
      activation: { ...activation, excludedSessionIds: ["old"] },
    }),
  );
  const second = await f.repo.prepare();
  assert.equal(second.kind, "migration-required");
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.equal(f.adapter.writes.length, 0);
  f.adapter.values.delete(XP_KEY);
  const bad = new ProductionXPRepository(f.adapter, async () => ({
    name: "ascend-xp-sqlite-lab-native.db",
    close: async () => {},
    transaction: async () => {
      throw Error("must not query");
    },
  }));
  assert.equal((await bad.prepare()).kind, "corrupt-or-unsupported");
  assert.equal(f.adapter.writes.length, 0);
});
test("interrupted SQL preparation retries original authority; disk full never activates", async (t) => {
  const f = setup(t);
  const db = await f.opener();
  const custom = new ProductionXPRepository(f.adapter, async () => db);
  t.after(() => custom.close());
  let once = true;
  db.fail = (sql) => {
    if (once && sql.startsWith("CREATE TABLE xp_activation")) {
      once = false;
      throw Error("SQLITE_FULL");
    }
  };
  assert.equal((await custom.prepare()).kind, "temporarily-unavailable");
  const saved = f.adapter.values.get(XP_KEY);
  assert.equal(JSON.parse(saved).state, "preparing");
  db.fail = null;
  assert.equal((await custom.prepare()).kind, "inactive");
  assert.equal(
    JSON.parse(f.adapter.values.get(XP_KEY)).identity,
    JSON.parse(saved).identity,
  );
  assert.equal((await custom.audit()).activatedAt, null);
});
test("ready authority with inaccessible or missing DB never falls back to AsyncStorage zero", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  const original = f.adapter.values.get(XP_KEY);
  await f.repo.close();
  const blocked = new ProductionXPRepository(f.adapter, async () => {
    throw Error("SQLITE_BUSY");
  });
  assert.equal((await blocked.load()).kind, "temporarily-unavailable");
  assert.equal(f.adapter.values.get(XP_KEY), original);
  fs.renameSync(f.file, f.file + ".backup");
  const result = await f.repo.load();
  assert.ok(
    ["temporarily-unavailable", "corrupt-or-unsupported"].includes(result.kind),
  );
  assert.equal(result.summary, undefined);
  assert.equal(f.adapter.values.get(XP_KEY), original);
});
test("activation and award confirmation-read failure retain commits for idempotent retry", async (t) => {
  const f = setup(t);
  await f.repo.prepare();
  save(f);
  const db = f.connections[0];
  let committed = false;
  db.fail = (sql) => {
    if (sql.startsWith("UPDATE xp_metadata SET activation_committed"))
      db.afterCommit = () => {
        committed = true;
      };
    else if (committed && sql === "PRAGMA foreign_keys")
      throw Error("readback unavailable");
  };
  await assert.rejects(f.repo.activate(), /readback unavailable/);
  db.fail = null;
  db.afterCommit = null;
  const at = await f.repo.activate();
  assert.equal(at.activatedAt, "2026-09-21T00:00:00.000Z");
  committed = false;
  save(f, [session(1)]);
  db.fail = (sql) => {
    if (sql.startsWith("INSERT INTO xp_session_receipts"))
      db.afterCommit = () => {
        committed = true;
      };
    else if (committed && sql === "PRAGMA foreign_keys")
      throw Error("award readback unavailable");
  };
  await assert.rejects(f.repo.reconcile(), /award readback unavailable/);
  db.fail = null;
  db.afterCommit = null;
  assert.equal((await f.repo.reconcile()).newlyRecoveredXP, 0);
  assert.equal((await f.repo.audit()).totalXP, 15);
});
