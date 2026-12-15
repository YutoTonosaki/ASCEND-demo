const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  ProductionXPRepository,
  authorizeProductionName,
  PRODUCTION_XP_DATABASE,
} = require("../../src/xp/sqlite/production.ts");
const { XPController } = require("../../src/xp/controller.ts");
const {
  NodeLabDatabase,
} = require("../../../experiments/xp-sqlite-2fb/tests/node-database.cjs");
const { SESSION_KEY } = require("../../src/storage/session-repository.ts");
const {
  session,
  representative,
} = require("../../../experiments/xp-sqlite-2fb/tests/fixtures.cjs");
function setup(t) {
  const values = new Map(),
    writes = [];
  const adapter = {
    read: async (k) => values.get(k) ?? null,
    write: async (k, v) => {
      writes.push(k);
      values.set(k, v);
    },
    remove: async () => {
      throw Error("no delete");
    },
  };
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "ascend-xp3-")),
    PRODUCTION_XP_DATABASE,
  );
  const connections = [],
    timings = [];
  let now = "2026-09-21T00:00:00.000Z";
  const open = async () => {
    const db = new NodeLabDatabase(file, PRODUCTION_XP_DATABASE, {
      authorizeName: authorizeProductionName,
    });
    connections.push(db);
    return db;
  };
  const repo = new ProductionXPRepository(
    adapter,
    open,
    () => now,
    (e) => timings.push(e),
  );
  let controller = new XPController(repo, () => {});
  const f = {
    adapter,
    values,
    writes,
    connections,
    repo,
    timings,
    setTime: (x) => (now = x),
    save: (completed = [], active = null) =>
      values.set(
        SESSION_KEY,
        JSON.stringify({ version: 1, completed, active }),
      ),
    get controller() {
      return controller;
    },
    remount: async () => {
      await controller.stop();
      const r = new ProductionXPRepository(adapter, open, () => now);
      controller = new XPController(r, () => {});
      await controller.setHydration("ready");
      return controller;
    },
  };
  t.after(async () => {
    await controller.stop();
    for (const db of connections) await db.close();
  });
  return f;
}
module.exports = { setup, session, representative };
