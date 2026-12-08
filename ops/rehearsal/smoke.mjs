import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { closeBrowser } from "./lifecycle.mjs";
import { openBrowserTunnel } from "./browser-tunnel.mjs";

const env = process.env;
for (const name of ["SELENIUM_REMOTE_URL", "SELENIUM_REMOTE_CAPABILITIES", "SELENIUM_REMOTE_HEADERS"]) {
  assert(!(name in env), name + " is set. Clear remote configuration to use a local browser.");
}
const origin = new URL(env.REHEARSAL_ORIGIN);
const project = env.REHEARSAL_PROJECT;
assert.match(project, /^ff-rehearsal-[a-f0-9]{16}$/);
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(origin.protocol, "http:");
assert.equal(origin.port, env.REHEARSAL_PORT);
const gateFile = join(env.REHEARSAL_CONTROL, "active", "admission-open");
const options = ["--context", env.REHEARSAL_DOCKER_CONTEXT];
const composeOptions = [...options, "compose", "--env-file", "/dev/null",
  "--project-name", project, "--project-directory", env.REHEARSAL_CONFIG,
  "--file", join(env.REHEARSAL_CONFIG, "compose.yaml")];

function docker(args, settings = {}) {
  return execFileSync("docker", args, {
    encoding: "utf8", timeout: 120_000, maxBuffer: 2_000_000,
    ...settings,
  })?.trim() ?? "";
}

function compose(...args) {
  return docker([...composeOptions, ...args]);
}

function db(sql, { role = "rehearsal_owner", database = env.REHEARSAL_DB_NAME } = {}) {
  const password = role === "rehearsal_runtime" ? env.REHEARSAL_RUNTIME_PASSWORD : env.REHEARSAL_OWNER_PASSWORD;
  return docker([...composeOptions, "exec", "-T", "-e", "PGPASSWORD", "db",
    "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1",
    "-U", role, "-d", database], { env: { ...env, PGPASSWORD: password }, input: sql });
}

function gate(open) {
  if (open) writeFileSync(gateFile, "");
  else rmSync(gateFile, { force: true });
}

function startBrowserContainer() {
  compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", "45", "browser");
  const id = compose("ps", "-q", "browser");
  assert.match(id, /^[a-f0-9]{64}$/);
  const [info] = JSON.parse(docker([...options, "inspect", id]));
  const network = project + "_browser_frontend";
  const host = info.HostConfig;
  assert.equal(info.Config.Labels["com.docker.compose.project"], project);
  assert.equal(info.Config.Labels["com.docker.compose.service"], "browser");
  assert.equal(info.Config.User, "pwuser");
  assert.deepEqual(info.Config.Env.filter(value => value.startsWith("REHEARSAL_")), ["REHEARSAL_ORIGIN=" + origin.origin]);
  assert.equal(host.Init, true);
  assert.equal(host.Privileged, false);
  assert.equal(host.ReadonlyRootfs, true);
  assert.equal(host.IpcMode, "private");
  assert(["", "private"].includes(host.PidMode));
  assert.deepEqual(host.CapDrop, ["ALL"]);
  assert.equal((host.CapAdd ?? []).length, 0);
  assert(host.SecurityOpt.some(value => /^no-new-privileges[:=]true$/.test(value)));
  assert.equal(Object.keys(host.PortBindings ?? {}).length, 0);
  assert(info.Mounts.every(mount => mount.Type === "tmpfs"));
  assert.deepEqual(Object.keys(info.NetworkSettings.Networks), [network]);
  const [bridge] = JSON.parse(docker([...options, "network", "inspect", network]));
  assert.equal(bridge.Internal, true);
  assert.equal(bridge.Options["com.docker.network.bridge.gateway_mode_ipv4"], "isolated");
  console.log("Browser container is project-owned with private namespaces and an isolated ingress-only network");
}

async function until(label, check, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(750);
  }
  throw new Error("Timed out waiting for " + label);
}

async function webReady() {
  await until("production web", async () => {
    const response = await fetch(new URL("/api/auth/csrf", origin), { signal: AbortSignal.timeout(3000) }).catch(() => null);
    return response?.status === 200 && !!(await response.json()).csrfToken;
  });
}

function verifyDatabase() {
  const migrations = join(env.REHEARSAL_SCRATCH, "context/packages/db/prisma/migrations");
  const expected = readdirSync(migrations, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort().map(name => name + "|" +
      createHash("sha256").update(readFileSync(join(migrations, name, "migration.sql"))).digest("hex"));
  const applied = db('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at, migration_name;');
  assert.deepEqual(applied.split("\n"), expected, "Migration order or checksum mismatch");
  assert.equal(db("SELECT count(*) FROM _prisma_migrations;"), String(expected.length));
  assert.equal(db(`SELECT count(*), count(*) FILTER (WHERE c.relowner = 'rehearsal_owner'::regrole)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r';`), "12|12");

  assert.equal(db(`SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname IN ('WorkflowExecution_manual_active_org_idx', 'OrganizationInvitation_one_active_pending_key')
      AND i.indisvalid AND i.indisready AND i.indpred IS NOT NULL;`), "2");

  const checks = db(`SELECT current_user, db.datdba::regrole, NOT r.rolsuper AND NOT r.rolcreatedb AND
    NOT r.rolcreaterole AND NOT r.rolbypassrls AND NOT r.rolinherit AND NOT r.rolreplication
    AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid),
    has_table_privilege('"ManualExecutionReceipt"', 'SELECT'),
    has_table_privilege('"ManualExecutionReceipt"', 'INSERT'),
    has_table_privilege('"ManualExecutionReceipt"', 'UPDATE'),
    has_table_privilege('"ManualExecutionReceipt"', 'DELETE'),
    has_table_privilege('"ManualExecutionReceipt"', 'TRUNCATE'),
    has_table_privilege('"HttpQuotaPolicy"', 'SELECT'),
    has_table_privilege('"HttpQuotaPolicy"', 'INSERT'),
    has_table_privilege('"HttpAdmission"', 'UPDATE'),
    has_column_privilege('"HttpAdmission"', 'releasedAt', 'UPDATE'),
    has_column_privilege('"HttpAdmission"', 'releaseReason', 'UPDATE'),
    has_column_privilege('"HttpAdmission"', 'id', 'UPDATE'),
    has_table_privilege('_prisma_migrations', 'SELECT')
    FROM pg_roles r, pg_database db WHERE r.rolname = current_user AND db.datname = current_database();`,
  { role: "rehearsal_runtime" });
  assert.equal(checks, "rehearsal_runtime|rehearsal_owner|t|t|t|f|f|f|t|f|f|t|t|f|f");
  assert.equal(db(`SELECT count(*) FROM (VALUES
    ('Organization', true, true, false), ('User', true, true, false),
    ('OrganizationMember', true, true, true), ('OrganizationInvitation', true, true, false),
    ('Workflow', true, true, true), ('WorkflowDraft', true, true, false),
    ('WorkflowPublished', true, false, false), ('WorkflowExecution', true, true, false),
    ('ManualExecutionReceipt', true, false, false), ('HttpQuotaPolicy', false, false, false),
    ('HttpAdmission', true, false, false), ('Credential', true, false, true)
  ) AS expected(name, can_insert, can_update, can_delete)
  WHERE NOT has_table_privilege(format('%I', name), 'SELECT')
    OR has_table_privilege(format('%I', name), 'INSERT') <> can_insert
    OR has_table_privilege(format('%I', name), 'UPDATE') <> can_update
    OR has_table_privilege(format('%I', name), 'DELETE') <> can_delete
    OR has_table_privilege(format('%I', name), 'TRUNCATE, REFERENCES, TRIGGER');`,
  { role: "rehearsal_runtime" }), "0");
  // Credential rows: rotation/rewrap columns only; tenant, id, type and header are immutable.
  assert.equal(db(`SELECT has_column_privilege('"Credential"', 'ciphertext', 'UPDATE'),
    has_column_privilege('"Credential"', 'wrappedKey', 'UPDATE'),
    has_column_privilege('"Credential"', 'keyVersion', 'UPDATE'),
    has_column_privilege('"Credential"', 'organizationId', 'UPDATE'),
    has_column_privilege('"Credential"', 'id', 'UPDATE'),
    has_column_privilege('"Credential"', 'type', 'UPDATE'),
    has_column_privilege('"Credential"', 'headerName', 'UPDATE');`,
  { role: "rehearsal_runtime" }), "t|t|t|f|f|f|f");
  assert.equal(db(`SELECT has_schema_privilege('public', 'CREATE'),
    has_database_privilege(current_database(), 'CREATE, TEMPORARY'),
    has_database_privilege('postgres', 'CONNECT, TEMPORARY'),
    has_database_privilege('template1', 'CONNECT, TEMPORARY');`,
  { role: "rehearsal_runtime" }), "f|f|f|f");
  db('BEGIN; SELECT id FROM "User" FOR SHARE; SELECT id FROM "OrganizationMember" FOR SHARE; ROLLBACK;', { role: "rehearsal_runtime" });
  console.log(env.REHEARSAL_DB_NAME + ": " + expected.length + " migrations, checksums, indexes and runtime grants verified");
}

function clockEvidence(service) {
  const before = Date.now();
  const millis = Number(compose("exec", "-T", service, "node", "-p", "Date.now()"));
  const after = Date.now();
  const skew = Math.max(Math.abs(before - millis), Math.abs(after - millis));
  assert(skew < 5000, service + " clock exceeds rehearsal threshold");
  console.log(service + " measured host clock skew bound: " + skew + " ms");
}

async function configure() {
  gate(false);
  compose("up", "-d", "--wait", "db", "redis", "ingress");
  const backend = project + "_backend";
  const ingress = compose("ps", "-q", "ingress");
  const details = JSON.parse(docker([...options, "inspect", ingress]))[0];
  env.REHEARSAL_INGRESS_IP = details.NetworkSettings.Networks[backend].IPAddress;
  assert.match(env.REHEARSAL_INGRESS_IP, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(docker([...options, "network", "inspect", backend, "--format", "{{.Internal}}"]), "true");

  docker([...composeOptions, "exec", "-T", "-e", "REHEARSAL_OWNER_PASSWORD", "-e",
    "REHEARSAL_RUNTIME_PASSWORD", "db", "psql", "-Xq", "-U", "rehearsal_admin", "-d", "postgres"],
  { input: readFileSync(join(env.REHEARSAL_CONFIG, "roles.sql"), "utf8") });
  compose("run", "--rm", "--no-deps", "migrate");
  console.log("Production container ran prisma migrate deploy as rehearsal_owner");
  db(readFileSync(join(env.REHEARSAL_CONFIG, "grants.sql"), "utf8"));
  verifyDatabase();

  compose("up", "-d", "--no-deps", "web");
  await webReady();
  clockEvidence("web");
  const before = Date.now();
  const dbTime = Number(db("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000);"));
  const after = Date.now();
  const skew = Math.max(Math.abs(before - dbTime), Math.abs(after - dbTime));
  assert(skew < 5000, "database clock exceeds rehearsal threshold");
  console.log("database measured host clock skew bound: " + skew + " ms");

  const direct = compose("exec", "-T", "web", "node", "-e",
    'fetch("http://127.0.0.1:3000/api/auth/csrf",{headers:{"x-flowforge-client-ip":"127.0.0.1"}}).then(r=>console.log(r.status))');
  assert.equal(direct, "400", "Untrusted direct peer was not denied");
}

function uuid(value) {
  assert.match(value, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  return value;
}

async function expectStatus(response, status, label) {
  assert.equal(response.status(), status, label);
  return response;
}

async function account(browser, label) {
  const context = await browser.newContext({ baseURL: origin.origin, serviceWorkers: "block" });
  // Browser page traffic is confined to the loopback ingress.
  await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
    ? route.continue() : route.abort());
  await context.routeWebSocket("**/*", socket => socket.close());
  const api = context.request;
  const email = label + "-" + randomUUID() + "@example.test";
  const password = "LocalBeta!" + randomUUID();
  const registered = await expectStatus(await api.post("/api/auth/register", { data: { email, password, name: label } }), 201, "fixture registration");
  const { user } = await registered.json();
  const { csrfToken } = await (await expectStatus(await api.get("/api/auth/csrf"), 200, "CSRF token")).json();
  await expectStatus(await api.post("/api/auth/callback/credentials", {
    form: { csrfToken, email, password }, maxRedirects: 0,
  }), 302, "credentials login");
  const session = await (await api.get("/api/auth/session")).json();
  assert.equal(session.user.id, user.id);
  return { context, api, actor: uuid(user.id), workspace: uuid(user.organizationId) };
}

async function verifyBrowserControlIsolation(browser) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    let intercepted = false;
    await context.routeWebSocket("**/*", socket => {
      intercepted = true;
      return socket.close();
    });
    const page = await context.newPage();
    assert.equal((await page.goto(origin.origin + "/api/auth/csrf", { timeout: 5000 })).status(), 200);
    const result = await page.evaluate(() => new Promise(resolve => {
      const socket = new WebSocket("ws://127.0.0.1:3700/flowforge");
      const timeout = setTimeout(() => resolve("timeout"), 3000);
      const finish = value => { clearTimeout(timeout); resolve(value); };
      socket.onopen = () => { socket.close(); finish("open"); };
      socket.onclose = () => finish("closed");
    }));
    assert.equal(result, "closed");
    assert(intercepted, "Browser control probe bypassed the WebSocket route");
    console.log("Container browser reached ingress and its page WebSocket could not reach Playwright control");
  } finally {
    await context.close();
  }
}

function grantMembership(user, workspace, role) {
  assert(["ADMIN", "MEMBER"].includes(role));
  db(`INSERT INTO "OrganizationMember" ("id","userId","organizationId","role","updatedAt")
    VALUES ('${randomUUID()}','${uuid(user.actor)}','${uuid(workspace)}','${role}',now());`);
}

async function switchWorkspace(user, workspace) {
  await expectStatus(await user.api.post("/api/workspaces/switch", { data: { organizationId: workspace } }), 200, "workspace switch");
}

async function publish(user, name, config) {
  const create = await expectStatus(await user.api.post("/api/workflows", { data: { name } }), 201, "create workflow");
  const { workflow } = await create.json();
  const id = uuid(workflow.id);
  const nodes = [{ kind: "manualTrigger", label: "Trigger", description: "" }, ...(config ? [config] : [])]
    .map((node, index) => ({
      id: "step-" + index, type: node.kind, position: { x: index * 160, y: 0 },
      data: { kind: node.kind, label: node.kind, description: "", config: node },
    }));
  await expectStatus(await user.api.patch("/api/workflows/" + id, {
    data: { revision: 1, draft: { schemaVersion: 1, nodes,
      edges: config ? [{ id: "edge", source: "step-0", target: "step-1" }] : [] } },
  }), 200, "save draft");
  const receipt = await expectStatus(await user.api.post("/api/workflows/" + id + "/publish", { data: { revision: 1 } }), 201, "publish");
  return { id, name, version: uuid((await receipt.json()).publishedVersionId) };
}

function intent(user, workflow, workspace = user.workspace) {
  return {
    path: "/api/workflows/" + workflow.id + "/executions",
    data: JSON.stringify({ expectedActorId: user.actor, expectedWorkspaceId: workspace, publishedVersionId: workflow.version }),
    headers: { origin: origin.origin, "content-type": "application/json", "idempotency-key": randomUUID(),
      "execution-retry-until": String(Date.now() + 3_600_000) },
  };
}

async function admit(api, request, status, label) {
  return expectStatus(await api.post(request.path, { data: request.data, headers: request.headers }), status, label);
}

function executionRow(executionId, database = env.REHEARSAL_DB_NAME) {
  const id = uuid(executionId);
  return db(`SELECT status,"checkpointRevision" FROM "WorkflowExecution" WHERE id = '${id}';`, { database });
}

function receiptCount(workflowId) {
  const id = uuid(workflowId);
  const receipts = db(`SELECT count(*) FROM "ManualExecutionReceipt" WHERE "workflowId" = '${id}';`);
  assert.equal(db(`SELECT count(*) FROM "WorkflowExecution" WHERE "workflowId" = '${id}';`), receipts);
  return receipts;
}

async function runInBrowser(user, workflow) {
  const page = await user.context.newPage();
  await page.goto("/workflows/" + workflow.id + "/edit");
  const trigger = page.getByRole("button", { name: "Run workflow", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Run workflow" });
  await dialog.getByText(/will queue this published version/).waitFor();
  const path = "/api/workflows/" + workflow.id + "/executions";
  const [sent, received] = await Promise.all([
    page.waitForRequest(request => new URL(request.url()).pathname === path),
    page.waitForResponse(response => new URL(response.url()).pathname === path),
    dialog.getByRole("button", { name: "Run workflow", exact: true }).click(),
  ]);
  assert.equal(received.status(), 202);
  await dialog.getByText("Workflow queued.").waitFor();
  const executionId = uuid((await received.json()).executionId);
  const receivedHeaders = sent.headers();
  const headers = { origin: origin.origin };
  for (const name of ["idempotency-key", "execution-retry-until", "content-type"]) headers[name] = receivedHeaders[name];
  assert.match(headers["idempotency-key"], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert(headers["execution-retry-until"]);
  const data = sent.postData();
  assert.deepEqual(JSON.parse(data), { expectedActorId: user.actor, expectedWorkspaceId: user.workspace, publishedVersionId: workflow.version });
  await dialog.getByRole("link", { name: "View execution history" }).click();
  await page.waitForURL("**/executions");
  const record = JSON.parse(db(`SELECT json_build_object('createdAt', to_char(e."createdAt",
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', p.version)
    FROM "WorkflowExecution" e JOIN "WorkflowPublished" p ON p.id = e."publishedVersionId"
    WHERE e.id = '${executionId}' AND e."workflowId" = '${workflow.id}'
      AND p.id = '${workflow.version}';`));
  const row = page.getByRole("region", { name: "Execution history table", exact: true })
    .getByRole("row").filter({ has: page.locator(`time[datetime="${record.createdAt}"]`) });
  await row.getByText(workflow.name, { exact: true }).waitFor();
  await row.getByText("Version " + record.version, { exact: true }).waitFor();
  await page.close();
  return { executionId, request: { path, headers, data } };
}

async function restartWeb(disabled) {
  gate(false);
  env.REHEARSAL_ADMISSION_DISABLED = String(disabled);
  compose("up", "-d", "--no-deps", "--force-recreate", "web");
  await webReady();
}

async function startWorker() {
  compose("up", "-d", "--no-deps", "worker");
  let ttl;
  await until("BullMQ worker/reconciler heartbeat", () => {
    ttl = Number(compose("exec", "-T", "redis", "redis-cli", "PTTL", "flowforge:worker:health"));
    return ttl > 0 && ttl <= 90_000;
  });
  const health = JSON.parse(compose("exec", "-T", "redis", "redis-cli", "GET", "flowforge:worker:health"));
  assert(health.workerId);
  console.log("Worker heartbeat TTL: " + ttl + " ms");
  return health.workerId;
}

function stopWorker() {
  compose("stop", "worker");
  const id = compose("ps", "-a", "-q", "worker");
  assert.equal(docker([...options, "inspect", id, "--format", "{{.State.ExitCode}}"]), "0");
  assert.match(compose("logs", "--tail", "60", "worker"), /worker closed \(in-flight jobs drained\)/);
  assert.equal(compose("exec", "-T", "redis", "redis-cli", "EXISTS", "flowforge:worker:health"), "0");
  console.log("Worker and reconciler drained on SIGTERM, exit 0 and heartbeat removed");
}

function queueAgeEvidence(id) {
  const age = Number(db(`SELECT GREATEST(0, floor(extract(epoch FROM (clock_timestamp() - "createdAt")) * 1000))
    FROM "WorkflowExecution" WHERE id = '${uuid(id)}' AND status = 'QUEUED';`));
  assert(Number.isFinite(age) && age >= 0);
  assert.match(executionRow(id), /^QUEUED\|/);
  console.log("Observed queued execution age: " + age + " ms");
}

async function verifyBoundaryAndRun(browser) {
  const admin = await account(browser, "beta-admin");
  const second = await account(browser, "beta-peer");
  const member = await account(browser, "beta-member");
  grantMembership(second, admin.workspace, "ADMIN");
  grantMembership(admin, second.workspace, "ADMIN");
  grantMembership(member, admin.workspace, "MEMBER");

  const workflow = await publish(admin, "Rehearsal manual workflow");
  const attempt = intent(admin, workflow);
  await verifyClosedGates(admin, attempt, "Before cutover");
  await restartWeb(false);
  await admit(admin.api, attempt, 503, "cutover stays gated while web is replaced");
  gate(true);

  const anonymous = await browser.newContext({ baseURL: origin.origin });
  await admit(anonymous.request, attempt, 401, "anonymous admission denied");
  await anonymous.close();
  await switchWorkspace(member, admin.workspace);
  await admit(member.api, intent(member, workflow, admin.workspace), 403, "member admission denied");
  await admit(second.api, intent(second, workflow), 404, "foreign workflow denied");
  await admit(admin.api, { ...attempt, headers: { ...attempt.headers, origin: "https://foreign.invalid" } }, 403, "foreign Origin denied");
  await admit(admin.api, { ...attempt, data: JSON.stringify({ publishedVersionId: workflow.version }) }, 400, "missing identity preconditions denied");
  const expiredAt = db("SELECT (floor(extract(epoch FROM clock_timestamp()) * 1000) - 10000)::bigint;");
  const expired = await admit(admin.api, { ...attempt,
    headers: { ...attempt.headers, "execution-retry-until": expiredAt },
  }, 409, "expired intent denied");
  assert.equal((await expired.json()).code, "EXECUTION_RETRY_EXPIRED");
  assert.equal(receiptCount(workflow.id), "0");

  const initialWorker = await startWorker();
  const accepted = await runInBrowser(admin, workflow);
  const replay = await admit(admin.api, accepted.request, 202, "same-key browser intent replay");
  assert.equal((await replay.json()).executionId, accepted.executionId);
  await until("browser execution completion", () => executionRow(accepted.executionId) === "COMPLETED|0");
  assert.equal(receiptCount(workflow.id), "1");

  await switchWorkspace(second, admin.workspace);
  const wrongActor = await admit(second.api, accepted.request, 409, "same-workspace account switch");
  assert.equal((await wrongActor.json()).code, "EXECUTION_CONTEXT_CHANGED");
  await switchWorkspace(admin, second.workspace);
  const wrongWorkspace = await admit(admin.api, accepted.request, 409, "same-account workspace switch");
  assert.equal((await wrongWorkspace.json()).code, "EXECUTION_CONTEXT_CHANGED");
  assert(!(await historyFor(admin)).includes(workflow.name), "Foreign execution leaked into history");
  await switchWorkspace(admin, admin.workspace);
  assert((await historyFor(admin)).includes(workflow.name));
  assert.equal(receiptCount(workflow.id), "1");

  const outbound = await publish(admin, "Rehearsal denied HTTP", {
    kind: "httpRequest", method: "GET", url: "https://blocked.invalid", headers: [], body: "",
  });
  await admit(admin.api, intent(admin, outbound), 422, "published HTTP graph denied");
  assert.equal(receiptCount(outbound.id), "0");
  assert.equal(db('SELECT count(*) FROM "HttpAdmission";'), "0");
  console.log("Browser create/publish/confirm/history, HTTP gate, identity, Origin and replay checks passed");
  return { admin, second, member, workflow, initialWorker };
}

async function recoverWorkerAndRedis({ admin, workflow, initialWorker }) {
  const delayed = await publish(admin, "Rehearsal durable delay", { kind: "delay", amount: 45, unit: "seconds" });
  const delayedIntent = intent(admin, delayed);
  const delayedId = uuid((await (await admit(admin.api, delayedIntent, 202, "delay admission")).json()).executionId);
  await until("persisted delay checkpoint and Redis scheduling hint", () => {
    if (executionRow(delayedId) !== "QUEUED|1") return false;
    return !!compose("exec", "-T", "redis", "redis-cli", "--scan", "--pattern",
      "bull:flowforge-jobs:workflow-execution-" + delayedId + "-checkpoint-1-*");
  });
  stopWorker();
  compose("stop", "redis");
  const duringOutage = intent(admin, workflow);
  const outageId = uuid((await (await admit(admin.api, duringOutage, 202, "admission while Redis is stopped")).json()).executionId);
  queueAgeEvidence(outageId);
  compose("up", "-d", "--wait", "redis");
  assert.equal(compose("exec", "-T", "redis", "redis-cli", "DBSIZE"), "0", "Redis outage did not discard queue hints");
  assert.notEqual(await startWorker(), initialWorker);
  await until("delay and outbox recovery", () =>
    executionRow(outageId) === "COMPLETED|0" && executionRow(delayedId) === "COMPLETED|1");
  assert.equal((await (await admit(admin.api, duringOutage, 202, "outage intent replay")).json()).executionId, outageId);
  assert.equal((await (await admit(admin.api, delayedIntent, 202, "delayed intent replay")).json()).executionId, delayedId);
  assert.equal(receiptCount(delayed.id), "1");
  assert.equal(receiptCount(workflow.id), "2");
  console.log("Redis interruption and worker replacement recovered both PostgreSQL-backed runs");
}

function dumpBackup() {
  const dump = join(env.REHEARSAL_SCRATCH, "rehearsal.dump");
  const dumpFd = openSync(dump, "wx", 0o600);
  try {
    docker([...composeOptions, "exec", "-T", "db", "pg_dump", "-U", "rehearsal_owner", "-Fc", "rehearsal"],
      { stdio: ["ignore", dumpFd, "pipe"] });
  } finally {
    closeSync(dumpFd);
  }
}

function restoreBackup() {
  const dumpFd = openSync(join(env.REHEARSAL_SCRATCH, "rehearsal.dump"), "r");
  try {
    docker([...composeOptions, "exec", "-T", "db", "pg_restore", "--exit-on-error", "--single-transaction",
      "-U", "rehearsal_owner", "-d", "rehearsal_restore"], { stdio: [dumpFd, "pipe", "pipe"] });
  } finally {
    closeSync(dumpFd);
  }
}

function receiptSnapshot() {
  return db(`SELECT coalesce(json_agg(r ORDER BY r."executionId")::text, '[]')
    FROM "ManualExecutionReceipt" r;`);
}

async function historyFor(account) {
  const response = await expectStatus(await account.api.get("/executions", { maxRedirects: 0 }), 200, "authenticated history");
  const html = await response.text();
  assert.match(html, />Run history</, "history query succeeded");
  return html;
}

async function verifyClosedGates(admin, pending, phase) {
  const ingress = await admit(admin.api, pending, 503, phase + " ingress remains gated");
  assert.match((await ingress.json()).error, /ingress gate closed/);
  assert.equal(compose("exec", "-T", "web", "printenv", "MANUAL_EXECUTION_ADMISSION_DISABLED"), "true");
  const session = await expectStatus(await admin.api.get("/api/auth/session"), 200, phase + " session");
  assert.equal((await session.json()).user?.id, admin.actor);
  await historyFor(admin);

  // Use the trusted proxy peer on the internal network while the public gate stays closed.
  const cookies = await admin.context.cookies(origin.origin);
  assert(cookies.length > 0);
  const response = docker([...composeOptions, "exec", "-T", "ingress", "node", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    const { path, data, headers } = JSON.parse(readFileSync(0, "utf8"));
    const result = await fetch("http://web:3000" + path, {
      method: "POST", headers, body: data, redirect: "manual", signal: AbortSignal.timeout(5000),
    });
    console.log(JSON.stringify({ status: result.status, body: await result.json() }));
  `], { input: JSON.stringify({
    ...pending,
    headers: { ...pending.headers, host: origin.host, "x-flowforge-client-ip": "127.0.0.1",
      cookie: cookies.map(({ name, value }) => name + "=" + value).join("; ") },
  }) });
  assert.deepEqual(JSON.parse(response), {
    status: 503, body: { error: "Execution admission is temporarily unavailable." },
  });
  console.log(phase + ": ingress and application gates independently denied the authenticated probe");
}

async function rollbackAndRestore({ admin, workflow }) {
  stopWorker();
  const pending = intent(admin, workflow);
  const id = uuid((await (await admit(admin.api, pending, 202, "rollback fixture")).json()).executionId);
  queueAgeEvidence(id);
  const receipts = receiptSnapshot();
  await restartWeb(true);
  await verifyClosedGates(admin, pending, "Rollback");
  assert.equal(executionRow(id), "QUEUED|0");
  assert.equal(receiptSnapshot(), receipts);
  dumpBackup();

  await startWorker();
  await until("gated rollback drain", () => executionRow(id) === "COMPLETED|0");
  assert.equal(receiptSnapshot(), receipts);
  stopWorker();
  compose("stop", "redis");
  compose("up", "-d", "--wait", "redis");
  assert.equal(compose("exec", "-T", "redis", "redis-cli", "DBSIZE"), "0");
  restoreBackup();

  env.REHEARSAL_DB_NAME = "rehearsal_restore";
  verifyDatabase();
  assert.equal(receiptSnapshot(), receipts);
  assert.equal(executionRow(id), "QUEUED|0");
  assert.equal(executionRow(id, "rehearsal"), "COMPLETED|0");
  await startWorker();
  await until("restored database outbox recovery", () => executionRow(id) === "COMPLETED|0");
  await restartWeb(false);
  gate(true);
  assert.equal((await (await admit(admin.api, pending, 202, "restored idempotency replay")).json()).executionId, id);
  assert.equal(receiptSnapshot(), receipts);
  assert.equal(receiptCount(workflow.id), "3");

  console.log("Gated rollback, logical backup/restore and replay passed");
}

async function verifyQuotas(browser, { admin, second, member, workflow }) {
  const workspacePeers = [member, await account(browser, "workspace-peer-a"), await account(browser, "workspace-peer-b")];
  const activePeers = [await account(browser, "active-peer-a"), await account(browser, "active-peer-b")];
  for (const peer of workspacePeers) {
    grantMembership(peer, second.workspace, "ADMIN");
    await switchWorkspace(peer, second.workspace);
  }
  for (const peer of activePeers) {
    grantMembership(peer, admin.workspace, "ADMIN");
    await switchWorkspace(peer, admin.workspace);
  }
  await switchWorkspace(second, second.workspace);
  const quota = await publish(second, "Rehearsal workspace quota");

  async function accept(user, graph, workspace) {
    return uuid((await (await admit(user.api, intent(user, graph, workspace), 202, "quota fixture admission")).json()).executionId);
  }
  async function limited(user, graph, workspace, label) {
    const response = await admit(user.api, intent(user, graph, workspace), 429, label);
    assert(Number(response.headers()["retry-after"]) > 0);
  }

  const first = [];
  for (let i = 0; i < 5; i++) first.push(await accept(second, quota, second.workspace));
  await limited(second, quota, second.workspace, "actor quota within one workspace");
  await switchWorkspace(second, admin.workspace);
  await limited(second, workflow, admin.workspace, "actor quota across workspaces");
  assert.equal(receiptCount(workflow.id), "3");
  await until("first quota batch drains", () => first.every(id => executionRow(id) === "COMPLETED|0"));

  for (const peer of workspacePeers) {
    const batch = [];
    for (let i = 0; i < 5; i++) batch.push(await accept(peer, quota, second.workspace));
    await until("workspace quota batch drains", () => batch.every(id => executionRow(id) === "COMPLETED|0"));
  }
  await switchWorkspace(admin, second.workspace);
  await limited(admin, quota, second.workspace, "workspace rate quota with no active runs");
  assert.equal(receiptCount(quota.id), "20");
  await switchWorkspace(admin, admin.workspace);

  stopWorker();
  const active = await publish(admin, "Rehearsal active execution quota");
  const pending = [];
  for (const peer of activePeers) {
    for (let i = 0; i < 5; i++) pending.push(await accept(peer, active, admin.workspace));
  }
  assert(pending.every(id => executionRow(id) === "QUEUED|0"));
  await limited(admin, active, admin.workspace, "active execution quota below workspace rate limit");
  assert.equal(receiptCount(active.id), "10");
  await startWorker();
  await until("active quota batch drains", () => pending.every(id => executionRow(id) === "COMPLETED|0"));
  console.log("Actor, cross-workspace actor, workspace rate and active execution quotas passed");
  // Four registrations used the restored Redis bucket. The first invalid probe uses
  // its final slot, and forged addresses must not create a fresh bucket.
  const anonymous = await browser.newContext({ baseURL: origin.origin, serviceWorkers: "block" });
  try {
    for (let i = 1; i <= 6; i++) {
      const forged = "198.51.100." + i;
      const result = await anonymous.request.post("/api/auth/register", {
        timeout: 5000,
        headers: { "content-type": "application/json", "x-forwarded-for": forged, "x-flowforge-client-ip": forged },
        data: { email: "invalid" },
      });
      assert.equal(result.status(), i === 1 ? 400 : 429);
      await result.dispose();
    }
  } finally {
    await anonymous.close();
  }
  console.log("Ingress rate limiting ignored forged client-IP headers");
  gate(false);
  stopWorker();
}

await configure();
startBrowserContainer();
const { chromium } = await import(pathToFileURL(env.REHEARSAL_BROWSER_MODULE).href);
const tunnel = await openBrowserTunnel(() => spawn("docker",
  [...composeOptions, "exec", "-T", "browser", "node", "/runner/browser-runner.mjs", "relay"],
  { stdio: ["pipe", "pipe", "inherit"] }));
let browser;
try {
  // Never send the local relay's credential through an inherited proxy.
  env.no_proxy = env.NO_PROXY = env.npm_config_no_proxy = "127.0.0.1";
  browser = await chromium.connect(tunnel.url, { headers: tunnel.headers, timeout: 15_000 });
  assert.equal(browser.version(), "145.0.7632.0");
  console.log("Connected to isolated browser " + browser.version());
  await verifyBrowserControlIsolation(browser);
  const scenario = await verifyBoundaryAndRun(browser);
  await recoverWorkerAndRedis(scenario);
  await rollbackAndRestore(scenario);
  await verifyQuotas(browser, scenario);
} finally {
  try {
    gate(false);
    if (browser) await closeBrowser(browser);
  } finally {
    tunnel.close();
  }
}
