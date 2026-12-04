import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { runTelegram, type TelegramMessage, type TelegramTypingResult } from "../src/telegram.ts";

const token = "123456789:mock-token_not-real";
const origin = "https://api.telegram.org";
const bot = { id: 123456789, is_bot: true, first_name: "Observer", username: "observer_bot" };
const user = { id: 5_123_456_789, is_bot: false, first_name: "Ada" };
const chat = { id: user.id, type: "private", first_name: user.first_name };
const sensitive = `raw description ${origin}/bot${token}/getMe`;

const ok = (result: unknown) => Response.json({ ok: true, result });
const fail = (code: number, status = code, parameters?: object) =>
  Response.json({ ok: false, error_code: code, description: sensitive, parameters }, { status });
const message = (fields: object = {}) => ({
  message_id: 7, date: Math.floor(Date.now() / 1000), chat, from: user, text: "hello", ...fields,
});
const update = (id: number, fields?: object) => ({ update_id: id, message: message(fields) });
const callbackUpdate = (id: number, fields: object = {}) => ({
  update_id: id,
  callback_query: { id: `query-${id}`, from: user, message: message({ from: bot, edit_date: 123 }), data: "next", ...fields },
});

type Step = Response | ((signal: AbortSignal) => Response | Promise<Response>);

function mockFetch(t: TestContext, ...steps: Step[]) {
  const calls: { url: string; init: RequestInit; body: unknown; time: number }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = init.body instanceof FormData ? init.body : JSON.parse(String(init.body));
    calls.push({ url, init, body, time: performance.now() });
    const step = steps.shift();
    return typeof step === "function" ? step(init.signal!) : step ?? fail(409);
  });
  return calls;
}

function options(controller = new AbortController()) {
  return {
    signal: controller.signal,
    onReady: (_username: string) => assert.fail("unexpected onReady"),
    onMessage: (_message: TelegramMessage): string | undefined => assert.fail("unexpected onMessage"),
    onRetry: (_message: string) => assert.fail("unexpected onRetry"),
  };
}

const sanitized = (message: string) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.equal(error.message, message);
  assert.equal(error.cause, undefined);
  return true;
};

test("drops the backlog, advances past ignored updates, and replies only to the same private chat", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const seen: TelegramMessage[] = [];
  const ignored = [
    { chat: { id: -200, type: "group" } },
    { chat: { id: -300, type: "supergroup" } },
    { from: { ...user, is_bot: true } }, { from: undefined }, { from: { id: user.id } },
    { from: { ...user, id: user.id + 1 } }, { chat: { ...chat, id: String(user.id) } },
    { chat: { ...chat, id: 2 ** 53 }, from: { ...user, id: 2 ** 53 } },
    { chat: { ...chat, id: 1.5 }, from: { ...user, id: 1.5 } },
    { text: undefined, sticker: { file_id: "sticker" } }, { text: "" },
    { forward_origin: { type: "user", date: 1, sender_user: user } }, { forward_date: 1 },
    { is_automatic_forward: true }, { via_bot: bot }, { sender_chat: chat },
    { is_topic_message: true }, { message_thread_id: 3 }, { edit_date: 123 },
  ].map((fields, i) => update(52 + i, fields));
  const calls = mockFetch(t,
    ok(bot),
    ok([update(50, { text: "old" })]),
    ok([
      update(50, { text: "backlog replay" }),
      { update_id: 100, edited_message: message() },
      ...ignored, callbackUpdate(99),
      update(51), update(51, { text: "duplicate" }), update(2 ** 53), update(71.5),
      { ...update(72), update_id: "72" },
    ]),
    ok([update(100), update(101, { text: "no reply" })]),
    ok(message({ text: "<observer reply>", from: bot })),
    () => { controller.abort(new Error(sensitive)); return ok([]); },
  );
  const ready: [string, number][] = [];
  await runTelegram(token, {
    ...options(controller),
    onReady: username => ready.push([username, calls.length]),
    onMessage: received => {
      seen.push({ ...received });
      received.chatId = user.id + 10;
      return received.text === "hello" ? "<observer reply>" : undefined;
    },
  });

  assert.deepEqual(ready, [[bot.username, 2]]);
  assert.deepEqual(seen, [
    { chatId: user.id, userId: user.id, text: "hello" },
    { chatId: user.id, userId: user.id, text: "no reply" },
  ]);
  assert.deepEqual(calls.map(call => call.url), ["getMe", "getUpdates", "getUpdates", "getUpdates", "sendMessage", "getUpdates"]
    .map(method => `${origin}/bot${token}/${method}`));
  const allowed_updates = ["message"];
  assert.deepEqual(calls.map(call => call.body), [
    {},
    { offset: -1, limit: 1, timeout: 0, allowed_updates },
    { offset: 51, timeout: 25, allowed_updates },
    { offset: 101, timeout: 25, allowed_updates },
    { chat_id: user.id, text: "<observer reply>", link_preview_options: { is_disabled: true } },
    { offset: 102, timeout: 25, allowed_updates },
  ]);
  for (const { init } of calls) {
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("content-type"), "application/json");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const waitForAbort = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

const menu = { text: "Models", keyboard: [[{ text: "Next", callback_data: "next" }]] };
const menuBody = { chat_id: user.id, text: menu.text, link_preview_options: { is_disabled: true },
  reply_markup: { inline_keyboard: menu.keyboard } };

test("acknowledges and edits a private bot callback once without waiting for the acknowledgement", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ack = Promise.withResolvers<Response>();
  const data = "é".repeat(32);
  const callback = callbackUpdate(4, { data });
  const calls = mockFetch(t, ok(bot), ok([callbackUpdate(3)]), ok([callbackUpdate(3), callback, callback]),
    () => ack.promise, waitForAbort, ok({}));
  const queries: unknown[] = [];
  const retries: string[] = [];
  const done = runTelegram(token, {
    ...options(controller), onReady: () => {}, onRetry: retry => retries.push(retry),
    onCallback(query) {
      queries.push({ ...query });
      query.chatId++;
      return menu;
    },
  });
  await flush();
  const allowed_updates = ["message", "callback_query"];
  assert.deepEqual(queries, [{ chatId: user.id, userId: user.id, data }]);
  assert.deepEqual(calls.map(call => call.url.slice(call.url.lastIndexOf("/") + 1)),
    ["getMe", "getUpdates", "getUpdates", "answerCallbackQuery", "getUpdates", "editMessageText"]);
  assert.deepEqual(calls.map(call => call.body), [
    {},
    { offset: -1, limit: 1, timeout: 0, allowed_updates },
    { offset: 4, timeout: 25, allowed_updates },
    { callback_query_id: "query-4" },
    { offset: 5, timeout: 25, allowed_updates },
    { ...menuBody, message_id: 7 },
  ]);
  ack.resolve(fail(429));
  await flush();
  assert.deepEqual(retries, []);
  assert.equal(calls.length, 6);
  controller.abort();
  await done;
});

test("ignores malformed and non-private callbacks without acknowledging or dispatching them", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const blocked = [
    { id: "" }, { id: 1 }, { from: undefined }, { from: { id: user.id } }, { from: { ...user, is_bot: true } },
    { from: { ...user, id: user.id + 1 } }, { from: { ...user, id: String(user.id) } },
    { message: undefined, inline_message_id: "inline" }, { inline_message_id: "inline" }, { game_short_name: "game" },
    { message: message({ from: bot, chat: { ...chat, type: "group" } }) },
    { message: message({ from: bot, chat: { ...chat, id: -10, type: "supergroup" } }) },
    { message: message({ from: bot, chat: { ...chat, id: String(user.id) } }) },
    { message: message({ from: bot, chat: { ...chat, id: 2 ** 53 } }), from: { ...user, id: 2 ** 53 } },
    { message: message({ from: bot, date: 0 }) }, { message: message({ from: bot, date: undefined }) },
    { message: message({ from: bot, message_id: 0 }) }, { message: message({ from: bot, message_id: "7" }) },
    { message: message() }, { message: message({ from: undefined }) },
    { message: message({ from: { ...bot, is_bot: false } }) },
    { message: message({ from: { ...bot, id: bot.id + 1 } }) },
    { message: message({ from: bot, via_bot: bot }) }, { message: message({ from: bot, forward_date: 1 }) },
    { message: message({ from: bot, sender_chat: chat }) }, { message: message({ from: bot, message_thread_id: 1 }) },
    { message: message({ from: bot, business_connection_id: "business" }) },
    { data: "" }, { data: 1 }, { data: "\uD800" }, { data: "x".repeat(65) }, { data: "é".repeat(33) },
  ].map((fields, i) => callbackUpdate(i + 1, fields));
  const calls = mockFetch(t, ok(bot), ok([]), ok(blocked), () => {
    controller.abort();
    return ok([]);
  });
  await runTelegram(token, {
    ...options(controller), onReady: () => {}, onCallback: () => assert.fail("unexpected onCallback"),
  });
  assert.equal(calls.length, 4);
  assert.ok(calls[3].url.endsWith("/getUpdates"));
  assert.deepEqual(calls[3].body, { offset: blocked.length + 1, timeout: 25, allowed_updates: ["message", "callback_query"] });
});

test("sends message keyboards normally, never replaces a failed edit, and sends callback strings as new messages", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const sent = Promise.withResolvers<void>();
  const retries: string[] = [];
  const calls = mockFetch(t, ok(bot), ok([]), ok([update(1), callbackUpdate(2)]), fail(503),
    waitForAbort, ok({}), fail(503), () => { sent.resolve(); return ok({}); });
  let edited: Promise<void> | undefined;
  let invalid: Promise<void> | undefined;
  const done = runTelegram(token, {
    ...options(controller), onReady: () => {}, onRetry: retry => retries.push(retry),
    onMessage(_message, send) {
      invalid = assert.rejects(send({ text: "invalid", keyboard: [[{ text: "Next", callback_data: "é".repeat(33) }]] }),
        sanitized("Invalid Telegram keyboard reply"));
      return menu;
    },
    onCallback(_query, send) {
      edited = assert.rejects(send(menu), sanitized("Telegram could not edit the keyboard reply"));
      return "Model status";
    },
  });
  await sent.promise;
  assert.ok(edited && invalid);
  await Promise.all([edited, invalid]);
  assert.deepEqual(retries, []);
  assert.deepEqual(calls.slice(5).map(call => [call.url.slice(call.url.lastIndexOf("/") + 1), call.body]), [
    ["sendMessage", menuBody],
    ["editMessageText", { ...menuBody, message_id: 7 }],
    ["sendMessage", { chat_id: user.id, text: "Model status", link_preview_options: { is_disabled: true } }],
  ]);
  controller.abort();
  await done;
});

test("typing is opt-in, delayed, refreshed in the originating chat, and canceled with the turn", { timeout: 1000 }, async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  t.mock.method(performance, "now", () => Date.now());
  const connection = new AbortController();
  t.after(() => connection.abort());
  const turn = new AbortController();
  const firstAction = Promise.withResolvers<Response>();
  const calls = mockFetch(t, ok(bot), ok([]), ok([
    update(1, { text: "instant" }), update(2, { text: "typing" }), update(3, { text: "unused" }),
  ]), waitForAbort, ok({}), () => firstAction.promise, waitForAbort);
  const actions = () => calls.filter(call => call.url === `${origin}/bot${token}/sendChatAction`);
  const results: TelegramTypingResult[] = [];
  const done = runTelegram(token, {
    ...options(connection), onReady: () => {},
    onTypingResult: status => results.push(status),
    onMessage(received, _send, startTyping) {
      if (received.text === "instant") {
        const instant = new AbortController();
        startTyping(instant.signal);
        instant.abort();
        return "instant";
      }
      if (received.text === "typing") {
        received.chatId++;
        startTyping(turn.signal);
        startTyping(turn.signal);
      }
    },
  });
  await flush();
  assert.equal(calls.filter(call => call.url.endsWith("/sendMessage")).length, 1);
  t.mock.timers.tick(499);
  await flush();
  assert.equal(actions().length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(actions().map(call => call.body), [{ chat_id: user.id, action: "typing" }]);

  assert.deepEqual(results, []);
  t.mock.timers.tick(1500);
  firstAction.resolve(ok(true));
  await flush();
  assert.deepEqual(results, ["accepted"]);
  t.mock.timers.tick(2499);
  await flush();
  assert.equal(actions().length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(actions().map(call => call.body), [
    { chat_id: user.id, action: "typing" }, { chat_id: user.id, action: "typing" },
  ]);
  turn.abort();
  assert.equal(actions()[1].init.signal?.aborted, true);
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(actions().length, 2);
  connection.abort();
  await done;
  assert.deepEqual(results, ["accepted"]);
});

for (const [ending, expected, response] of [
  ["Telegram rate limit", [429], fail(429, 200, { retry_after: 2 })],
  ["HTTP error with invalid JSON", [503], new Response(sensitive, { status: 503 })],
  ["HTTP error with a success body", [403], Response.json({ ok: true, result: true }, { status: 403 })],
  ["invalid JSON", ["unconfirmed"], new Response(sensitive)],
  ["non-true result", ["unconfirmed"], ok("true")],
  ["non-true ok flag", ["unconfirmed"], Response.json({ ok: "true", result: true })],
  ["out-of-range Telegram error code", ["unconfirmed"], fail(user.id, 200)],
  ["non-integer Telegram error code", ["unconfirmed"], fail(429.5, 200)],
  ["network failure", ["unconfirmed"], new Error(sensitive)],
  ["request timeout", ["unconfirmed"], undefined],
  ["transport exit", [], undefined],
] as const) {
  test(`typing stops on ${ending} without blocking replies or reporting retries`, { timeout: 1000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const connection = new AbortController();
    t.after(() => connection.abort());
    const deadline = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      if (ms !== 2000) return deadline(ms);
      const timer = new AbortController();
      setTimeout(() => timer.abort(), ms);
      return timer.signal;
    });
    const poll = Promise.withResolvers<Response>();
    const action = Promise.withResolvers<Response>();
    const sendReply = Promise.withResolvers<() => Promise<void>>();
    const retries: string[] = [];
    const results: TelegramTypingResult[] = [];
    const calls = mockFetch(t, ok(bot), ok([]), ok([update(1)]), () => poll.promise,
      response ? () => action.promise : waitForAbort, ok({}));
    const done = runTelegram(token, {
      ...options(connection), onReady: () => {}, onRetry: retry => retries.push(retry),
      onTypingResult: status => results.push(status),
      onMessage(_message, send, startTyping) {
        startTyping(new AbortController().signal);
        sendReply.resolve(() => send("result"));
      },
    });
    const reply = await sendReply.promise;
    t.mock.timers.tick(500);
    await flush();
    assert.equal(calls[4]?.url, `${origin}/bot${token}/sendChatAction`);
    const requestSignal = calls[4].init.signal!;
    await reply();
    assert.equal(requestSignal.aborted, false);
    assert.equal(calls[5]?.url, `${origin}/bot${token}/sendMessage`);
    assert.deepEqual(calls[5].body, { chat_id: user.id, text: "result", link_preview_options: { is_disabled: true } });

    if (response instanceof Error) action.reject(response);
    else if (response) action.resolve(response);
    if (ending === "request timeout") {
      t.mock.timers.tick(1999);
      assert.equal(requestSignal.aborted, false);
      t.mock.timers.tick(1);
      assert.equal(requestSignal.aborted, true);
    }
    if (ending === "transport exit") {
      poll.resolve(fail(409));
      await assert.rejects(done, sanitized("Telegram polling conflict"));
      assert.equal(requestSignal.aborted, true);
    }
    await flush();
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(calls.length, 6);
    assert.deepEqual(retries, []);
    assert.deepEqual(results, expected);
    if (ending !== "transport exit") {
      connection.abort();
      poll.resolve(ok([]));
      await done;
    }
  });
}

test("rejects malformed startup results and fatal HTTP/API failures without leaking their content", { timeout: 1000 }, async t => {
  for (const [responses, error] of [
    [[ok({ ...bot, is_bot: false })], "Invalid Telegram bot identity"],
    [[ok({ ...bot, id: 2 ** 53 })], "Invalid Telegram bot identity"],
    [[ok({ ...bot, username: sensitive })], "Invalid Telegram bot identity"],
    [[fail(401)], "Telegram rejected the bot token"],
    [[new Response(sensitive, { status: 404 })], "Telegram rejected the bot token"],
    [[ok(bot), fail(409, 200)], "Telegram polling conflict"],
    [[ok(bot), ok(sensitive)], "Invalid Telegram updates"],
  ] as const) {
    const calls = mockFetch(t, ...responses);
    try {
      await assert.rejects(runTelegram(token, options()), sanitized(error));
      assert.equal(calls.length, responses.length);
    } finally {
      t.mock.restoreAll();
    }
  }

  const calls = mockFetch(t);
  await assert.rejects(runTelegram(`${token}/../../`, options()), sanitized("Invalid Telegram bot token"));
  assert.equal(calls.length, 0);
});

test("a 429 honors retry_after and repeats the same offset before readiness", { timeout: 5000 }, async t => {
  const controller = new AbortController();
  const retries: string[] = [];
  const calls = mockFetch(t, ok(bot), fail(429, 429, { retry_after: 2 }), ok([]), () => {
    controller.abort();
    return ok([]);
  });
  const ready: number[] = [];
  await runTelegram(token, {
    ...options(controller),
    onRetry: text => retries.push(text),
    onReady: () => ready.push(calls.length),
  });
  assert.deepEqual(ready, [3]);
  assert.deepEqual(retries, ["Telegram rate limited; retrying"]);
  assert.ok(calls[2].time - calls[1].time >= 1950);
  assert.deepEqual(calls[2].body, calls[1].body);
  assert.deepEqual(calls[3].body, { offset: 0, timeout: 25, allowed_updates: ["message"] });
});

test("a timed-out poll body triggers a sanitized retry and abort cancels the backoff", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const deadlines: number[] = [];
  const retries: string[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    const deadline = new AbortController();
    if (ms === 35_000) queueMicrotask(() => deadline.abort(new Error(sensitive)));
    return deadline.signal;
  });
  const calls = mockFetch(t, ok(bot), ok([]), signal => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
    },
  })));
  await runTelegram(token, {
    ...options(controller), onReady: () => {},
    onRetry: text => {
      retries.push(text);
      setImmediate(() => controller.abort(new Error(sensitive)));
    },
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(deadlines, [10_000, 10_000, 35_000]);
  assert.deepEqual(retries, ["Telegram temporarily unavailable; retrying"]);
});

test("abort resolves both before startup and during an in-flight long poll", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const calls = mockFetch(t, ok(bot), ok([]), signal => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    setImmediate(() => controller.abort(new Error(sensitive)));
  }));
  const stopped = new AbortController();
  stopped.abort(new Error(sensitive));
  await runTelegram(token, options(stopped));
  assert.equal(calls.length, 0);
  await runTelegram(token, { ...options(controller), onReady: () => {} });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].init.signal?.aborted, true);
});

test("a slow reply does not block polling and can be canceled by a later command", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const turn = new AbortController();
  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const replies: string[] = [];
  let canceled = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/getMe")) return ok(bot);
    if (url.endsWith("/sendMessage")) {
      replies.push(body.text);
      if (body.text === "worker result") return new Promise((_resolve, reject) => {
        const signal = init.signal!;
        signal.addEventListener("abort", () => { canceled = true; reject(signal.reason); }, { once: true });
        started.resolve();
      });
      finished.resolve();
      return ok({});
    }
    if (body.offset === -1) return ok([]);
    if (body.offset === 0) return ok([update(1, { text: "prompt" })]);
    if (body.offset === 2) {
      await started.promise;
      return ok([update(2, { text: "/close" })]);
    }
    await finished.promise;
    controller.abort();
    return ok([]);
  });
  await runTelegram(token, {
    ...options(controller), onReady: () => {},
    onMessage(message, send) {
      if (message.text === "/close") {
        turn.abort();
        return "chiuso";
      }
      void send("worker result", turn.signal).catch(() => {});
    },
  });
  assert.equal(canceled, true);
  assert.deepEqual(replies, ["worker result", "chiuso"]);
});

test("queues multipart replies to their originating private chats, even from an async sender", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const turn = new AbortController();
  const started = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  const other = { ...user, id: user.id + 1 };
  const documents: { init: RequestInit; afterCancel: boolean }[] = [];
  const result = "Résultat\nhttps://example.invalid/still-just-text";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === `${origin}/bot${token}/sendDocument`) {
      documents.push({ init, afterCancel: turn.signal.aborted });
      if (documents.length === 1) return new Promise((_resolve, reject) => {
        const signal = init.signal!;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        started.resolve();
      });
      setImmediate(sent.resolve);
      return ok({});
    }
    if (url.endsWith("/getMe")) return ok(bot);
    const { offset } = JSON.parse(String(init.body));
    if (offset === -1) return ok([]);
    if (offset === 0) return ok([update(1)]);
    if (offset === 2) {
      await started.promise;
      return ok([update(2, { chat: { ...chat, id: other.id }, from: other, text: "next" })]);
    }
    await sent.promise;
    controller.abort();
    return ok([]);
  });
  const cancelReason = new DOMException("Canceled", "AbortError");
  let upload: Promise<unknown> | undefined;
  await runTelegram(token, {
    ...options(controller), onReady: () => {},
    onMessage(received, send) {
      if (received.text === "next") {
        setImmediate(() => turn.abort(cancelReason));
        return { filename: "next.txt", text: "next" };
      }
      received.chatId = other.id;
      const reply = { filename: "worker-reply.txt", text: result, chat_id: other.id, path: "/ignored", url: "https://example.invalid" };
      upload = Promise.resolve().then(() => send(reply, turn.signal)).catch((error: unknown) => error);
    },
  });
  assert.ok(upload);
  assert.equal(await upload, cancelReason);
  assert.deepEqual(documents.map(doc => doc.afterCancel), [false, true]);
  for (const [i, { init }] of documents.entries()) {
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("content-type"), null);
    assert.ok(init.body instanceof FormData);
    assert.deepEqual([...init.body.keys()], ["chat_id", "document"]);
    assert.equal(init.body.get("chat_id"), String(i === 0 ? user.id : other.id));
    const file = init.body.get("document");
    assert.ok(file instanceof File);
    assert.equal(file.name, i === 0 ? "worker-reply.txt" : "next.txt");
    assert.equal(file.type, "text/plain;charset=utf-8");
    assert.equal(await file.text(), i === 0 ? result : "next");
  }
});

test("rejects unsafe or oversized documents and bounds and sanitizes upload requests", { timeout: 1000 }, async t => {
  const controller = new AbortController();
  const finished = Promise.withResolvers<void>();
  const deadlines: number[] = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    return timeout(ms);
  });
  const calls = mockFetch(t, ok(bot), ok([]), ok([update(1)]), async () => {
    await finished.promise.finally(() => controller.abort());
    return ok([]);
  }, fail(403));
  await runTelegram(token, {
    ...options(controller), onReady: () => {},
    onMessage(_message, send) {
      void Promise.all([
        assert.rejects(send({ filename: "../private.txt", text: "" }), sanitized("Invalid Telegram document reply")),
        assert.rejects(send({ filename: "result.txt", text: "é".repeat(4 * 1024 * 1024) + "x" }),
          sanitized("Telegram document exceeds 8 MiB")),
        assert.rejects(send({ filename: "result.txt", text: "safe" }), sanitized("Telegram request forbidden")),
      ]).then(finished.resolve, finished.reject);
    },
  });
  await finished.promise;
  assert.deepEqual(calls.map(call => call.url.slice(call.url.lastIndexOf("/") + 1)),
    ["getMe", "getUpdates", "getUpdates", "getUpdates", "sendDocument"]);
  assert.deepEqual(deadlines, [10_000, 10_000, 35_000, 20_000, 35_000, 10_000]);
});

test("sanitizes consumer exceptions without retrying", { timeout: 1000 }, async t => {
  const calls = mockFetch(t, ok(bot), ok([]), ok([update(1)]));
  await assert.rejects(runTelegram(token, {
    ...options(), onReady: () => {}, onMessage: () => { throw new Error(sensitive); },
  }), sanitized("Telegram observer failed"));
  assert.equal(calls.length, 3);
});
