require("./register.cjs");
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const {
  squatPRFixture,
  workout,
} = require("./fixtures/session-progression.cjs");
const {
  session,
} = require("../../experiments/xp-sqlite-2fb/tests/fixtures.cjs");
const url = process.env.ASCEND_QA_URL || "http://127.0.0.1:8164";
const chrome = process.env.ASCEND_QA_CHROME;
const bytes = (p) =>
  p.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((k) => k !== "ascend.experience.v1")
        .sort()
        .map((k) => [k, localStorage.getItem(k)]),
    ),
  );
(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(chrome ? { executablePath: chrome } : {}),
  });
  try {
    for (const locale of ["en", "ja"]) {
      const context = await browser.newContext({
          viewport: { width: locale === "ja" ? 320 : 390, height: 844 },
          timezoneId: "UTC",
          reducedMotion: "reduce",
        }),
        page = await context.newPage();
      const errors = [],
        requests = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (/wasm|worker-/.test(r.url())) requests.push(r.url());
      });
      await page.clock.setFixedTime(new Date("2026-09-21T12:00:00.000Z"));
      const f = squatPRFixture();
      await page.addInitScript(
        ({ locale, sessions, player }) => {
          if (!localStorage.getItem("xp3-seeded")) {
            localStorage.setItem(
              "ascend.sessions.v1",
              JSON.stringify(sessions),
            );
            localStorage.setItem("ascend.player.v1", JSON.stringify(player));
            localStorage.setItem(
              "ascend.settings.v1",
              JSON.stringify({ version: 1, settings: { locale } }),
            );
            localStorage.setItem("xp3-seeded", "1");
          }
        },
        {
          locale,
          sessions: { version: 1, active: f.active, completed: [f.previous] },
          player: { version: 1, player: f.before },
        },
      );
      await page.addInitScript(() => {
        window.__xpMessages = [];
        window.__xpFault = false;
        window.__xpFaults = 0;
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...args) {
          if (message.type === "prepare")
            window.__xpMessages.push(message.data.source);
          if (
            window.__xpFault &&
            message.type === "prepare" &&
            message.data.source.startsWith("INSERT INTO xp_session_receipts")
          ) {
            window.__xpFault = false;
            window.__xpFaults++;
            queueMicrotask(() =>
              this.dispatchEvent(
                new MessageEvent("message", {
                  data: {
                    id: message.id,
                    error: "Controlled isolated XP write failure",
                  },
                }),
              ),
            );
            return;
          }
          return post.call(this, message, ...args);
        };
      });
      const response = await page.goto(url);
      assert.equal(
        response.headers()["cross-origin-opener-policy"],
        "same-origin",
      );
      assert.ok(
        await page.evaluate(
          () => crossOriginIsolated && typeof SharedArrayBuffer === "function",
        ),
      );
      const home = page.getByTestId("xp-home"),
        click = (name) =>
          page.getByRole("button", { name, exact: true }).click();
      const nav = (name) =>
        page.getByRole("tab", { name, exact: true }).click();
      const activate = locale === "ja" ? "XP記録を開始" : "ACTIVATE XP",
        confirm =
          locale === "ja" ? "XP記録の開始を確定" : "CONFIRM XP ACTIVATION";
      await home.getByRole("button", { name: activate, exact: true }).waitFor();
      assert.equal(
        await page.evaluate(() => localStorage.getItem("ascend.experience.v1")),
        null,
      );
      await click(activate);
      await click(locale === "ja" ? "キャンセル" : "CANCEL");
      assert.equal(
        await page.evaluate(() => localStorage.getItem("ascend.experience.v1")),
        null,
      );
      assert.equal(requests.length, 0);
      const beforeActivation = await bytes(page);
      await click(activate);
      await click(confirm);
      await home
        .getByTestId("xp-total")
        .filter({
          hasText:
            locale === "ja" ? "保存済み累計 · 0 XP" : "Confirmed total · 0 XP",
        })
        .waitFor({ timeout: 60000 });
      assert.deepEqual(await bytes(page), beforeActivation);
      assert.ok(requests.some((u) => u.includes(".wasm")));
      const marker = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("ascend.experience.v1")),
      );
      assert.equal(marker.database, "ascend-experience.db");
      assert.equal(marker.state, "ready");
      await nav(locale === "ja" ? "トレーニング" : "TRAIN");
      await click(locale === "ja" ? "ワークアウト再開" : "RESUME WORKOUT");
      // First genuine UI completion deliberately loses XP transport; ordinary session/Growth/Coins succeed.
      await page.evaluate(() => {
        window.__xpFault = true;
      });
      await page
        .getByRole("textbox", {
          name: locale === "ja" ? "実績の回数" : "Actual reps",
          exact: true,
        })
        .fill("35");
      const began = Date.now();
      await click(locale === "ja" ? "セット完了" : "COMPLETE SET");
      const xp = page.getByTestId("workout-xp").filter({ visible: true });
      await xp
        .getByText(
          locale === "ja" ? /XPを確認できません/ : /XP could not be confirmed/,
        )
        .waitFor({ timeout: 60000 });
      await page
        .getByTestId("session-progression")
        .filter({ visible: true })
        .getByText(
          locale === "ja"
            ? "PR更新 · 1セット"
            : "Sets with PR improvements · 1",
          { exact: true },
        )
        .waitFor();
      await page.waitForFunction(
        (id) =>
          JSON.parse(localStorage.getItem("ascend.rewards.v1")).receipts.some(
            (x) => x.sessionId === id,
          ),
        f.active.id,
      );
      assert.equal(await page.evaluate(() => window.__xpFaults), 1);
      const saved = await bytes(page);
      await xp
        .getByRole("button", {
          name: locale === "ja" ? "XPを再試行" : "RETRY XP",
          exact: true,
        })
        .click();
      await xp
        .getByText(
          locale === "ja" ? "XP記録を保存しました。" : "XP record saved.",
          { exact: true },
        )
        .waitFor();
      await xp
        .getByText(
          locale === "ja" ? "保存済み累計 · 15 XP" : "Confirmed total · 15 XP",
          { exact: true },
        )
        .waitFor();
      assert.deepEqual(await bytes(page), saved);
      console.log(
        "XP3_ACTUAL_UI",
        JSON.stringify({
          locale,
          completionThroughFailureAndRetryMs: Date.now() - began,
          totalXP: 15,
          pageErrors: errors.length,
        }),
      );
      await nav(locale === "ja" ? "ホーム" : "HOME");
      await home.getByTestId("xp-total").getByText(/15 XP/).waitFor();
      await page.reload();
      await page
        .getByTestId("xp-home")
        .getByTestId("xp-total")
        .getByText(/15 XP/)
        .waitFor({ timeout: 60000 });
      assert.deepEqual(await bytes(page), saved);
      // More actual UI completions share the cap. Active fixtures contain no confirmed performance.
      for (let i = 0; i < 4; i++) {
        const next = workout(
          [["squat", [{ type: "reps", reps: 5 }]]],
          200 + i * 10,
        ).active;
        await page.evaluate((active) => {
          const data = JSON.parse(localStorage.getItem("ascend.sessions.v1"));
          data.active = active;
          localStorage.setItem("ascend.sessions.v1", JSON.stringify(data));
        }, next);
        await page.reload();
        await nav(locale === "ja" ? "トレーニング" : "TRAIN");
        await click(locale === "ja" ? "ワークアウト再開" : "RESUME WORKOUT");
        await page
          .getByRole("textbox", {
            name: locale === "ja" ? "実績の回数" : "Actual reps",
            exact: true,
          })
          .fill("5");
        const completedStarted = Date.now();
        await click(locale === "ja" ? "セット完了" : "COMPLETE SET");
        const panel = page.getByTestId("workout-xp").filter({ visible: true });
        await panel
          .getByText(
            locale === "ja" ? "XP記録を保存しました。" : "XP record saved.",
            { exact: true },
          )
          .waitFor();
        await panel
          .getByText(
            locale === "ja"
              ? `保存済み累計 · ${Math.min(60, 30 + i * 15)} XP`
              : `Confirmed total · ${Math.min(60, 30 + i * 15)} XP`,
            { exact: true },
          )
          .waitFor();
        console.log(
          "XP3_NORMAL_COMPLETION",
          JSON.stringify({
            locale,
            index: i,
            visibleSavedMs: Date.now() - completedStarted,
          }),
        );
        await page.waitForFunction(
          (id) =>
            JSON.parse(localStorage.getItem("ascend.rewards.v1")).receipts.some(
              (x) => x.sessionId === id,
            ),
          next.id,
        );
      }
      // Controlled durable completion before XP notification: restart must discover it; day 2 raises Level.
      const coinsBeforeRecovery = await page.evaluate(() =>
        localStorage.getItem("ascend.rewards.v1"),
      );
      const recovered = session(4, 400, "2026-09-22");
      await page.clock.setFixedTime(new Date("2026-09-22T12:00:00.000Z"));
      await page.evaluate((s) => {
        const d = JSON.parse(localStorage.getItem("ascend.sessions.v1"));
        d.completed.unshift(s);
        localStorage.setItem("ascend.sessions.v1", JSON.stringify(d));
      }, recovered);
      await page.reload();
      await nav(locale === "ja" ? "ホーム" : "HOME");
      await home
        .getByTestId("xp-total")
        .getByText(/120 XP/)
        .waitFor({ timeout: 60000 });
      await home.getByText("Level 2", { exact: true }).waitFor();
      assert.equal(
        await page.evaluate(() => localStorage.getItem("ascend.rewards.v1")),
        coinsBeforeRecovery,
      );
      await page.waitForFunction(
        (id) =>
          JSON.parse(
            localStorage.getItem("ascend.player.v1"),
          ).player.finalizedSessionIds.includes(id),
        recovered.id,
      );
      const all = await bytes(page);
      if (locale === "ja")
        await page.evaluate(() => {
          const nodes = [...document.querySelectorAll("*")].filter((el) =>
            [...el.childNodes].some(
              (n) => n.nodeType === 3 && n.textContent.trim(),
            ),
          );
          const styles = nodes.map((el) => ({
            el,
            font: parseFloat(getComputedStyle(el).fontSize),
            line: parseFloat(getComputedStyle(el).lineHeight),
          }));
          for (const { el, font, line } of styles) {
            el.style.fontSize = `${font * 1.5}px`;
            if (Number.isFinite(line)) el.style.lineHeight = `${line * 1.5}px`;
          }
        });
      await home.screenshot({ path: `/tmp/ascend-xp3-${locale}.png` });
      await nav(locale === "ja" ? "トレーニング" : "TRAIN");
      await click(locale === "ja" ? "ワークアウト履歴" : "WORKOUT HISTORY");
      await click(
        (locale === "ja" ? "記録を見る · " : "VIEW SESSION · ") + f.plan.name,
      );
      await page
        .getByTestId("workout-xp")
        .filter({ visible: true })
        .getByText(
          locale === "ja" ? "XP記録を保存しました。" : "XP record saved.",
          { exact: true },
        )
        .waitFor();
      assert.deepEqual(await bytes(page), all);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (locale === "en") {
        // Unknown completion calendar must keep blocking incremental awards on a new day.
        const unknown = session(1, 700, "2026-09-22");
        delete unknown.completionContext;
        await page.evaluate((s) => {
          const d = JSON.parse(localStorage.getItem("ascend.sessions.v1"));
          d.completed.unshift(s);
          localStorage.setItem("ascend.sessions.v1", JSON.stringify(d));
        }, unknown);
        await page.goto(url);
        await home.getByText(/Some XP evidence needs review/).waitFor();
        await page.clock.setFixedTime(new Date("2026-09-23T12:00:00.000Z"));
        const fresh = workout(
          [["squat", [{ type: "reps", reps: 5 }]]],
          900,
        ).active;
        await page.evaluate((active) => {
          const d = JSON.parse(localStorage.getItem("ascend.sessions.v1"));
          d.active = active;
          localStorage.setItem("ascend.sessions.v1", JSON.stringify(d));
        }, fresh);
        await page.goto(url);
        await home.getByText(/Some XP evidence needs review/).waitFor();
        await nav("TRAIN");
        await click("RESUME WORKOUT");
        await page
          .getByRole("textbox", { name: "Actual reps", exact: true })
          .fill("5");
        await click("COMPLETE SET");
        await page.waitForFunction(
          (id) =>
            JSON.parse(localStorage.getItem("ascend.rewards.v1")).receipts.some(
              (r) => r.sessionId === id,
            ),
          fresh.id,
        );
        await nav("HOME");
        await home.getByText(/Some XP evidence needs review/).waitFor();
        await home
          .getByTestId("xp-total")
          .getByText("Confirmed total · 120 XP", { exact: true })
          .waitFor();
        console.log(
          "XP3_GLOBAL_BLOCK preserved: new-day completion did not add XP or erase missing-calendar issue",
        );
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    const legacyContext = await browser.newContext(),
      legacyPage = await legacyContext.newPage();
    const legacy = JSON.stringify({
      version: 1,
      activation: {
        activatedAt: "2026-09-21T00:00:00.000Z",
        excludedSessionIds: [],
      },
    });
    await legacyPage.addInitScript(
      (raw) => localStorage.setItem("ascend.experience.v1", raw),
      legacy,
    );
    await legacyPage.goto(url);
    await legacyPage
      .getByTestId("xp-home")
      .getByText(/requires migration/)
      .waitFor();
    assert.equal(
      await legacyPage.evaluate(() =>
        localStorage.getItem("ascend.experience.v1"),
      ),
      legacy,
    );
    assert.equal(
      await legacyPage
        .getByRole("button", { name: "ACTIVATE XP", exact: true })
        .count(),
      0,
    );
    await legacyContext.close();
    // Unsupported runtime must contain XP failure, retain history and leave all tabs usable.
    const c = await browser.newContext(),
      p = await c.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() =>
      Object.defineProperty(globalThis, "SharedArrayBuffer", {
        value: undefined,
        configurable: true,
      }),
    );
    await p.goto(url);
    await p.getByRole("button", { name: "ACTIVATE XP", exact: true }).click();
    await p
      .getByRole("button", { name: "CONFIRM XP ACTIVATION", exact: true })
      .click();
    await p
      .getByTestId("xp-home")
      .getByText(/XP could not be confirmed/)
      .waitFor();
    assert.equal(
      await p.evaluate(() => localStorage.getItem("ascend.experience.v1")),
      null,
    );
    await p.getByRole("tab", { name: "PLAYER", exact: true }).click();
    await p.getByRole("tab", { name: "SHOP", exact: true }).click();
    assert.deepEqual(errors, []);
    await c.close();
    console.log(
      "PASS XP-3 production main SQLite/WASM activation/cancel/completion/failure/retry/cap/reload/recovery/Level/EN-JA/320px/unsupported isolation",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
