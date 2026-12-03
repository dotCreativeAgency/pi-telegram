import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runBroker } from "../src/broker.ts";
import type { Worker } from "../src/worker.ts";

const token = "123456789:mock-token_not-real";
const endpoint = `https://api.telegram.org/bot${token}/`;
const ok = (result: unknown) => Response.json({ ok: true, result });

test("broker requires local pairing and isolates the Telegram worker session", { timeout: 3000 }, async t => {
  const owner = 101;
  const outsider = 202;
  const blocked = ["/new demo", "/stop", "/close", "untrusted text"];
  const notices: string[] = [];
  const replies: { chat_id: number; text: string }[] = [];
  const calls: string[] = [];
  const pending = Promise.withResolvers<string>();
  const worker: Worker = {
    model: "test/demo",
    prompt(text) { calls.push(`prompt: ${text}`); return pending.promise; },
    async stop() { calls.push("stop"); },
    async close() { calls.push("close"); },
  };
  const localStatus = "Progetto locale\nModello: test/local\nStato: libero";
  const input = new PassThrough();
  const terminal = createInterface({ input });
  const controller = new AbortController();
  let poll = Promise.withResolvers<(updates: unknown[]) => void>();
  let updateId = 0;

  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === endpoint + "getMe") return ok({ id: 1, is_bot: true, username: "broker_bot" });
    const body = JSON.parse(String(init.body));
    if (url === endpoint + "sendMessage") {
      replies.push({ chat_id: body.chat_id, text: body.text });
      return ok({});
    }
    if (url !== endpoint + "getUpdates") return new Response(null, { status: 409 });
    if (body.offset === -1) return ok([]);
    const signal = init.signal!;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      poll.resolve(updates => {
        signal.removeEventListener("abort", abort);
        resolve(ok(updates));
      });
    });
  });

  const broker = runBroker({
    token, terminal, signal: AbortSignal.any([controller.signal, t.signal]),
    notice: text => notices.push(text), interactiveStatus: async () => localStatus,
    start: async () => { calls.push("start"); return worker; },
  });
  const stopped = broker.then(() => assert.fail("broker stopped polling"));
  const nextPoll = () => Promise.race([poll.promise, stopped]);
  async function send(id: number, ...texts: string[]) {
    const deliver = await nextPoll();
    poll = Promise.withResolvers();
    deliver(texts.map(text => ({
      update_id: ++updateId, message: { chat: { id, type: "private" }, from: { id, is_bot: false }, text },
    })));
    await nextPoll();
    // Status and worker replies can be sent independently of the polling loop.
    await setImmediate();
    return replies.splice(0);
  }
  const ownerReplies = (...texts: string[]) => texts.map(text => ({ chat_id: owner, text }));
  const status = (state: string) => ownerReplies(`Pi interattivo:\n${localStatus}\n\nWorker Telegram: ${state}`);

  try {
    assert.deepEqual(await send(owner, ...blocked), []);
    assert.deepEqual(calls, []);
    const code = notices[0]?.match(/^Apri @broker_bot e invia in privato \/pair ([23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}) \(entro 5 minuti\)\.$/)?.[1];
    assert.ok(code, "local pairing code was not shown");
    assert.deepEqual(await send(owner, `/pair ${code} extra`), []);
    const [request] = await send(owner, `  /pair  \t${code.toLowerCase()}  `);
    assert.equal(request?.chat_id, owner);
    const approval = request?.text.match(/^Per confermare, digita nel terminale Pi: (\/telegram-approve [1-9][0-9]{5})\nPoi invia \/status qui\.$/)?.[1];
    assert.ok(approval, "pairing reply did not request local approval");
    input.write(`${approval} extra\n`);
    assert.deepEqual(await send(owner, approval, ...blocked, "/status"), []);
    assert.deepEqual(calls, []);

    input.write(`${approval}\n`);
    assert.deepEqual(await send(owner, "/status"), status("non avviato"));
    assert.deepEqual(calls, []);
    assert.deepEqual(await send(outsider, ...blocked), []);
    await send(owner, "/new other", "/stop", "/close", "no session yet");
    assert.deepEqual(calls, []);

    assert.deepEqual(await send(owner, "/new demo"), ownerReplies(
      "Avvio del worker Telegram…", "Worker Telegram pronto (test/demo).",
    ));
    assert.deepEqual(calls, ["start"]);
    assert.deepEqual(await send(outsider, "not my worker"), []);
    assert.deepEqual(await send(owner, "owner prompt"), ownerReplies("Prompt inviato al worker Telegram…"));
    assert.deepEqual(await send(outsider, ...blocked), []);
    assert.deepEqual(calls, ["start", "prompt: owner prompt"]);
    assert.deepEqual(await send(owner, "/status"), status("occupato\nModello worker: test/demo"));

    assert.deepEqual(await send(owner, "/close"), ownerReplies(
      "Chiusura del worker Telegram in corso…", "Worker Telegram chiuso.",
    ));
    assert.deepEqual(calls, ["start", "prompt: owner prompt", "close"]);
    pending.resolve("late worker result");
    assert.deepEqual(await send(owner, "/status"), status("non avviato"));
  } finally {
    controller.abort();
    terminal.close();
    input.destroy();
    await broker;
  }
});
