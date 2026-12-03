import assert from "node:assert/strict";
import childProcess, { type ExecFileOptions, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import installGuard from "../container/read-only.ts";
import { startWorker, UnclosedWorkerError } from "../src/worker.ts";

const socket = ["--host", "unix:///var/run/docker.sock", "--config", "/proc/self/fd"];
const containerId = "a0".repeat(32);
const apiKey = "mock-worker-key-not-real";
const model = "opencode-go/mimo-v2.6-flash";
const workspace = '/snapshots/demo, "exact"';
const readyNotice = { type: "extension_ui_request", method: "notify", message: "pi-telegram: read-only guard ready" };
const idle = { model: { provider: "opencode-go", id: "mimo-v2.6-flash" }, isStreaming: false, isCompacting: false };
const settled = { type: "agent_settled", aborted: false };
const started = { disposition: "started" };
type Request = { id: string; type: string; message?: string };

function mockDocker(t: TestContext) {
  const requests: Request[] = [];
  const createChild = () => Object.assign(new EventEmitter(), {
    stdin: new Writable({ write(chunk, _encoding, callback) {
      const line = chunk.toString();
      assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"));
      requests.push(JSON.parse(line));
      callback();
    } }),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: t.mock.fn((signal: string) => {
      assert.equal(signal, "SIGKILL");
      child.emit("close");
      return true;
    }),
  });
  let child: ReturnType<typeof createChild>;
  const spawn = t.mock.method(childProcess, "spawn", (_file: string, _args: string[], _options: SpawnOptions) => (child = createChild()));
  let rmError: (Error & { code?: number }) | undefined;
  let rmStderr = "";
  let holdCreate = false;
  let completeCreate: (stdout: string) => void;
  let foundOwner = "";
  const killCommand = t.mock.fn();
  const execFile = t.mock.method(childProcess, "execFile", (_file: string, args: string[], _options: ExecFileOptions,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    switch (args[socket.length]) {
      case "create":
        completeCreate = stdout => queueMicrotask(() => callback(null, stdout, ""));
        if (!holdCreate) completeCreate(`${containerId}\n`);
        break;
      case "ps":
        queueMicrotask(() => callback(null, foundOwner, ""));
        break;
      case "rm":
        queueMicrotask(() => callback(rmError ?? null, "", rmStderr));
        break;
      default:
        assert.fail(`Unexpected Docker command: ${args[socket.length]}`);
    }
    return { kill: killCommand };
  });
  const commands = () => execFile.mock.calls.map(call => call.arguments[1].slice(socket.length));
  const controller = new AbortController();
  const line = (record: object) => child.stdout.write(JSON.stringify(record) + "\n");
  function respond(command: string, data?: object, success = true) {
    const request = requests.shift();
    assert.equal(request?.type, command);
    line({ type: "response", id: request!.id, command, success, data, error: success ? undefined : apiKey });
    return request;
  }
  function start(requestedModel = model) { return startWorker({ workspace, apiKey, signal: controller.signal, model: requestedModel }); }
  async function ready() {
    const worker = start();
    await setImmediate();
    line(readyNotice);
    respond("get_state", idle);
    return worker;
  }
  return { get child() { return child; }, spawn, execFile, commands, killCommand, controller, requests, line, respond, start, ready,
    removals: () => commands().filter(([command]) => command === "rm"),
    holdCreate: () => { holdCreate = true; },
    finishCreate: (stdout = `${containerId}\n`) => completeCreate(stdout),
    findOwner: (stdout: string) => { foundOwner = stdout; },
    failRm: (error: (Error & { code?: number }) | undefined, stderr: string) => { rmError = error; rmStderr = stderr; },
  };
}

const assistant = (text: string, stopReason = "stop") => ({ type: "message_end", message: {
  role: "assistant", stopReason, content: [{ type: "thinking", thinking: "not public" }, { type: "text", text }],
} });

test("creates the pinned isolated worker and starts and removes it by full ID", async t => {
  const docker = mockDocker(t);
  const worker = await docker.ready();
  const [file, args, options] = docker.execFile.mock.calls[0].arguments;
  assert.equal(file, "/usr/bin/docker");
  assert.deepEqual(options.env, { OPENCODE_API_KEY: apiKey });
  assert.equal(options.shell, false);
  assert.deepEqual(args.slice(0, 5), [...socket, "create"]);
  const name = args[args.indexOf("--name") + 1];
  const owner = args[args.indexOf("--label") + 1];
  assert.match(name, /^pi-telegram-worker-[a-f\d-]{36}$/);
  assert.match(owner, /^pi-telegram\.worker-owner=[a-f\d-]{36}$/);
  assert.equal(args.some(arg => arg.includes(apiKey)), false);
  assert.equal(args.filter((arg: string) => arg === "--mount").length, 1);
  assert.equal(args[args.indexOf("--mount") + 1], 'type=bind,"source=/snapshots/demo, ""exact""",target=/workspace,readonly,bind-recursive=disabled');
  for (const flag of ["--rm", "--interactive", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pull=never", "--log-driver=none", "--network=bridge", "--pids-limit=64", "--cpus=1", "--memory=768m"]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args[args.indexOf("--user") + 1], "1000:1000");
  assert.equal(args[args.indexOf("--tmpfs") + 1], "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777");
  assert.deepEqual(args.flatMap((arg: string, i: number) => arg === "--env" ? [args[i + 1]] : []),
    ["HOME=/tmp", "PI_CODING_AGENT_DIR=/tmp/pi-agent", "OPENCODE_API_KEY"]);
  assert.deepEqual(args.slice(args.indexOf("pi-telegram-worker:1.7.0") + 1), [
    "--mode", "rpc", "--no-session", "--no-extensions", "--no-mcp", "--no-approve", "--no-context-files",
    "--no-skills", "--no-prompt-templates", "--no-themes", "--offline", "--tools", "read,grep,find,ls",
    "-e", "/opt/pi-telegram/read-only.ts", "--provider", "opencode-go", "--model", "mimo-v2.6-flash", "--thinking", "low",
  ]);
  assert.deepEqual(docker.spawn.mock.calls[0].arguments, [file, [...socket, "start", "--attach", "--interactive", containerId],
    { env: {}, stdio: "pipe", shell: false }]);
  assert.equal(worker.model, model);
  assert.deepEqual(docker.requests, []);
  await Promise.all([worker.close(), worker.close()]);
  assert.equal(docker.execFile.mock.callCount(), 2);
  const [rmFile, rmArgs, rmOptions] = docker.execFile.mock.calls[1].arguments;
  assert.equal(rmFile, file);
  assert.deepEqual(rmArgs, [...socket, "rm", "--force", containerId]);
  assert.deepEqual(rmOptions.env, {});
  assert.equal(docker.child.kill.mock.callCount(), 1);
  await assert.rejects(worker.prompt("not sent"), { message: "Worker closed." });

  const other = await docker.ready();
  const otherArgs = docker.execFile.mock.calls[2].arguments[1];
  assert.notEqual(otherArgs[otherArgs.indexOf("--name") + 1], name);
  assert.notEqual(otherArgs[otherArgs.indexOf("--label") + 1], owner);
  await other.close();
});

test("rejects models outside the pinned provider before contacting Docker", async t => {
  const docker = mockDocker(t);
  for (const invalid of ["openai/gpt-5.4-mini", "opencode/mimo-v2.6-flash", "mimo-v2.6-flash", "opencode-go/nested/model"]) {
    await assert.rejects(docker.start(invalid), { message: "Invalid worker model." });
  }
  assert.deepEqual(docker.commands(), []);
  assert.equal(docker.spawn.mock.callCount(), 0);
});

test("abort during create waits for its ID and removes it without starting Docker RPC", async t => {
  const docker = mockDocker(t);
  docker.holdCreate();
  const rejected = assert.rejects(docker.start(), { message: "Worker closed." });
  docker.controller.abort(new Error(apiKey));
  await setImmediate();
  assert.deepEqual(docker.commands().map(([command]) => command), ["create"]);
  docker.finishCreate();
  await rejected;
  assert.equal(docker.spawn.mock.callCount(), 0);
  assert.deepEqual(docker.commands().slice(1), [["rm", "--force", containerId]]);
});

test("timed-out create stays unclosed until its exact owner label yields one full ID", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const docker = mockDocker(t);
  docker.holdCreate();
  const failed = docker.start().catch((error: unknown) => error);
  docker.controller.abort(new Error(apiKey));
  t.mock.timers.tick(5_000);
  const error = await failed;
  assert.ok(error instanceof UnclosedWorkerError);
  const [create] = docker.commands();
  const lookup = ["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${create[create.indexOf("--label") + 1]}`];
  assert.deepEqual(docker.commands().slice(1), [lookup]);
  assert.deepEqual(docker.killCommand.mock.calls[0].arguments, ["SIGKILL"]);

  await assert.rejects(error.retryCleanup(), { message: "Could not remove the worker container." });
  docker.findOwner(`${containerId}\n${"b".repeat(64)}\n`);
  await assert.rejects(error.retryCleanup(), { message: "Could not remove the worker container." });
  assert.deepEqual(docker.commands().slice(1), [lookup, lookup, lookup]);
  docker.findOwner(`${containerId}\n`);
  await error.retryCleanup();
  assert.deepEqual(docker.commands().slice(-2), [lookup, ["rm", "--force", containerId]]);
  assert.equal(docker.spawn.mock.callCount(), 0);
});

test("never starts from a malformed create ID", async t => {
  const docker = mockDocker(t);
  docker.holdCreate();
  const rejected = assert.rejects(docker.start(), { message: "Could not launch the worker container." });
  docker.findOwner(`${containerId}\n`);
  docker.finishCreate(`${containerId.slice(0, 12)}\n`);
  await rejected;
  assert.equal(docker.spawn.mock.callCount(), 0);
  assert.deepEqual(docker.removals(), [["rm", "--force", containerId]]);
});

test("uses strict LF framing and awaits both acceptance and settlement for the current prompt", async t => {
  const docker = mockDocker(t);
  const worker = await docker.ready();
  t.after(() => worker.close());
  docker.line(assistant("stale outside the prompt"));
  const first = worker.prompt("Hello\nNot a second RPC command");
  await assert.rejects(worker.prompt("overlap"), { message: "Worker is busy." });
  assert.equal(docker.requests[0].message, "Hello\nNot a second RPC command");
  docker.line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "unfinished" } });
  docker.line(assistant("tool-phase text", "toolUse"));
  docker.line({ type: "message_end", message: { role: "toolResult", content: [{ type: "text", text: apiKey }] } });
  docker.line({ type: "agent_end", messages: [assistant("not authoritative")] });
  const answer = "caffè\u2028next\u2029last";
  const bytes = Buffer.from(JSON.stringify(assistant(answer)) + "\r\n");
  const split = bytes.indexOf(Buffer.from("è")) + 1;
  docker.child.stdout.write(bytes.subarray(0, split));
  docker.child.stdout.write(bytes.subarray(split));
  docker.line(settled);
  let completed = false;
  void first.then(() => { completed = true; });
  await setImmediate();
  assert.equal(completed, false);
  docker.respond("prompt", started);
  assert.equal(await first, answer);

  const second = worker.prompt("Another turn");
  await setImmediate();
  docker.respond("prompt", started);
  docker.line(assistant(apiKey, "error"));
  docker.line(settled);
  await assert.rejects(second, { message: "Worker did not complete the prompt." });

  const third = worker.prompt("No leaked credential");
  await setImmediate();
  docker.respond("prompt", started);
  docker.line(assistant(apiKey));
  docker.line(settled);
  assert.equal(await third, "[Worker output withheld.]");
});

test("stop waits for prompt preflight, abort acknowledgement and settlement without replacing the worker", async t => {
  const docker = mockDocker(t);
  const worker = await docker.ready();
  t.after(() => worker.close());
  await worker.stop();
  assert.deepEqual(docker.requests, []);
  const prompt = worker.prompt("Stop this turn");
  const stoppedPrompt = assert.rejects(prompt, { message: "Worker turn stopped." });
  const stop = worker.stop();
  const stopAgain = worker.stop();
  await setImmediate();
  assert.deepEqual(docker.requests.map(request => request.type), ["prompt"]);
  docker.respond("prompt", started);
  await setImmediate();
  docker.respond("abort");
  await assert.rejects(worker.prompt("too soon"), { message: "Worker is busy." });
  docker.line(assistant("aborted partial", "aborted"));
  docker.line({ type: "agent_settled", aborted: true });
  await Promise.all([stop, stopAgain, stoppedPrompt]);
  assert.equal(docker.removals().length, 0);
  const next = worker.prompt("Continue with the same context");
  await setImmediate();
  docker.respond("prompt", started);
  docker.line(assistant("Still here"));
  docker.line(settled);
  assert.equal(await next, "Still here");
  assert.deepEqual(docker.requests, []);
  assert.equal(docker.spawn.mock.callCount(), 1);
});

test("startup with a mismatched provider or model fails closed even when the guard is ready", async t => {
  const docker = mockDocker(t);
  for (const selected of [{ ...idle.model, provider: "opencode" }, { ...idle.model, id: "different-model" }]) {
    const startup = assert.rejects(docker.start(), { message: "Worker is not ready with the requested model and guard." });
    await setImmediate();
    docker.line(readyNotice);
    docker.respond("get_state", { ...idle, model: selected });
    await startup;
  }
  assert.deepEqual(docker.removals(), [["rm", "--force", containerId], ["rm", "--force", containerId]]);
});

test("startup without the guard fails closed, including an already auto-removed container", async t => {
  const docker = mockDocker(t);
  const startup = assert.rejects(docker.start(), { message: "Worker is not ready with the requested model and guard." });
  docker.failRm(Object.assign(new Error(apiKey), { code: 1 }), `Error response from daemon: No such container: ${containerId}\n`);
  await setImmediate();
  docker.respond("get_state", idle);
  await startup;
  assert.equal(docker.removals().length, 1);
});

test("a failed removal is sanitized and can be retried only for the same container", async t => {
  const docker = mockDocker(t);
  const worker = await docker.ready();
  docker.failRm(new Error(apiKey), apiKey);
  await assert.rejects(worker.close(), { message: "Could not remove the worker container." });
  await assert.rejects(worker.prompt("not sent"), { message: "Worker closed." });
  docker.failRm(undefined, "");
  await worker.close();
  assert.deepEqual(docker.removals(), [["rm", "--force", containerId], ["rm", "--force", containerId]]);
});

test("lifecycle abort closes the worker and rejects an active prompt without leaking its reason or stderr", async t => {
  const docker = mockDocker(t);
  const worker = await docker.ready();
  const prompt = worker.prompt("In progress");
  await setImmediate();
  docker.respond("prompt", started);
  docker.child.stderr.write(apiKey);
  docker.controller.abort(new Error(apiKey));
  await assert.rejects(prompt, { message: "Worker closed." });
  await worker.close();
  assert.equal(docker.removals().length, 1);
  assert.deepEqual(docker.requests, []);
});

test("unexpected exit, invalid JSON, and rejected RPC never expose process diagnostics", async t => {
  for (const failure of ["exit", "framing", "rpc", "disposition"] as const) {
    await t.test(failure, async t => {
      const docker = mockDocker(t);
      const worker = await docker.ready();
      const prompt = worker.prompt("Test");
      await setImmediate();
      docker.child.stderr.write(apiKey);
      if (failure === "exit") docker.child.emit("close", 1);
      if (failure === "framing") docker.child.stdout.write(apiKey + "\n");
      if (failure === "rpc") docker.respond("prompt", undefined, false);
      if (failure === "disposition") docker.respond("prompt", { disposition: "queued" });
      await assert.rejects(prompt, { message: {
        exit: "Worker process disconnected.", framing: "Invalid worker RPC output.",
        rpc: "Worker RPC request failed.", disposition: "Worker did not start the prompt.",
      }[failure] });
      await worker.close();
      assert.equal(docker.removals().length, 1);
    });
  }
});

test("bounds startup, turns and stop even if Pi never settles", async t => {
  for (const phase of ["startup", "turn", "stop"]) {
    await t.test(phase, async t => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const docker = mockDocker(t);
      if (phase === "startup") {
        const rejected = assert.rejects(docker.start(), { message: "Worker startup timed out." });
        await setImmediate();
        t.mock.timers.tick(15_000);
        await rejected;
      } else {
        const worker = await docker.ready();
        const expected = { message: `Worker ${phase} timed out.` };
        const prompt = assert.rejects(worker.prompt("Never settles"), expected);
        await setImmediate();
        docker.respond("prompt", started);
        const stop = phase === "stop" ? assert.rejects(worker.stop(), expected) : undefined;
        if (stop) {
          await setImmediate();
          docker.respond("abort");
        }
        t.mock.timers.tick(stop ? 5000 : 120_000);
        await Promise.all([prompt, stop]);
        await worker.close();
      }
      assert.equal(docker.removals().length, 1);
    });
  }
});

test("guard canonicalizes in-workspace paths and denies all escapes and non-allowlisted tools", async t => {
  const temp = await mkdtemp(join(tmpdir(), "pi-worker-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cwd = join(temp, "workspace");
  const sibling = join(temp, "workspace-other");
  await mkdir(cwd);
  await mkdir(sibling);
  await writeFile(join(cwd, "readme"), "allowed");
  await writeFile(join(sibling, "outside"), "not allowed");
  await writeFile(join(cwd, "space\u00a0name"), "normalizes to a different path in Pi");
  await symlink(join(cwd, "readme"), join(cwd, "inside-link"));
  await symlink(sibling, join(cwd, "outside-link"));
  await symlink("/proc/self/environ", join(cwd, "env-link"));
  type Hook = (event: { toolName: string; input: { path?: string } }, ctx: { cwd: string }) => Promise<{ block: boolean } | undefined>;
  const handlers = new Map<string, Hook>();
  const pi = { on: (name: string, handler: Hook) => handlers.set(name, handler) };
  installGuard(pi as unknown as Parameters<typeof installGuard>[0]);
  const guard = handlers.get("tool_call")!;
  for (const toolName of ["read", "grep", "find", "ls"]) {
    const input = { path: toolName === "read" ? "inside-link" : undefined };
    assert.equal(await guard({ toolName, input }, { cwd }), undefined);
    assert.equal(input.path, toolName === "read" ? join(cwd, "readme") : cwd);
    for (const path of ["../workspace-other/outside", "/proc/self/environ", "env-link", "outside-link",
      "outside-link/outside", "~/secret", "missing", "space\u00a0name"]) {
      const result = await guard({ toolName, input: { path } }, { cwd });
      assert.deepEqual(result, { block: true, reason: "Only files and directories inside the read-only workspace are available." });
    }
  }
  for (const toolName of ["bash", "edit", "write", "anything"]) {
    assert.equal((await guard({ toolName, input: { path: "readme" } }, { cwd })).block, true);
  }
});
