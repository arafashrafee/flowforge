import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closeBrowser } from "./lifecycle.mjs";

const script = fileURLToPath(new URL("./rehearse.sh", import.meta.url));

async function executable(directory, name, source) {
  const path = join(directory, name);
  await writeFile(path, source);
  await chmod(path, 0o700);
  return path;
}

async function fixture(t, scenario, override = {}) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "ff-lifecycle-test-"));
  t.after(async () => {
    const owners = await Promise.all(["smoke-pid"].map(name =>
      readFile(join(directory, name), "utf8").then(Number, () => 0)));
    if (owners.some(pid => pid > 1)) {
      const processes = execFileSync("ps", ["-ww", "-axo", "pid=,command="], { encoding: "utf8" });
      for (const line of processes.split("\n")) {
        const match = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (match && owners.includes(Number(match[1])) && match[2].includes(directory + "/")) {
          try { process.kill(Number(match[1]), "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
        }
      }
    }
    await rm(directory, { recursive: true, force: true });
  });
  await executable(directory, "docker", `#!/bin/bash
printf '%s\\n' "$*" >> "$FIXTURE/docker.log"
if [[ "$1" == context ]]; then
  if [[ "$2" == show ]]; then echo fixture; else echo unix:///fixture; fi
  exit
fi
shift 2
case "$1/$2" in
  version/--format) echo 29.9.3 ;;
  image/inspect) echo 'app_image=fixture arch=fixture' ;;
  compose/--env-file)
    if [[ "$SCENARIO" == browser-log-timeout && " $* " == *" logs "* ]]; then exec sleep 60; fi
    if [[ " $* " == *" down "* ]]; then
      [[ ! -e "$REHEARSAL_CONTROL/active" && ! -e "$REHEARSAL_SCRATCH/rehearsal.dump" ]] || exit 3
      touch "$FIXTURE/down"
      if [[ "$SCENARIO" == "docker-failure" ]]; then exit 9; fi
      if [[ "$SCENARIO" == docker-timeout ]]; then exec sleep 60; fi
    fi ;;
  network/ls)
    if [[ "$SCENARIO" == status-timeout && -e "$FIXTURE/down" ]]; then exec sleep 60; fi ;;
  image/ls)
    if [[ "$SCENARIO" == browser-image-retained && -e "$FIXTURE/down" && "$*" == *:browser ]]; then echo retained-fixture; fi ;;
  build/--file)
    if [[ "$3" == */Dockerfile.browser ]]; then
      "$FIXTURE_NODE" -e 'const mode=require("node:fs").statSync(process.argv[1]).mode; if ((mode & 0o044) !== 0o044) process.exit(71)' "$6/browser-runner.mjs"
    fi ;;
  image/rm|container/ls|volume/ls|compose/version) ;;
  *) exit 9 ;;
esac
`);
  await executable(directory, "ps", `#!/bin/bash
if [[ "$SCENARIO" == supervisor-inspection-failure && "$1" == "-axo" && -e "$FIXTURE/ready" ]]; then
  parent=$(/bin/ps -p "$PPID" -o command=)
  if [[ "$parent" == *"lifecycle.mjs command "*"/smoke.mjs"* ]]; then exit 9; fi
fi
exec /bin/ps "$@"
`);
  await executable(directory, "npm", `#!/bin/bash
mkdir "$FIXTURE/package"
touch "$FIXTURE/package/index.mjs"
tar -czf "$REHEARSAL_SCRATCH/playwright-core-1.58.2.tgz" -C "$FIXTURE" package
`);
  await executable(directory, "node", `#!/bin/bash
if [[ "$1" == -e && "$2" == *'createHash("sha512")'* ]]; then exit 0; fi
if [[ "$1" != */smoke.mjs ]]; then exec "$FIXTURE_NODE" "$@"; fi
exec "$FIXTURE_NODE" "$FIXTURE/smoke-fixture.mjs"
`);
  await writeFile(join(directory, "bash-env"), `kill() {
  printf '%s\\n' "$*" >> "$FIXTURE/shell-signals"
  builtin kill "$@"
}
if [[ "$SCENARIO" == exit-before-smoke ]]; then
  wait() {
    builtin wait "$@" || return
    unset -f wait
    exit 0
  }
fi
`);
  await writeFile(join(directory, "smoke-fixture.mjs"), `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const e = process.env;
writeFileSync(join(e.REHEARSAL_CONTROL, "active", "admission-open"), "");
writeFileSync(join(e.REHEARSAL_SCRATCH, "rehearsal.dump"), "fixture");
if (["normal", "docker-timeout", "status-timeout"].includes(e.SCENARIO)) {
  // Mirror the real smoke entrypoint's success output in the mock.
  const message = readFileSync(join(e.REHEARSAL_CONFIG, "smoke.mjs"), "utf8").match(/console\\.log\\("(REHEARSAL PASS)"\\);/);
  if (message) console.log(message[1]);
}
if (["interrupted", "interrupted-sigint", "supervisor-inspection-failure"].includes(e.SCENARIO)) {
  writeFileSync(join(e.FIXTURE, "smoke-pid"), String(process.pid));
  process.on("SIGTERM", () => {});
  writeFileSync(join(e.FIXTURE, "ready"), "");
  setInterval(() => {}, 1000);
} else if (["smoke-failure", "smoke-reports-browser-timeout", "smoke-reports-browser-exit"].includes(e.SCENARIO)) {
  process.exitCode = 42;
}
`);
  const env = { PATH: directory + ":" + process.env.PATH, FIXTURE_NODE: process.execPath,
    FIXTURE: directory, BASH_ENV: join(directory, "bash-env"), TMPDIR: directory, SCENARIO: scenario,
    REHEARSAL_DOCKER_CLEANUP_MS: ["docker-timeout", "status-timeout"].includes(scenario) ? "600" : "4000", ...override };
  const child = spawn("/bin/bash", [script], { env, stdio: ["ignore", "pipe", "pipe"] });
  const stopped = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });

  async function waitFor(name) {
    for (let attempt = 0; attempt < 240; attempt++) {
      const value = await readFile(join(directory, name), "utf8").catch(() => null);
      if (value !== null) return value;
      await sleep(25);
    }
    assert.fail("Fixture did not create " + name + "\n" + output);
  }
  async function finish() {
    const result = await stopped;
    const entries = await readdir(directory);
    const evidence = entries.find(name => name.startsWith("flowforge-rehearsal-evidence."));
    return { ...result, output, directory,
      summary: evidence ? await readFile(join(directory, evidence, "summary.log"), "utf8").catch(() => "") : "",
      cleanup: evidence ? await readFile(join(directory, evidence, "cleanup.log"), "utf8").catch(() => "") : "",
      scratch: entries.filter(name => name.startsWith("flowforge-rehearsal.")),
    };
  }
  return { child, finish, waitFor, directory };
}

for (const setting of ["SELENIUM_REMOTE_URL", "SELENIUM_REMOTE_CAPABILITIES", "SELENIUM_REMOTE_HEADERS"]) {
  test("inherited " + setting + " is rejected before Docker or browser launch", { timeout: 20000 }, async t => {
    const run = await fixture(t, "normal", { [setting]: "http://127.0.0.1:1" });
    const result = await run.finish();
    assert.equal(result.code, 1);
    assert.match(result.output, new RegExp(setting + ".*local browser", "i"));
    assert.deepEqual(await readdir(result.directory).then(entries => entries.filter(name => name.endsWith(".log"))), []);

    const smoke = fileURLToPath(new URL("./smoke.mjs", import.meta.url));
    const direct = spawn(process.execPath, [smoke], { env: { [setting]: "http://127.0.0.1:1" } });
    const errors = [];
    direct.stderr.on("data", data => errors.push(data));
    assert.equal(await new Promise(resolve => direct.once("close", resolve)), 1);
    assert.match(Buffer.concat(errors).toString(), new RegExp(setting + ".*local browser", "i"));
  });
}

for (const [scenario, expected] of [["normal", 0], ["browser-log-timeout", 0], ["smoke-failure", 42], ["smoke-reports-browser-timeout", 42], ["smoke-reports-browser-exit", 42]]) {
  test(scenario + " removes only rehearsal resources", { timeout: 20000 }, async t => {
    const run = await fixture(t, scenario);
    const result = await run.finish();
    assert.equal(result.code, expected, result.output + result.cleanup);
    assert.deepEqual(result.scratch, []);
    await run.waitFor("down");
    if (expected === 0) assert.match(result.summary, /^REHEARSAL PASS$/m);
    else assert.doesNotMatch(result.summary, /^REHEARSAL PASS$/m);
    if (scenario === "browser-log-timeout") assert.match(result.cleanup, /Browser log collection: Docker cleanup exceeded/);
    const commands = await run.waitFor("docker.log");
    const teardown = commands.split("\n").find(line => line.includes(" down "));
    assert.match(teardown, /--project-name ff-rehearsal-[a-f0-9]{16} .* down --volumes --remove-orphans$/);
    assert.doesNotMatch(commands, /\bprune\b|\bkill\b/);
  });
}

for (const scenario of ["docker-timeout", "status-timeout"]) {
  test(scenario + " returns nonzero and preserves scoped recovery details", { timeout: 20000 }, async t => {
    const { finish } = await fixture(t, scenario);
    const result = await finish();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Cleanup incomplete for ff-rehearsal-/);
    assert.match(result.cleanup, /Docker cleanup exceeded/);
    assert.equal(result.scratch.length, 1);
    assert.doesNotMatch(result.summary, /^REHEARSAL PASS$/m);
  });
}

for (const [scenario, diagnostic] of [["docker-failure", /Docker cleanup command failed/],
  ["browser-image-retained", /Remaining rehearsal image: .*:browser/]]) {
  test(scenario + " suppresses success and keeps evidence", { timeout: 20000 }, async t => {
    const run = await fixture(t, scenario);
    const result = await run.finish();
    assert.equal(result.code, 1, result.output + result.cleanup);
    assert.match(result.cleanup, diagnostic);
    assert.equal(result.scratch.length, 1);
    assert.doesNotMatch(result.summary, /^REHEARSAL PASS$/m);
  });
}

test("browser close has a deadline when the driver never settles", async () => {
  await assert.rejects(closeBrowser({ close: () => new Promise(() => {}) }, 25), /Browser close exceeded/);
});

test("browser cleanup leaves unrelated process groups running", { timeout: 20000 }, async t => {
  const unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], {
    detached: true, stdio: "ignore",
  });
  t.after(() => { unrelated.kill("SIGKILL"); });
  const run = await fixture(t, "smoke-reports-browser-timeout");
  const result = await run.finish();
  assert.equal(result.code, 42, result.output + result.cleanup);
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0));
});

for (const [scenario, signal, expected] of [["interrupted", "SIGTERM", 143], ["interrupted-sigint", "SIGINT", 130]]) {
  test(scenario + " bounds TERM-resistant process shutdown", { timeout: 20000 }, async t => {
    const run = await fixture(t, scenario);
    await run.waitFor("ready");
    assert(run.child.kill(signal));
    const result = await run.finish();
    assert.equal(result.code, expected, result.output + result.cleanup);
    assert.deepEqual(result.scratch, []);
    await run.waitFor("down");
  });
}


test("failed wait never signals the reaped command's process group", { timeout: 20000 }, async t => {
  const run = await fixture(t, "smoke-failure");
  const result = await run.finish();
  assert.equal(result.code, 42, result.output + result.cleanup);
  assert.deepEqual(result.scratch, []);
  await run.waitFor("down");
  const signals = await readFile(join(result.directory, "shell-signals"), "utf8").catch(error => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  assert.doesNotMatch(signals, /^-(TERM|KILL) -- -[0-9]+$/m);
});

test("a zero-status exit before smoke completion cannot report success", { timeout: 20000 }, async t => {
  const run = await fixture(t, "exit-before-smoke");
  const result = await run.finish();
  assert.equal(result.code, 1, result.output + result.cleanup);
  assert.doesNotMatch(result.summary, /^REHEARSAL PASS$/m);
  assert.match(result.summary, /^exit_code=1$/m);
  await run.waitFor("down");
});

test("command supervisor refuses to run inside an unrelated process group", async () => {
  const lifecycle = fileURLToPath(new URL("./lifecycle.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath,
    [lifecycle, "command", "/not-used", "/bin/echo", "unexpected-launch"], { encoding: "utf8", stdio: "pipe" }),
  error => error.status === 1 && error.stdout === "" && /must lead its own process group/.test(error.stderr));
});


test("owned command group still stops if shutdown inspection fails", { timeout: 20000 }, async t => {
  const run = await fixture(t, "supervisor-inspection-failure");
  await run.waitFor("ready");
  const pid = Number(await run.waitFor("smoke-pid"));
  assert(run.child.kill("SIGTERM"));
  const result = await run.finish();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(result.code, 1);
  assert.match(result.cleanup, /Command group inspection failed/);
  assert.doesNotMatch(result.summary, /^REHEARSAL PASS$/m);
  assert.equal(result.scratch.length, 1);
});
