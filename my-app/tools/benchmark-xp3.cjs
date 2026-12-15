require("../tests/register.cjs");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { setup, representative } = require("../tests/fixtures/xp3.cjs");
const { workout } = require("../tests/fixtures/session-progression.cjs");
const { SessionRepository } = require("../src/storage/session-repository.ts");
const p95 = (v) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1];
(async () => {
  for (const n of [100, 500, 1000, 5000]) {
    const cleanup = [];
    const f = setup({ after: (fn) => cleanup.push(fn) });
    f.setTime("2040-01-01T12:00:00.000Z");
    f.save(representative(n));
    const samples = {
      sessionCommitMs: [],
      xpApplyMs: [],
      queueWaitMs: [],
      controllerPublicationMs: [],
    };
    try {
      const init = performance.now();
      await f.controller.setHydration("ready");
      await f.repo.prepare();
      const initializationMs = performance.now() - init;
      await f.controller.activate();
      const r = new SessionRepository(
        f.adapter,
        () => "2040-01-01T12:00:00.000Z",
        () => "UTC",
      );
      await r.load();
      for (let i = 0; i < 20; i++) {
        const { plan } = workout(
          [["squat", [{ type: "reps", reps: 5 }]]],
          20 + i * 10,
        );
        const active = (
          await r.commit({
            type: "start",
            plan,
            library: require("../src/data/exercises.ts").standardExercises,
          })
        ).active;
        const start = performance.now();
        await r.commit({
          type: "confirm",
          sessionId: active.id,
          setId: active.exercises[0].sets[0].id,
          actual: { type: "reps", reps: 5 },
        });
        samples.sessionCommitMs.push(performance.now() - start);
        const notified = performance.now();
        await f.controller.completed(active.id);
        const publication = performance.now() - notified;
        const timing = f.timings.filter((e) => e.operation === "apply").at(-1);
        samples.xpApplyMs.push(timing.workMs);
        samples.queueWaitMs.push(timing.queueWaitMs);
        samples.controllerPublicationMs.push(
          publication - timing.workMs - timing.queueWaitMs,
        );
      }
      assert.equal(f.controller.view.summary.totalXP, 60);
      const start = performance.now();
      await f.controller.retry();
      const fullReconciliationMs = performance.now() - start;
      console.log(
        JSON.stringify({
          historySessions: n,
          samples: 20,
          initializationMs: +initializationMs.toFixed(2),
          fullReconciliationMs: +fullReconciliationMs.toFixed(2),
          p95: Object.fromEntries(
            Object.entries(samples).map(([k, v]) => [k, +p95(v).toFixed(2)]),
          ),
          scope:
            "Node SQLite + memory AsyncStorage adapter; real SessionRepository + XPController; no React/native bridge/render",
        }),
      );
    } finally {
      for (const fn of cleanup) await fn();
    }
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
