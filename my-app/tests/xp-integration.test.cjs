const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setup, session } = require("./fixtures/xp3.cjs");
const { XPController } = require("../src/xp/controller.ts");
const { cumulativeXPForLevel } = require("../src/xp/level.ts");
const { SessionRepository } = require("../src/storage/session-repository.ts");
const { workout } = require("./fixtures/session-progression.cjs");
const { XP_KEY } = require("../src/storage/xp-repository.ts");
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("startup, inactive workout, and hydration failure never prepare or activate XP", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.start();
  assert.equal(f.connections.length, 0);
  await f.controller.setHydration("error");
  await f.controller.activate();
  assert.equal(f.connections.length, 0);
  await f.controller.setHydration("ready");
  await f.controller.completed("fake");
  assert.equal(f.controller.view.status, "uninitialized");
  assert.equal(f.writes.length, 0);
});
test("explicit activation excludes durable history; repeated activation keeps boundary and active session may qualify", async (t) => {
  const f = setup(t);
  const old = session(4);
  f.save([old]);
  await f.controller.setHydration("ready");
  await Promise.all([f.controller.activate(), f.controller.activate()]);
  assert.equal(f.controller.view.summary.totalXP, 0);
  const at = f.controller.view.summary.activatedAt;
  f.setTime("2026-09-22T00:00:00.000Z");
  await f.controller.activate();
  assert.equal(f.controller.view.summary.activatedAt, at);
  const fresh = session(1, 100);
  f.save([fresh, old]);
  await f.controller.completed(fresh.id);
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.ok(f.writes.every((k) => k === XP_KEY));
});
for (const [sets, xp] of [
  [0, 0],
  [1, 15],
  [2, 30],
  [3, 45],
  [4, 60],
  [5, 60],
])
  test(`integrated controller/durable SQLite ${sets} eligible sets -> ${xp}`, async (t) => {
    const f = setup(t);
    f.save();
    await f.controller.setHydration("ready");
    await f.controller.activate();
    const s = session(sets);
    f.save([s]);
    await f.controller.completed(s.id);
    await f.controller.inspect(s.id);
    assert.equal(f.controller.view.summary.totalXP, xp);
    assert.equal(f.controller.view.sessions[s.id].kind, "saved");
    assert.equal(f.controller.view.sessions[s.id].eligibleSets, sets);
    await f.controller.completed(s.id);
    assert.equal(f.controller.view.summary.totalXP, xp);
  });
test("same day cap, captured next day and Level derived without independent persistence", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(3),
    b = session(3, 100),
    c = session(4, 200, "2026-09-22");
  f.save([c, b, a]);
  await f.controller.completed(a.id);
  await f.controller.completed(b.id);
  assert.equal(f.controller.view.summary.totalXP, 60);
  await f.controller.completed(c.id);
  assert.equal(f.controller.view.summary.totalXP, 120);
  assert.equal(f.controller.progress().level, 2);
  assert.equal(f.controller.progress().xpIntoLevel, 20);
  assert.ok(
    f.timings.some((e) => e.operation === "apply" && e.queueWaitMs >= 0),
  );
});
for (const [type, valid] of [
  ["time", false],
  ["time", true],
  ["weight_reps", true],
])
  test(`actual ${type} eligibility ${valid}`, async (t) => {
    const f = setup(t);
    f.save();
    await f.controller.setHydration("ready");
    await f.controller.activate();
    const actual =
      type === "time"
        ? { type, seconds: valid ? 20 : 19 }
        : { type, reps: 5, weightKg: 0 };
    const s = workout(
      [[type === "time" ? "plank" : "bench-press", [actual]]],
      20,
    ).completed;
    s.completionContext = {
      version: 1,
      completedAt: s.completedAt,
      localDay: "2026-09-21",
      timeZone: "UTC",
      offsetMinutes: 0,
    };
    f.save([s]);
    await f.controller.completed(s.id);
    assert.equal(f.controller.view.summary.totalXP, valid ? 15 : 0);
  });
test("saved Session before XP and root remount/foreground recover once without Summary", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  f.save([session(2)]);
  await f.remount();
  assert.equal(f.controller.view.summary.totalXP, 30);
  await Promise.all([
    f.controller.foreground(),
    f.controller.foreground(),
    f.controller.retry(),
  ]);
  assert.equal(f.controller.view.summary.totalXP, 30);
  assert.equal(f.controller.view.summary.receipts, 1);
});
test("XP failure preserves workout and previous XP; explicit retry recovers without repeating completion", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(1),
    b = session(1, 100);
  f.save([a]);
  await f.controller.completed(a.id);
  f.connections[0].fail = (sql) => {
    if (sql.startsWith("INSERT INTO xp_session_receipts"))
      throw Error("SQLITE_BUSY");
  };
  f.save([b, a]);
  const bytes = f.values.get("ascend.sessions.v1");
  await f.controller.completed(b.id);
  assert.equal(f.controller.view.status, "temporarily-unavailable");
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.equal(f.controller.view.stale, true);
  assert.equal(f.values.get("ascend.sessions.v1"), bytes);
  f.connections[0].fail = null;
  await f.controller.retry();
  assert.equal(f.controller.view.summary.totalXP, 30);
  assert.equal(f.values.get("ascend.sessions.v1"), bytes);
});
test("activation lost acknowledgment retries original activation rather than excluding newly completed Session", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.repo.prepare();
  const db = f.connections[0];
  db.fail = (sql) => {
    if (sql.startsWith("UPDATE xp_metadata SET activation_committed"))
      db.afterCommit = () => {
        db.afterCommit = null;
        throw Error("ack");
      };
  };
  await f.controller.activate();
  assert.equal(
    f.controller.view.summary.activatedAt,
    "2026-09-21T00:00:00.000Z",
  );
  db.afterCommit = null;
  db.fail = null;
  f.save([session(1)]);
  f.setTime("2026-09-22T00:00:00.000Z");
  await f.controller.retry();
  assert.equal(f.controller.view.summary.totalXP, 15);
});
test("known source deletion quarantines day and preserves award; unknown context blocks unsafe batch", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(1);
  f.save([a]);
  await f.controller.completed(a.id);
  f.save();
  await f.controller.retry();
  assert.equal(f.controller.view.status, "evidence-conflict");
  assert.equal(f.controller.view.summary.totalXP, 15);
  const b = session(1, 100);
  delete b.completionContext;
  f.save([b]);
  await f.controller.retry();
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.ok(f.controller.view.globalIssues.length);
  const healthy = session(1, 200, "2026-09-22");
  f.save([healthy, b]);
  await f.controller.completed(healthy.id);
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.ok(f.controller.view.globalIssues.length);
  assert.equal(f.controller.view.status, "evidence-conflict");
});
test("legacy/corrupt XP blocks explicitly, without opening SQL or changing bytes", async (t) => {
  for (const raw of [
    JSON.stringify({
      version: 1,
      activation: {
        activatedAt: "2026-09-21T00:00:00.000Z",
        excludedSessionIds: [],
      },
    }),
    "bad",
  ]) {
    const f = setup(t);
    f.save();
    f.values.set(XP_KEY, raw);
    await f.controller.setHydration("ready");
    await f.controller.activate();
    assert.ok(
      ["migration-required", "corrupt-or-unsupported"].includes(
        f.controller.view.status,
      ),
    );
    assert.equal(f.connections.length, 0);
    assert.equal(f.values.get(XP_KEY), raw);
  }
});
test("coalesces recovery and does not lose completion arriving during a running reconciliation", async () => {
  let release, entered;
  const gate = new Promise((r) => (release = r)),
    start = new Promise((r) => (entered = r));
  const calls = [];
  const summary = {
    totalXP: 0,
    level: 1,
    receipts: 0,
    sets: 0,
    quarantinedDays: 0,
    activatedAt: "2026-09-21T00:00:00.000Z",
  };
  const port = {
    load: async () => ({ kind: "active", summary }),
    reconcile: async () => {
      calls.push("reconcile");
      entered();
      await gate;
      return { state: summary, globalIssues: [], newlyRecoveredXP: 0 };
    },
    apply: async (ids) => {
      calls.push(ids.join());
      return { state: summary, globalIssues: [], newlyRecoveredXP: 0 };
    },
    close: async () => calls.push("close"),
  };
  const c = new XPController(port, () => {});
  const run = c.setHydration("ready");
  await start;
  c.completed("new");
  c.foreground();
  c.foreground();
  release();
  await run;
  assert.equal(calls.filter((x) => x === "reconcile").length, 2);
  await c.stop();
  assert.equal(calls.at(-1), "close");
});
test("dispose during in-flight work suppresses obsolete publication and closes after completion", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const values = [];
  let closed = false;
  const c = new XPController(
    {
      load: async () => {
        await gate;
        return { kind: "uninitialized" };
      },
      close: async () => {
        closed = true;
      },
    },
    (v) => values.push(v),
  );
  const run = c.start();
  await tick();
  const before = values.length,
    stop = c.stop();
  release();
  await run;
  await stop;
  assert.equal(values.length, before);
  assert.equal(closed, true);
});
test("Level specification thresholds", () => {
  for (const [l, xp] of [
    [1, 0],
    [2, 100],
    [3, 225],
    [5, 550],
    [10, 1800],
    [15, 3675],
    [20, 6175],
    [30, 13050],
    [50, 34300],
  ])
    assert.equal(cumulativeXPForLevel(l), BigInt(xp));
});
test("active Session at activation qualifies only after real durable final confirmation; failed commit emits no XP", async (t) => {
  const f = setup(t);
  const { active } = workout([["squat", [{ type: "reps", reps: 5 }]]], 20);
  f.save([], active);
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const sessions = new SessionRepository(
    f.adapter,
    () => "2026-09-21T00:01:00.000Z",
    () => "UTC",
  );
  await sessions.load();
  const command = {
    type: "confirm",
    sessionId: active.id,
    setId: active.exercises[0].sets[0].id,
    actual: { type: "reps", reps: 5 },
  };
  const write = f.adapter.write;
  f.adapter.write = async (k, v) => {
    if (k === "ascend.sessions.v1") throw Error("session disk failure");
    return write(k, v);
  };
  await assert.rejects(sessions.commit(command));
  assert.equal(f.controller.view.summary.totalXP, 0);
  f.adapter.write = write;
  await sessions.commit(command);
  await f.controller.completed(active.id);
  assert.equal(f.controller.view.summary.totalXP, 15);
  await sessions.commit(command);
  await f.controller.completed(active.id);
  assert.equal(f.controller.view.summary.receipts, 1);
});
test("metadata changes remain readable, changed actual evidence quarantines without lowering XP", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(1);
  f.save([a]);
  await f.controller.completed(a.id);
  await f.controller.inspect(a.id);
  a.name = "renamed";
  f.save([a]);
  await f.controller.retry();
  assert.equal(f.controller.view.status, "active");
  assert.equal(f.controller.view.sessions[a.id].kind, "saved");
  a.exercises[0].sets[0].result.actual.reps = 9;
  f.save([a]);
  await f.controller.retry();
  assert.equal(f.controller.view.status, "evidence-conflict");
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.equal(f.controller.view.sessions[a.id].kind, "conflict");
});
test("corrupt Session evidence and invalid actuals preserve confirmed XP; recovery after restored source", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(1);
  f.save([a]);
  await f.controller.completed(a.id);
  const raw = f.values.get("ascend.sessions.v1");
  f.values.set("ascend.sessions.v1", "broken");
  await f.controller.retry();
  assert.equal(f.controller.view.status, "temporarily-unavailable");
  assert.equal(f.controller.view.summary.totalXP, 15);
  a.exercises[0].sets[0].result.actual.reps = -1;
  f.save([a]);
  await f.controller.retry();
  assert.equal(f.controller.view.summary.totalXP, 15);
  f.values.set("ascend.sessions.v1", raw);
  await f.controller.retry();
  assert.equal(f.controller.view.status, "active");
});
test("award acknowledgment loss keeps confirmed total and retry never labels zero as Session XP", async (t) => {
  const f = setup(t);
  f.save();
  await f.controller.setHydration("ready");
  await f.controller.activate();
  const a = session(1);
  f.save([a]);
  const db = f.connections[0];
  db.fail = (sql) => {
    if (sql.startsWith("INSERT INTO xp_session_receipts"))
      db.afterCommit = () => {
        db.afterCommit = null;
        throw Error("lost XP ack");
      };
  };
  await f.controller.completed(a.id);
  assert.equal(f.controller.view.summary.totalXP, 15);
  assert.equal(f.controller.view.status, "temporarily-unavailable");
  db.fail = null;
  await f.controller.retry();
  await f.controller.inspect(a.id);
  assert.equal(f.controller.view.sessions[a.id].kind, "saved");
  assert.equal(f.controller.view.summary.totalXP, 15);
});
test("activation is paused if Session hydration fails while SQLite prepares", async () => {
  let entered, release;
  const start = new Promise((r) => (entered = r)),
    gate = new Promise((r) => (release = r));
  let activated = 0;
  const port = {
    load: async () => ({ kind: "uninitialized" }),
    prepare: async () => {
      entered();
      await gate;
      return {
        kind: "inactive",
        summary: {
          totalXP: 0,
          level: 1,
          receipts: 0,
          sets: 0,
          quarantinedDays: 0,
          activatedAt: null,
        },
      };
    },
    activate: async () => activated++,
    close: async () => {},
  };
  const c = new XPController(port, () => {});
  await c.setHydration("ready");
  const run = c.activate();
  await start;
  c.setHydration("error");
  release();
  await run;
  assert.equal(activated, 0);
  assert.equal(c.view.status, "session-unavailable");
  await c.stop();
});
test("a completion arriving during failed recovery is processed in one bounded follow-up", async () => {
  let entered,
    release,
    calls = 0;
  const gate = new Promise((r) => (release = r)),
    start = new Promise((r) => (entered = r));
  const summary = {
    totalXP: 0,
    level: 1,
    receipts: 0,
    sets: 0,
    quarantinedDays: 0,
    activatedAt: "2026-09-21T00:00:00.000Z",
  };
  const c = new XPController(
    {
      load: async () => ({ kind: "active", summary }),
      reconcile: async () => {
        calls++;
        if (calls === 1) {
          entered();
          await gate;
          throw Error("first failure");
        }
        return {
          state: { ...summary, totalXP: 15 },
          newlyRecoveredXP: 15,
          globalIssues: [],
        };
      },
      close: async () => {},
    },
    () => {},
  );
  const run = c.setHydration("ready");
  await start;
  c.completed("new-durable");
  release();
  await run;
  assert.equal(c.view.summary.totalXP, 15);
  assert.equal(calls, 2);
  await c.stop();
});
test("closing a Summary during receipt inspection cannot republish stale Session details", async () => {
  let release, entered;
  const start = new Promise((r) => (entered = r)),
    gate = new Promise((r) => (release = r));
  const summary = {
    totalXP: 0,
    level: 1,
    receipts: 0,
    sets: 0,
    quarantinedDays: 0,
    activatedAt: "2026-09-21T00:00:00.000Z",
  };
  const c = new XPController(
    {
      load: async () => ({ kind: "active", summary }),
      reconcile: async () => ({
        state: summary,
        newlyRecoveredXP: 0,
        globalIssues: [],
      }),
      sessionState: async () => {
        entered();
        await gate;
        return { kind: "saved", eligibleSets: 1, dayXP: 15 };
      },
      close: async () => {},
    },
    () => {},
  );
  await c.setHydration("ready");
  const run = c.inspect("closed");
  await start;
  c.release("closed");
  release();
  await run;
  assert.equal(c.view.sessions.closed, undefined);
  await c.stop();
});
test("a definitive corrupt authority discovered after apply failure stays blocked, not masked as a transient failure", async () => {
  let loads = 0;
  const summary = {
    totalXP: 15,
    level: 1,
    receipts: 1,
    sets: 1,
    quarantinedDays: 0,
    activatedAt: "2026-09-21T00:00:00.000Z",
  };
  const c = new XPController(
    {
      load: async () =>
        ++loads === 1
          ? { kind: "active", summary }
          : {
              kind: "corrupt-or-unsupported",
              error: "Unsupported database schema",
            },
      reconcile: async () => {
        throw Error("schema changed");
      },
      close: async () => {},
    },
    () => {},
  );
  await c.setHydration("ready");
  assert.equal(c.view.status, "corrupt-or-unsupported");
  assert.equal(c.view.summary.totalXP, 15);
  assert.equal(c.view.stale, true);
  await c.stop();
});

test("failed readonly receipt inspection marks the retained total stale without awarding or zeroing XP", async () => {
  const summary = {
    totalXP: 15,
    level: 1,
    receipts: 1,
    sets: 1,
    quarantinedDays: 0,
    activatedAt: "2026-09-21T00:00:00.000Z",
  };
  const c = new XPController(
    {
      load: async () => ({ kind: "active", summary }),
      reconcile: async () => ({
        state: summary,
        newlyRecoveredXP: 0,
        globalIssues: [],
      }),
      sessionState: async () => {
        throw Error("read unavailable");
      },
      close: async () => {},
    },
    () => {},
  );
  await c.setHydration("ready");
  await c.inspect("stored");
  assert.equal(c.view.status, "temporarily-unavailable");
  assert.equal(c.view.stale, true);
  assert.equal(c.view.summary.totalXP, 15);
  assert.equal(c.view.sessions.stored.kind, "unavailable");
  await c.stop();
});
