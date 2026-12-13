const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.ASCEND_QA_CHROME,
  });
  try {
    if (process.env.ASCEND_XP_QA_SCOPE !== "lab") {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage(),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(process.env.ASCEND_QA_URL || "http://127.0.0.1:8162");
      await page.getByRole("tab", { name: "PLAYER", exact: true }).click();
      await page.getByRole("tab", { name: "TRAIN", exact: true }).click();
      await page.getByRole("tab", { name: "CAREER", exact: true }).click();
      await page.getByRole("tab", { name: "SHOP", exact: true }).click();
      await page.getByRole("tab", { name: "HOME", exact: true }).click();
      assert.equal(
        await page.evaluate(() => localStorage.getItem("ascend.experience.v1")),
        null,
      );
      await page.reload();
      await page.getByRole("tab", { name: "PLAYER", exact: true }).waitFor();
      assert.equal(
        await page.evaluate(() => localStorage.getItem("ascend.experience.v1")),
        null,
      );
      assert.deepEqual(errors, []);
      await context.close();
    }
    if (process.env.ASCEND_XP_QA_SCOPE !== "main") {
      const lab = await browser.newContext();
      const p = await lab.newPage(),
        labErrors = [];
      p.on("pageerror", (e) => labErrors.push(e.message));
      await p.goto(process.env.ASCEND_XP_LAB_URL || "http://127.0.0.1:8163");
      const click = async (name) => {
        const b = p.getByRole("button", { name, exact: true });
        await b.click();
        await b.waitFor({ state: "visible" });
        await require("node:timers/promises").setTimeout(150);
      };
        await click("OPEN / REOPEN");
      await p.getByText(/"activatedAt": null/).waitFor({ timeout: 30000 });
      await click("ACTIVATE + SYNTHETIC SESSION");
      await p.getByText(/"newlyRecoveredXP": 15/).waitFor();
      await click("ACTIVATE + SYNTHETIC SESSION");
      await p.getByText(/"newlyRecoveredXP": 0/).waitFor();
      await click("READ-ONLY FULL AUDIT");
      await p.getByText(/"totalXP": 15/).waitFor();
      await click("ROLLBACK PROBE");
      await p.getByText(/"rollback": "verified"/).waitFor();
      await click("CLOSE CONNECTION");
      await click("OPEN / REOPEN");
      await p.getByText(/"totalXP": 15/).waitFor();
      await p.reload();
      await click("OPEN / REOPEN");
      await p.getByText(/"totalXP": 15/).waitFor();
      assert.deepEqual(labErrors, []);
      await lab.close();
    }
    console.log(
      `PASS scope=${process.env.ASCEND_XP_QA_SCOPE || "all"}: startup/no-activation or shared WASM lifecycle assertions`,
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
