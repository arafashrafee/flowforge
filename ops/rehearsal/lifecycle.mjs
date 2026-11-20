import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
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

function liveProcesses() {
  const output = execFileSync("ps", ["-ww", "-axo", "pid=,pgid=,stat=,lstart=,command="], {
    encoding: "utf8", timeout: 3000, killSignal: "SIGKILL", env: { ...process.env, LC_ALL: "C" },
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

function isCrashpadExecutable(pid) {
  const mac = process.platform === "darwin";
  const fields = mac ? ["-o", "ucomm=", "-o", "comm="] : ["-o", "exe="];
  try {
    const result = execFileSync("ps", ["-ww", "-p", String(pid), ...fields], {
      encoding: "utf8", timeout: 3000, killSignal: "SIGKILL",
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

function browserTargets(env) {
  const groups = new Set(readFileSync(env.REHEARSAL_BROWSER_PIDS, "utf8").trim().split("\n").filter(Boolean).map(Number));
  if ([...groups].some(group => !Number.isSafeInteger(group) || group <= 1 || group === process.pid)) {
    throw new Error("Invalid rehearsal browser group");
  }
  const snapshotFile = env.REHEARSAL_BROWSER_PIDS + ".members";
  const prior = new Set(readFileSync(snapshotFile, "utf8").trim().split("\n").filter(Boolean));
  const identity = ({ pid, group, start }) => JSON.stringify([pid, group, start]);
  const processes = liveProcesses();
  const profile = "--user-data-dir=" + env.REHEARSAL_BROWSER_TMP + "/";
  const database = "--database=" + join(env.REHEARSAL_BROWSER_TMP, "crashpad");
  const targets = [];
  for (const group of groups) {
    const members = processes.filter(member => member.group === group);
    if (!members.length) continue;
    if (!members.some(member => member.command.includes(profile) || prior.has(identity(member)))) {
      throw new Error("Could not verify rehearsal ownership of browser group " + group);
    }
    const newIdentities = members.map(identity).filter(id => !prior.has(id));
    if (newIdentities.length) appendFileSync(snapshotFile, newIdentities.join("\n") + "\n");
    targets.push(-group);
  }
  // Crashpad can have a separate process group. Recognize only a handler
  // whose exact database option refers to this run's private random path.
  for (const member of processes) {
    if (member.pid > 1 && (member.command.endsWith(" " + database) ||
        member.command.includes(" " + database + " ")) && !targets.includes(-member.group) &&
        isCrashpadExecutable(member.pid)) {
      targets.push(member.pid);
    }
  }
  return targets;
}

export function rememberBrowsers(env) {
  browserTargets(env);
}

async function cleanBrowsers(env) {
  for (const target of browserTargets(env)) signalProcess(target, "SIGTERM");
  const deadline = performance.now() + 1000;
  let remaining = browserTargets(env);
  while (remaining.length && performance.now() < deadline) {
    await sleep(50);
    remaining = browserTargets(env);
  }
  for (const target of remaining) signalProcess(target, "SIGKILL");
  const killDeadline = performance.now() + 1000;
  remaining = browserTargets(env);
  while (remaining.length && performance.now() < killDeadline) {
    await sleep(50);
    remaining = browserTargets(env);
  }
  if (remaining.length) throw new Error("Rehearsal browser processes still running: " + remaining.join(", "));
  console.log("Rehearsal browser and Crashpad processes stopped");
}

function runDocker(context, args, deadline, capture = false) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error("Docker cleanup exceeded its deadline");
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["--context", context, ...args], {
      detached: true, stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
    });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { output += chunk; });
    const timer = setTimeout(() => {
      if (child.pid) signalProcess(-child.pid, "SIGKILL");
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
    if (process.argv[2] === "browser") await cleanBrowsers(process.env);
    else if (process.argv[2] === "browser-snapshot") rememberBrowsers(process.env);
    else if (process.argv[2] === "docker") await cleanDocker(process.env);
    else throw new Error("Unknown rehearsal cleanup operation");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
