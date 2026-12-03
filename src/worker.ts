import childProcess, { type ChildProcessWithoutNullStreams, type ExecFileException } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

export type Worker = {
  model: string;
  readonly alive?: boolean;
  prompt(text: string): Promise<string>;
  stop(): Promise<void>;
  close(): Promise<void>;
};

export class UnclosedWorkerError extends Error {
  readonly retryCleanup: () => Promise<void>;

  constructor(retryCleanup: () => Promise<void>) {
    super("Could not remove the worker container.");
    this.retryCleanup = retryCleanup;
  }
}

const DOCKER = "/usr/bin/docker";
// /proc/self/fd has no Docker config or credential helpers to load.
const DOCKER_ARGS = ["--host", "unix:///var/run/docker.sock", "--config", "/proc/self/fd"];
const IMAGE = "pi-telegram-worker:1.7.0";
const PROVIDER = "opencode-go";
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const DOCKER_MS = 5_000;
const GUARD_READY = "pi-telegram: read-only guard ready";
const START_MS = 15_000;
const TURN_MS = 120_000;
const STOP_MS = 5_000;
const MAX_RECORD = 16 * 1024 * 1024;

type Command = "get_state" | "prompt" | "abort";
type RecordData = Record<string, unknown>;

function asRecord(value: unknown): RecordData | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordData : undefined;
}

function dockerCommand(args: string[], env: NodeJS.ProcessEnv = {}): Promise<{
  error: ExecFileException | null; stdout: string; stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const client = childProcess.execFile(DOCKER, [...DOCKER_ARGS, ...args], {
      env, shell: false, maxBuffer: 16 * 1024, killSignal: "SIGKILL",
    }, (error, stdout, stderr) => {
      clearTimeout(timer);
      resolve({ error, stdout, stderr });
    });
    const timer = setTimeout(() => {
      reject(new Error("Worker Docker command timed out."));
      client.kill("SIGKILL");
    }, DOCKER_MS);
  });
}

export async function startWorker({ workspace, apiKey, signal, model }: {
  workspace: string; apiKey: string; signal: AbortSignal; model: string;
}): Promise<Worker> {
  if (signal.aborted) throw new Error("Worker closed.");
  if (!isAbsolute(workspace) || workspace !== resolve(workspace) || workspace === "/" || /[\0\r\n]/.test(workspace)) {
    throw new Error("Invalid worker workspace.");
  }
  if (!apiKey.trim() || apiKey.includes("\0")) throw new Error("Invalid worker credential.");
  const prefix = `${PROVIDER}/`;
  const modelId = model.startsWith(prefix) ? model.slice(prefix.length) : "";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(modelId)) throw new Error("Invalid worker model.");

  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (!uid || gid === undefined) throw new Error("The worker must be started by a non-root Linux user.");
  const name = `pi-telegram-worker-${randomUUID()}`;
  const owner = `pi-telegram.worker-owner=${randomUUID()}`;
  // Docker parses --mount as CSV; keep the broker's exact path in one field.
  const source = `source=${workspace}`;
  const mount = `type=bind,${/[,"]/.test(source) ? `"${source.replaceAll('"', '""')}"` : source},target=/workspace,readonly,bind-recursive=disabled`;
  let containerId: string | undefined;
  async function removeOwnedContainer(): Promise<void> {
    try {
      if (!containerId) {
        const found = await dockerCommand(["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${owner}`]);
        const id = found.stdout.trim();
        // An empty result cannot rule out a create still in flight at the daemon.
        if (found.error || !CONTAINER_ID.test(id)) throw new Error();
        containerId = id;
      }
      const { error, stderr } = await dockerCommand(["rm", "--force", containerId]);
      if (error && !(error.code === 1 && stderr.trim() === `Error response from daemon: No such container: ${containerId}`)) {
        throw new Error();
      }
    } catch {
      throw new Error("Could not remove the worker container.");
    }
  }

  const startupDeadline = performance.now() + START_MS;
  let child: ChildProcessWithoutNullStreams;
  try {
    const created = await dockerCommand([
      "create", "--rm", "--interactive", "--name", name, "--label", owner, "--pull=never", "--log-driver=none",
      "--user", `${uid}:${gid}`, "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
      "--pids-limit=64", "--cpus=1", "--memory=768m", "--memory-swap=768m",
      "--network=bridge", "--mount", mount, "--workdir", "/workspace",
      "--env", "HOME=/tmp", "--env", "PI_CODING_AGENT_DIR=/tmp/pi-agent", "--env", "OPENCODE_API_KEY",
      IMAGE, "--mode", "rpc", "--no-session", "--no-extensions", "--no-mcp", "--no-approve",
      "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-themes", "--offline",
      "--tools", "read,grep,find,ls", "-e", "/opt/pi-telegram/read-only.ts",
      "--provider", PROVIDER, "--model", modelId, "--thinking", "low",
    ], { OPENCODE_API_KEY: apiKey });
    const id = created.stdout.trim();
    if (created.error || !CONTAINER_ID.test(id)) throw new Error();
    containerId = id;
    if (signal.aborted) throw new Error();
    child = childProcess.spawn(DOCKER, [...DOCKER_ARGS, "start", "--attach", "--interactive", containerId],
      { env: {}, stdio: "pipe", shell: false });
  } catch {
    try {
      await removeOwnedContainer();
    } catch {
      throw new UnclosedWorkerError(removeOwnedContainer);
    }
    throw new Error(signal.aborted ? "Worker closed." : "Could not launch the worker container.");
  }

  let failure: Error | undefined;
  let cleanup: Promise<void> | undefined;
  let guardReady = false;
  let clientExited = false;
  type Turn = {
    settled: ReturnType<typeof Promise.withResolvers<boolean>>;
    finished?: boolean;
    answer?: string;
    accepted: Promise<void>;
    stopping?: Promise<void>;
    done?: Promise<string>;
  };
  let turn: Turn | undefined;
  let nextId = 0;
  let pending: {
    id: string;
    command: Command;
    finish(data?: RecordData, error?: Error): void;
  } | undefined;

  function shutdown(error: Error): Promise<void> {
    if (cleanup) return cleanup;
    if (!failure) {
      failure = error;
      signal.removeEventListener("abort", onAbort);
      pending?.finish(undefined, error);
      turn?.settled.reject(error);
    }
    cleanup = Promise.resolve().then(async () => {
      try {
        await removeOwnedContainer();
      } finally {
        child.stdin.destroy();
        if (!clientExited && !child.killed) child.kill("SIGKILL");
      }
    }).catch(() => {
      cleanup = undefined;
      throw new Error("Could not remove the worker container.");
    });
    return cleanup;
  }

  function fail(message: string): Error {
    if (!failure) void shutdown(new Error(message)).catch(() => {});
    return failure!;
  }

  function onAbort() { fail("Worker closed."); }
  function onProcessError() { fail("Worker process disconnected."); }

  function request(command: Command, message?: string): Promise<RecordData | undefined> {
    if (failure) return Promise.reject(failure);
    const id = String(++nextId);
    return new Promise((resolve, reject) => {
      pending = { id, command, finish(data, error) {
        pending = undefined;
        if (error) reject(error);
        else resolve(data);
      } };
      try {
        // Only one small write is outstanding; the response gates the next command.
        child.stdin.write(JSON.stringify({ id, type: command, message }) + "\n", error => {
          if (error) onProcessError();
        });
      } catch {
        onProcessError();
      }
    });
  }

  function receive(event: RecordData) {
    if (event.type === "extension_ui_request" && event.method === "notify" && event.message === GUARD_READY) {
      guardReady = true;
    } else if (event.type === "extension_error") {
      fail("Worker guard failed.");
    } else if (event.type === "response") {
      if (!pending || event.id !== pending.id) return;
      if (event.command !== pending.command || event.success !== true) fail("Worker RPC request failed.");
      else pending.finish(asRecord(event.data));
    } else if (turn && !turn.finished) {
      if (event.type === "message_end") {
        const message = asRecord(event.message);
        if (message?.role !== "assistant") return;
        turn.answer = undefined;
        if ((message.stopReason === "stop" || message.stopReason === "length") && Array.isArray(message.content)) {
          turn.answer = message.content.flatMap((block: unknown) => {
            const item = asRecord(block);
            return item?.type === "text" && typeof item.text === "string" ? [item.text] : [];
          }).join("\n");
        }
      } else if (event.type === "agent_settled") {
        if (typeof event.aborted !== "boolean") return void fail("Invalid worker RPC event.");
        turn.finished = true;
        turn.settled.resolve(event.aborted);
      }
    }
  }

  let buffer = "";
  child.stderr.on("error", onProcessError).resume();
  child.stdin.on("error", onProcessError);
  child.on("error", onProcessError);
  child.once("exit", () => { clientExited = true; });
  child.once("close", () => { clientExited = true; onProcessError(); });
  child.stdout.on("error", onProcessError).on("end", onProcessError).setEncoding("utf8").on("data", (chunk: string) => {
    if (failure) return;
    buffer += chunk;
    let lf: number;
    while ((lf = buffer.indexOf("\n")) !== -1) {
      if (lf > MAX_RECORD) return void fail("Worker RPC record too large.");
      const line = buffer.slice(0, lf);
      buffer = buffer.slice(lf + 1);
      try {
        const event = asRecord(JSON.parse(line)); // JSON also accepts the optional CR before LF.
        if (typeof event?.type !== "string") throw new Error();
        receive(event);
      } catch {
        return void fail("Invalid worker RPC output.");
      }
      if (failure) return;
    }
    if (buffer.length > MAX_RECORD) fail("Worker RPC record too large.");
  });
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  const startupTimer = setTimeout(() => fail("Worker startup timed out."), Math.max(0, startupDeadline - performance.now()));
  try {
    const state = await request("get_state");
    if (failure) throw failure;
    const selected = asRecord(state?.model);
    if (!guardReady || selected?.provider !== PROVIDER || selected.id !== modelId ||
        state?.isStreaming !== false || state.isCompacting !== false) {
      throw fail("Worker is not ready with the requested model and guard.");
    }
  } catch {
    const reason = failure ?? new Error("Could not start worker.");
    try {
      await shutdown(reason);
    } catch {
      throw new UnclosedWorkerError(() => shutdown(reason));
    }
    throw reason;
  } finally {
    clearTimeout(startupTimer);
  }

  return {
    model,
    get alive() { return !failure; },
    async prompt(text) {
      if (failure) throw failure;
      if (turn) throw new Error("Worker is busy.");
      if (!text.trim() || Buffer.byteLength(text) > 64 * 1024) throw new Error("Invalid worker prompt.");
      const current: Turn = {
        settled: Promise.withResolvers<boolean>(),
        accepted: Promise.resolve().then(() => request("prompt", text)).then(data => {
          if (data?.disposition !== "started") throw fail("Worker did not start the prompt.");
        }),
      };
      turn = current;
      const timer = setTimeout(() => fail("Worker turn timed out."), TURN_MS);
      current.done = (async () => {
        try {
          const [, aborted] = await Promise.all([current.accepted, current.settled.promise]);
          await current.stopping;
          if (failure) throw failure;
          if (aborted || current.stopping) throw new Error("Worker turn stopped.");
          if (current.answer === undefined) throw new Error("Worker did not complete the prompt.");
          return current.answer.includes(apiKey) ? "[Worker output withheld.]" : current.answer.trim();
        } finally {
          clearTimeout(timer);
          turn = undefined;
        }
      })();
      return current.done;
    },
    async stop() {
      const current = turn;
      if (!current) {
        if (failure) throw failure;
        return;
      }
      if (!current.stopping && current.finished) return;
      current.stopping ??= (async () => {
        const timer = setTimeout(() => fail("Worker stop timed out."), STOP_MS);
        try {
          // Aborting before prompt preflight completes can miss the turn.
          await current.accepted;
          if (!current.finished) await request("abort");
          await current.settled.promise;
        } finally {
          clearTimeout(timer);
        }
      })();
      await current.stopping;
      await current.done?.catch(() => { if (failure) throw failure; });
    },
    close: () => shutdown(new Error("Worker closed.")),
  };
}
