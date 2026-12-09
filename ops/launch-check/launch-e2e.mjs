// Launch-check E2E (run by ops/launch-check/run.sh; see docs/launch-check.md).
//
// New-user mode: sign up -> verify email (Mailpit) -> build, save, publish and
// run a workflow -> see it complete -> every dashboard page renders real data
// with no console errors -> sign out and back in. Writes /out/creds.json.
// Returning mode (E2E_MODE=returning): that user signs in, runs the workflow
// again and sees the completed count go up. E2E_PAUSE=1 stops before queueing
// the run until /out/go exists, so an outage can be staged meanwhile.
// Crash mode (E2E_MODE=crash): builds Manual Trigger -> Delay (20 s), publishes
// and queues it, writes /out/crash.json and exits; run.sh kills the worker.
//
// Runs inside the browser image on the stack's edge network. localhost:8443
// is forwarded to caddy:443, so the browser sees the same origin and
// certificate as a real client.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { chromium } from "playwright-core";

const ORIGIN = "https://localhost:8443";
const MAILPIT = "http://mailpit:8025";
const OUT = "/out";
const spki = process.env.CA_SPKI;
assert.ok(spki, "CA_SPKI: SPKI pins of the stack's local CA");

const forwarder = createServer((client) => {
  const upstream = connect(443, "caddy");
  client.on("error", () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(8443, "127.0.0.1");
await once(forwarder, "listening");

// Trust only the stack's own local CA (root + intermediate SPKI pins).
const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`] });
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(`pageerror at ${page.url()} (step ${stepNo + 1}): ${e.message}`));

let workflowId;
const returning = process.env.E2E_MODE === "returning";
const crash = process.env.E2E_MODE === "crash";
const creds = returning || crash ? JSON.parse(readFileSync("/out/creds.json", "utf8")) : null;
const email = creds?.email ?? `launch-${Date.now()}@example.test`;
const password = creds?.password ?? `Launch-${randomBytes(12).toString("base64url")}-Pw9!`;
let stepNo = 0;
async function step(name, fn) {
  stepNo += 1;
  const t = Date.now();
  try {
    await fn();
    await page.screenshot({ path: `${OUT}/${String(stepNo).padStart(2, "0")}-${name}.png` });
    console.log(`ok   ${stepNo} ${name} (${Date.now() - t} ms) ${page.url()}`);
  } catch (error) {
    await page.screenshot({ path: `${OUT}/FAIL-${name}.png`, fullPage: true }).catch(() => {});
    console.log(`FAIL ${stepNo} ${name}: ${error.message.split("\n")[0]}`);
    console.log(`url: ${page.url()}`);
    console.log((await page.locator("body").ariaSnapshot().catch(() => "")).slice(0, 4000));
    throw error;
  }
}

async function latestMailLink(to) {
  for (let i = 0; i < 30; i += 1) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
    if (list.messages?.length) {
      const msg = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json();
      const link = (msg.Text ?? "").match(/https:\/\/localhost:8443\/\S+/)?.[0];
      assert.ok(link, "verification link in mail body");
      return link;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no mail for ${to}`);
}

async function signIn() {
  await page.goto(`${ORIGIN}/workflows`);
  await page.waitForURL(/\/login/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL((url) => url.pathname === "/workflows", { timeout: 20_000 });
}

try {
 if (crash) {
  // Crash drill, browser part: build Manual Trigger -> Delay (20 s), publish,
  // queue a run and stop. run.sh then kills the worker during the delay.
  await step("crash-sign-in", signIn);
  let crashId;
  await step("crash-build", async () => {
    await page.goto(`${ORIGIN}/workflows/new`);
    await page.getByLabel("Workflow name").fill("Crash drill workflow");
    await page.getByRole("button", { name: /Manual Trigger/ }).click();
    await page.getByRole("button", { name: /Delay/ }).click();
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/workflows") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save draft" }).click();
    crashId = (await (await saved).json()).workflow.id;
    await page.waitForURL(new RegExp(`/workflows/${crashId}/edit`), { timeout: 15_000 });
    // Connect the nodes and set the delay through the editor's own draft API.
    const status = await page.evaluate(async (id) => {
      const current = await (await fetch(`/api/workflows/${id}`)).json();
      const draft = current.draft;
      const trigger = draft.nodes.find((n) => n.data.config.kind === "manualTrigger");
      const delay = draft.nodes.find((n) => n.data.config.kind === "delay");
      delay.data.config = { ...delay.data.config, amount: 20, unit: "seconds" };
      draft.edges = [{ id: "crash-edge", source: trigger.id, target: delay.id }];
      const response = await fetch(`/api/workflows/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: current.revision, draft }),
      });
      return response.status;
    }, crashId);
    assert.equal(status, 200, "draft update with edge");
  });
  await step("crash-publish", async () => {
    await page.goto(`${ORIGIN}/workflows/${crashId}/edit`);
    await page.getByRole("button", { name: "Publish workflow" }).click();
    await page.getByLabel(/Version 1 is active/).waitFor({ timeout: 15_000 });
  });
  await step("crash-run", async () => {
    await page.reload();
    await page.getByRole("button", { name: "Run workflow" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Run workflow" }).click();
    await dialog.getByText("Workflow queued.").waitFor({ timeout: 15_000 });
    const { writeFileSync } = await import("node:fs");
    writeFileSync("/out/crash.json", JSON.stringify({ workflowId: crashId }));
  });
 } else if (returning) {
  await step("returning-sign-in", async () => {
    await page.goto(`${ORIGIN}/workflows`);
    await page.waitForURL(/\/login/);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await page.waitForURL((url) => url.pathname === "/workflows", { timeout: 20_000 });
    await page.getByText("Launch check workflow").first().waitFor();
  });
  await step("returning-run", async () => {
    await page.goto(`${ORIGIN}/workflows/${creds.workflowId}/edit`);
    await page.getByRole("button", { name: "Run workflow" }).waitFor();
    if (process.env.E2E_PAUSE) {
      const { existsSync, writeFileSync } = await import("node:fs");
      writeFileSync("/out/paused", "");
      while (!existsSync("/out/go")) await new Promise((r) => setTimeout(r, 250));
    }
    await page.getByRole("button", { name: "Run workflow" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Run workflow" }).click();
    await dialog.getByText("Workflow queued.").waitFor({ timeout: 15_000 });
  });
  await step("returning-completes", async () => {
    for (let i = 0; i < 45; i += 1) {
      await page.goto(`${ORIGIN}/`);
      const completed = Number(await page.locator("dt", { hasText: "Completed" }).locator("xpath=following-sibling::dd").innerText());
      if (completed >= creds.completed + 1) {
        const { writeFileSync } = await import("node:fs");
        writeFileSync("/out/creds.json", JSON.stringify({ ...creds, completed }));
        return;
      }
      await page.waitForTimeout(2000);
    }
    throw new Error("new run did not complete in 90 s");
  });
 } else {
  await step("security-headers", async () => {
    // Set by ops/deploy/Caddyfile on every response.
    const response = await page.goto(`${ORIGIN}/login`);
    const headers = response.headers();
    assert.equal(headers["strict-transport-security"], "max-age=31536000", "HSTS");
    assert.equal(headers["x-frame-options"], "DENY", "X-Frame-Options");
    assert.equal(headers["x-content-type-options"], "nosniff", "X-Content-Type-Options");
    assert.equal(headers["referrer-policy"], "strict-origin-when-cross-origin", "Referrer-Policy");
    assert.equal(headers["cross-origin-opener-policy"], "same-origin", "COOP");
    assert.ok(headers["permissions-policy"], "Permissions-Policy");
    assert.equal(headers["server"], undefined, "Server header removed");
    assert.equal(headers["x-powered-by"], undefined, "X-Powered-By removed");
  });
  await step("signup", async () => {
    await page.goto(`${ORIGIN}/signup`);
    await page.getByLabel("Name").fill("Launch Check");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: /create|sign up/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/signup"), { timeout: 20_000 });
  });

  await step("verify-email", async () => {
    const link = await latestMailLink(email);
    await page.goto(link);
    await page.waitForLoadState("networkidle");
    const confirm = page.getByRole("button", { name: /verify|confirm/i });
    if (await confirm.count()) {
      await confirm.first().click();
      await page.waitForLoadState("networkidle");
    }
    await page.getByText(/verified|confirmed/i).first().waitFor({ timeout: 15_000 });
  });

  await step("dashboard", async () => {
    await page.goto(`${ORIGIN}/`);
    if (page.url().includes("/login")) {
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: /sign in|log in/i }).click();
      await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
    }
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(await page.getByRole("region", { name: "Email confirmation" }).count(), 0, "no unverified banner");
  });

  await step("build-and-save", async () => {
    await page.goto(`${ORIGIN}/workflows/new`);
    await page.getByLabel("Workflow name").fill("Launch check workflow");
    await page.getByRole("button", { name: /Manual Trigger/ }).click();
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/workflows") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save draft" }).click();
    workflowId = (await (await saved).json()).workflow.id;
    await page.waitForURL(new RegExp(`/workflows/${workflowId}/edit`), { timeout: 15_000 });
    await page.getByLabel("Workflow name").waitFor();
  });

  await step("publish", async () => {
    await page.getByRole("button", { name: "Publish workflow" }).click();
    await page.getByLabel(/Version 1 is active/).waitFor({ timeout: 15_000 });
  });

  await step("run", async () => {
    await page.goto(`${ORIGIN}/workflows/${workflowId}/edit`);
    await page.getByRole("button", { name: "Run workflow" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Run workflow" }).click();
    await dialog.getByText("Workflow queued.").waitFor({ timeout: 15_000 });
  });

  await step("execution-completes", async () => {
    for (let i = 0; i < 30; i += 1) {
      await page.goto(`${ORIGIN}/executions`);
      const row = page.getByRole("row").filter({ hasText: "Launch check workflow" }).first();
      if (await row.count()) {
        const text = await row.innerText();
        if (/completed/i.test(text)) return;
        if (/failed/i.test(text)) throw new Error(`execution failed: ${text}`);
      }
      await page.waitForTimeout(2000);
    }
    throw new Error("execution did not complete in 60 s");
  });

  for (const path of ["/", "/workflows/new", "/workflows", "/executions", "/analytics", "/integrations", "/settings"]) {
    await step(`page${path.replaceAll("/", "-")}`, async () => {
      const response = await page.goto(`${ORIGIN}${path}`);
      assert.equal(response.status(), 200);
      await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 15_000 });
      assert.equal(await page.getByText(/application error|something went wrong|temporarily unavailable/i).count(), 0);
      assert.equal(await page.getByText(/demo data|synthetic|fixture/i).count(), 0, `demo content on ${path}`);
    });
  }

  await step("sign-out-and-in", async () => {
    await context.clearCookies();
    await page.goto(`${ORIGIN}/workflows`);
    await page.waitForURL(/\/login/);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await page.waitForURL((url) => url.pathname === "/workflows", { timeout: 20_000 });
    await page.getByText("Launch check workflow").first().waitFor();
  });

 }
  assert.equal(consoleErrors.length, 0, `console errors:\n${consoleErrors.join("\n")}`);
  if (!returning && !crash) {
    await page.goto(`${ORIGIN}/`);
    const completed = Number(await page.locator("dt", { hasText: "Completed" }).locator("xpath=following-sibling::dd").innerText());
    const { writeFileSync } = await import("node:fs");
    writeFileSync("/out/creds.json", JSON.stringify({ email, password, workflowId, completed }));
  }
  console.log(`PASS (${stepNo} steps); console errors: 0`);
  for (const e of consoleErrors.slice(0, 10)) console.log(`  console: ${e.slice(0, 200)}`);
} finally {
  await browser.close();
  forwarder.close();
}
