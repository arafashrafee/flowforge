import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export async function closeBrowser(browser, timeout = 3000) {
  const timer = new AbortController();
  try {
    await Promise.race([
      browser.close(),
      sleep(timeout, null, { signal: timer.signal }).then(() => {
        throw new Error("Browser close exceeded its deadline");
      }),
    ]);
  } finally {
    timer.abort();
  }
}

function inspectionTimeout(deadline) {
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw new Error("Rehearsal process inspection exceeded its deadline");
  return Math.min(remaining, 3000);
}

function liveProcesses(deadline = performance.now() + 3000) {
  const output = execFileSync("ps", ["-ww", "-axo", "pid=,pgid=,stat=,lstart=,command="], {
    encoding: "utf8", timeout: inspectionTimeout(deadline), killSignal: "SIGKILL", detached: true, env: { ...process.env, LC_ALL: "C" },
  });
  return output.split("\n").flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/.exec(line);
    if (!match || match[3].startsWith("Z")) return [];
    return [{ pid: Number(match[1]), group: Number(match[2]), start: match[4], command: match[5] }];
  });
}

function signalProcess(target, signal) {
  try {
    process.kill(target, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function isCrashpadExecutable(pid, deadline) {
  const mac = process.platform === "darwin";
  const fields = mac ? ["-o", "ucomm=", "-o", "comm="] : ["-o", "exe="];
  try {
    const result = execFileSync("ps", ["-ww", "-p", String(pid), ...fields], {
      encoding: "utf8", timeout: inspectionTimeout(deadline), killSignal: "SIGKILL",
    }).trim();
    if (!mac) return basename(result) === "chrome_crashpad_handler";
    // Darwin comm is argv[0]. Also require the kernel name, which can be truncated.
    const match = /^(chrome_crashpad(?:_|_handler)?)\s+(.+)$/.exec(result);
    return match !== null && basename(match[2]) === "chrome_crashpad_handler";
  } catch (error) {
    if (error.status === 1 && !error.stdout?.trim() && !error.stderr?.trim()) return false;
    throw error;
  }
}

function browserTargets(env, deadline = performance.now() + 5000) {
  const groups = new Set(readFileSync(env.REHEARSAL_BROWSER_PIDS, "utf8").trim().split("\n").filter(Boolean).map(Number));
  if ([...groups].some(group => !Number.isSafeInteger(group) || group <= 1 || group === process.pid)) {
    throw new Error("Invalid rehearsal browser group");
  }
  const snapshotFile = env.REHEARSAL_BROWSER_PIDS + ".members";
  const prior = new Set(readFileSync(snapshotFile, "utf8").trim().split("\n").filter(Boolean));
  const identity = ({ pid, group, start }) => JSON.stringify([pid, group, start]);
  const processes = liveProcesses(deadline);
  const profile = "--user-data-dir=" + env.REHEARSAL_BROWSER_TMP + "/";
  const database = "--database=" + join(env.REHEARSAL_BROWSER_TMP, "crashpad");
  const targets = new Map();
  const unknown = [];
  const errors = [];
  for (const group of groups) {
    const members = processes.filter(member => member.group === group);
    if (!members.length) continue;
    if (!members.some(member => member.command.includes(profile) || prior.has(identity(member)))) {
      unknown.push(group);
      continue;
    }
    const newIdentities = members.map(identity).filter(id => !prior.has(id));
    if (newIdentities.length) {
      try {
        appendFileSync(snapshotFile, newIdentities.join("\n") + "\n");
      } catch (error) {
        errors.push("Could not record browser ownership: " + error.message);
      }
    }
    for (const member of members) targets.set(member.pid, member);
  }
  // Crashpad can have a separate process group. Recognize only a handler
  // whose exact database option refers to this run's private random path.
  for (const member of processes) {
    if (member.pid > 1 && (member.command.endsWith(" " + database) ||
        member.command.includes(" " + database + " ")) && !targets.has(member.pid) &&
        isCrashpadExecutable(member.pid, deadline)) {
      targets.set(member.pid, member);
    }
  }
  return { targets, unknown, errors };
}

function unknownGroupsError(groups) {
  return "Could not verify rehearsal ownership of browser group(s): " + groups.join(", ");
}

export function rememberBrowsers(env) {
  const { unknown, errors } = browserTargets(env);
  if (unknown.length) errors.push(unknownGroupsError(unknown));
  if (errors.length) throw new Error(errors.join("\n"));
}

function signalBrowsers(targets, signal, deadline) {
  if (!targets.size) return;
  // Refresh identities just before signaling. Use individual PIDs so a stale
  // group number cannot authorize a signal to every member of another group.
  for (const current of liveProcesses(deadline)) {
    const expected = targets.get(current.pid);
    if (expected && current.group === expected.group && current.start === expected.start &&
        current.command === expected.command) signalProcess(current.pid, signal);
  }
}

async function cleanBrowsers(env) {
  const cleanupDeadline = performance.now() + 10000;
  const inspectionErrors = new Set();
  function inspect() {
    const state = browserTargets(env, cleanupDeadline);
    for (const error of state.errors) inspectionErrors.add(error);
    return state;
  }
  const pending = state => state.targets.size > 0 || state.unknown.length > 0;
  async function settle(milliseconds) {
    const deadline = performance.now() + milliseconds;
    let remaining = inspect();
    while (pending(remaining) && performance.now() < deadline) {
      await sleep(50);
      remaining = inspect();
    }
    return remaining;
  }

  signalBrowsers(inspect().targets, "SIGTERM", cleanupDeadline);
  const afterTerm = await settle(1000);
  signalBrowsers(afterTerm.targets, "SIGKILL", cleanupDeadline);
  const remaining = await settle(1000);
  const problems = [...inspectionErrors];
  if (remaining.unknown.length) problems.push(unknownGroupsError(remaining.unknown));
  if (remaining.targets.size) problems.push("Rehearsal browser processes still running: " + [...remaining.targets.keys()].join(", "));
  if (problems.length) throw new Error(problems.join("\n"));
  console.log("Rehearsal browser and Crashpad processes stopped");
}

// Only this live group leader can signal its own group. The caller can request
// shutdown by private file or IPC, but never sends a signal to a saved PGID.
async function superviseCommand(stopFile, file, args) {
  const group = Number(execFileSync("ps", ["-p", String(process.pid), "-o", "pgid="], {
    encoding: "utf8", timeout: 3000, killSignal: "SIGKILL",
  }).trim());
  if (group !== process.pid) throw new Error("Command supervisor must lead its own process group");

  let stopping = false;
  let deadline;
  function stop() {
    if (stopping) return;
    stopping = true;
    deadline = performance.now() + (stopFile ? 4000 : 500);
    process.kill(0, "SIGTERM");
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.on("disconnect", stop);
  if ((stopFile && existsSync(stopFile)) || (!stopFile && !process.connected)) return 1;

  let status;
  let inspectionFailed = false;
  const command = spawn(file, args, { stdio: "inherit" });
  command.once("error", error => {
    console.error(error.message);
    status = 1;
  });
  command.once("exit", (code, signal) => {
    status = code ?? 128 + constants.signals[signal];
  });

  while (true) {
    if ((stopFile && existsSync(stopFile)) || (!stopFile && !process.connected)) stop();
    if (stopping && performance.now() >= deadline) process.kill(0, "SIGKILL");
    // Leave time to escalate without starting a ps command with only a few
    // milliseconds left. A TERM-resistant member is expected in this window.
    const canInspect = !stopping || deadline - performance.now() > 150;
    if (!inspectionFailed && canInspect && (status !== undefined || stopping)) {
      try {
        const members = liveProcesses(deadline).filter(member => member.group === group && member.pid !== process.pid);
        if (status !== undefined && members.length === 0) return status;
        if (status !== undefined && !stopping) {
          console.error("Rehearsal command exited with members still running");
          if (status === 0) status = 1;
          stop();
        }
      } catch (error) {
        // Remain the owner until escalation. A failed scan cannot retire us
        // and leave a TERM-resistant child in a group without its supervisor.
        inspectionFailed = true;
        const message = "Command group inspection failed: " + error.message;
        console.error(message);
        if (stopFile) {
          try { writeFileSync(stopFile + ".inspection-failed", message + "\n"); }
          catch (recordError) { console.error(recordError.message); }
        }
        stop();
      }
    }
    await sleep(50);
  }
}

function runDocker(context, args, deadline, capture = false) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error("Docker cleanup exceeded its deadline");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.argv[1], "command", "", "docker", "--context", context, ...args], {
      detached: true, stdio: ["ignore", capture ? "pipe" : "inherit", "inherit", "ipc"],
    });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { output += chunk; });
    const timer = setTimeout(() => {
      if (child.connected) child.disconnect();
      child.stdout?.destroy();
      child.unref();
      reject(new Error("Docker cleanup exceeded its deadline"));
    }, remaining);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(output.trim());
      else reject(new Error("Docker cleanup command failed: " + args.slice(0, 2).join(" ")));
    });
  });
}

async function cleanDocker(env) {
  const project = env.REHEARSAL_PROJECT;
  const image = project + ":verified";
  const config = env.REHEARSAL_CONFIG;
  if (!/^ff-rehearsal-[a-f0-9]{16}$/.test(project) || env.REHEARSAL_IMAGE !== image) {
    throw new Error("Refusing cleanup outside a generated rehearsal project");
  }
  const timeout = Number(env.REHEARSAL_DOCKER_CLEANUP_MS ?? 45000);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 45000) {
    throw new Error("REHEARSAL_DOCKER_CLEANUP_MS must be an integer from 100 through 45000");
  }
  const deadline = performance.now() + timeout;
  const docker = (args, capture) => runDocker(env.REHEARSAL_DOCKER_CONTEXT, args, deadline, capture);
  await docker(["compose", "--env-file", "/dev/null", "--project-name", project,
    "--project-directory", config, "--file", join(config, "compose.yaml"),
    "down", "--volumes", "--remove-orphans"]);
  for (const resource of ["container", "network", "volume"]) {
    const remaining = await docker([resource, "ls", resource === "container" ? "-aq" : "-q",
      "--filter", "label=com.docker.compose.project=" + project], true);
    if (remaining) throw new Error("Remaining " + resource + " IDs: " + remaining);
  }
  const imageList = ["image", "ls", "-q", "--filter", "reference=" + image];
  if (await docker(imageList, true)) await docker(["image", "rm", image]);
  if (await docker(imageList, true)) throw new Error("Remaining rehearsal image: " + image);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === "command") {
      try {
        process.exitCode = await superviseCommand(...process.argv.slice(3, 5), process.argv.slice(5));
      } finally {
        if (process.connected) process.disconnect();
      }
    } else if (process.argv[2] === "browser") await cleanBrowsers(process.env);
    else if (process.argv[2] === "browser-snapshot") rememberBrowsers(process.env);
    else if (process.argv[2] === "docker") await cleanDocker(process.env);
    else throw new Error("Unknown rehearsal cleanup operation");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
