import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

const defaultBot = { token: "123456789:mock-token_not-real", id: 123456789, username: "observer_bot" };
const oldHome = process.env.HOME;
const uiKey = "pi-telegram";
let home: string;
let tokenPath: string;

before(async () => {
  home = await mkdtemp(join(tmpdir(), "pi-telegram-test-"));
  process.env.HOME = home;
  assert.equal(homedir(), home);
  tokenPath = join(home, ".config", "pi-telegram", "token");
  await mkdir(dirname(tokenPath), { recursive: true, mode: 0o700 });
  await writeFile(tokenPath, defaultBot.token, { mode: 0o600 });
});

after(async () => {
  if (oldHome === undefined) delete process.env.HOME;
  else process.env.HOME = oldHome;
  if (home) await rm(home, { recursive: true, force: true });
});

type CommandHandler = (args: string, ctx: object) => void | Promise<void>;
type EventHandler = (event: object, ctx: object) => unknown;

type MessageEntry = ReturnType<typeof entry>;
type OmittedEntry = { type: "context_edit"; targetId: string; replacement: null };
type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type Model = { provider: string; id: string; reasoning?: boolean; thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>> };

function getSupportedThinkingLevels(model: Model): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  return (["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const).filter(level => {
    const mapped = model.thinkingLevelMap?.[level];
    return mapped !== null && (level !== "xhigh" && level !== "max" || mapped !== undefined);
  });
}

async function mockPi(t: TestContext, history: (MessageEntry | OmittedEntry)[] = [], otherBranch: MessageEntry[] = [], cwd = "/work/example") {
  const liveUrl = new URL("../src/live.ts", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@earendil-works/pi-ai/models" && context.parentURL === liveUrl) {
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(`export ${getSupportedThinkingLevels}`)}` };
      }
      return next(specifier, context);
    },
  });
  const { default: activate } = await import("../index.ts").finally(() => hook.deregister());
  const commands = new Map<string, CommandHandler>();
  const events = new Map<string, EventHandler>();
  let editorText = "";
  const ui = {
    notify: t.mock.fn((_message: string, _level: string) => {}),
    setWidget: t.mock.fn((_key: string, _lines?: string[]) => {}),
    setStatus: t.mock.fn((_key: string, _value?: string) => {}),
    getEditorText: () => editorText,
    setEditorText: (text: string) => { editorText = text; },
  };
  let idle = true;
  let pendingMessages = false;
  let model: Model = { provider: "test", id: "model", reasoning: false };
  let thinking: ThinkingLevel = "off";
  const getThinkingLevel = () => thinking;
  const setThinkingLevel = t.mock.fn((level: ThinkingLevel) => {
    const levels = getSupportedThinkingLevels(model);
    thinking = levels.includes(level) ? level : levels[0];
  });
  const setActiveModel = (next: Model) => {
    model = next;
    const levels = getSupportedThinkingLevels(next);
    thinking = levels.includes("medium") ? "medium" : levels[0];
  };
  const models = [model];
  const scopedModels: { model: Model }[] = [];
  const getAvailable = t.mock.fn(() => models);
  const authorizeModel = t.mock.fn(async (_next: Model) => true);
  const setModel = t.mock.fn(async (next: Model) => {
    if (!await authorizeModel(next)) return false;
    setActiveModel(next);
    return true;
  });
  const branch = history.map((item, index) => ({ ...item, id: String(index) }));
  const offBranch = otherBranch.map((item, index) => ({ ...item, id: `other-${index}` }));
  const getBranch = t.mock.fn(() => branch);
  const getEntries = () => [...branch, ...offBranch];
  const getEntry = t.mock.fn((id: string) => getEntries().find(item => item.id === id));
  const getLeafId = () => branch.at(-1)?.id ?? null;
  const isIdle = t.mock.fn(() => idle);
  const mutatePi = t.mock.fn();
  const sendUserMessage = t.mock.fn((_text: string, _options: { expandPromptTemplates: boolean }) => {});
  const ctx = {
    mode: "tui", cwd, get model() { return model; }, ui, modelRegistry: { getAvailable }, scopedModels,
    isIdle, hasPendingMessages: () => pendingMessages, sessionManager: { getBranch, getEntries, getEntry, getLeafId }, abort: mutatePi, shutdown: mutatePi,
  };
  const emit = (type: string, fields: object = {}) => {
    const handler = events.get(type);
    assert.ok(handler, `Missing Pi event: ${type}`);
    return handler({ type, ...fields }, ctx);
  };
  activate({
    registerCommand: (name: string, { handler }: { handler: CommandHandler }) => commands.set(name, handler),
    on: (name: string, handler: EventHandler) => events.set(name, handler),
    sendUserMessage, sendMessage: mutatePi, appendEntry: mutatePi, setModel, getThinkingLevel, setThinkingLevel,
  } as unknown as Parameters<typeof activate>[0]);
  const shutdown = async () => { await emit("session_shutdown"); };
  t.after(shutdown);

  function command(name: string, args = "", mode = "tui") {
    const handler = commands.get(name);
    assert.ok(handler, `Missing local command: ${name}`);
    return handler(args, mode === ctx.mode ? ctx : { ...ctx, mode });
  }
  function persist(message: object) {
    const id = String(branch.length);
    branch.push({ ...entry(message), id });
    return id;
  }
  async function startTurn(prompt: string) {
    await emit("before_agent_start", { messageType: "user", prompt });
    idle = false;
    const message = { role: "user", content: [{ type: "text", text: prompt }] };
    await emit("message_start", { message });
    persist(message);
  }
  async function startTerminal(prompt: string) {
    await emit("input", { source: "interactive", text: prompt });
    await startTurn(prompt);
  }
  async function finishTurn(answer: string) {
    const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: answer }] };
    const messageEntryId = persist(message);
    await emit("turn_end", { turnIndex: 0, message, toolResults: [], messageEntryId });
    await emit("agent_settled", { aborted: false });
    idle = true;
    return messageEntryId;
  }
  return {
    command, shutdown, ui, getBranch, getEntry, startTurn, startTerminal, finishTurn, isIdle, mutatePi, sendUserMessage, emit,
    setIdle: (value: boolean) => { idle = value; }, setPendingMessages: (value: boolean) => { pendingMessages = value; },
    ctx, models, scopedModels, getAvailable, authorizeModel, setModel, setActiveModel, getThinkingLevel, setThinkingLevel,
  };
}

let updateId = 0;
function update(chatId: number, text: string, type = "private") {
  return {
    update_id: ++updateId,
    message: { chat: { id: chatId, type }, from: { id: chatId, is_bot: false }, text },
  };
}

function callback(chatId: number, messageId: number, data: string, userId = chatId, bot = defaultBot) {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `query-${updateId}`, from: { id: userId, is_bot: false }, data,
      message: { date: 1, message_id: messageId, chat: { id: chatId, type: "private" }, from: { id: bot.id, is_bot: true } },
    },
  };
}

type Poll = {
  signal: AbortSignal;
  deliver: (...updates: (ReturnType<typeof update> | ReturnType<typeof callback>)[]) => Promise<Poll>;
  fail: (status: number) => void;
};
const ok = (result: unknown) => Response.json({ ok: true, result });

type Reply = { chat_id: number; text: string };
type Button = { text: string; callback_data: string };
type MenuReply = Reply & { message_id: number; buttons: Button[]; edit: boolean };

function tap(menu: MenuReply | undefined, label: string, chat = menu?.chat_id, user = chat) {
  assert.ok(menu && chat);
  const button = menu.buttons.find(({ text }) => text === label);
  assert.ok(button, `Expected ${label} in ${menu.buttons.map(({ text }) => text).join(", ")}`);
  return callback(chat, menu.message_id, button.callback_data, user);
}
const owner = 101;
const outsider = 202;
const entry = (message: object) => ({ type: "message", message });
const modelTarget = { provider: "router", id: "vendor/new-model" };
const modelCommand = `/model ${modelTarget.provider}/${modelTarget.id}`;

type OnSend = (init: RequestInit, reply?: Reply) => Promise<Response> | undefined;

function fakeTelegram(t: TestContext, bot: typeof defaultBot, onSend?: OnSend) {
  const endpoint = `https://api.telegram.org/bot${bot.token}/`;
  const replies: Reply[] = [];
  const menus: MenuReply[] = [];
  const acknowledgements: string[] = [];
  let messageId = 0;
  const documents: RequestInit["body"][] = [];
  const chatActions: { payload: unknown; signal: AbortSignal }[] = [];
  let nextPoll = Promise.withResolvers<Poll>();
  async function request(url: string, init: RequestInit) {
    if (url === endpoint + "getMe") return ok({ id: bot.id, is_bot: true, username: bot.username });
    if (url === endpoint + "sendDocument") {
      documents.push(init.body);
      return onSend?.(init) ?? ok({});
    }
    const body = JSON.parse(String(init.body));
    if (url === endpoint + "sendMessage" || url === endpoint + "editMessageText") {
      const edit = url.endsWith("/editMessageText");
      const id = edit ? body.message_id : ++messageId;
      const reply = { chat_id: body.chat_id, text: body.text };
      const keyboard = body.reply_markup?.inline_keyboard as Button[][] | undefined;
      if (keyboard) menus.push({ ...reply, message_id: id, buttons: keyboard.flat(), edit });
      if (!edit) replies.push(reply);
      else assert.ok(menus.some(menu => !menu.edit && menu.message_id === id && menu.chat_id === body.chat_id));
      return onSend?.(init, reply) ?? ok({ message_id: id });
    }
    if (url === endpoint + "answerCallbackQuery") {
      acknowledgements.push(body.callback_query_id);
      return ok(true);
    }
    if (url === endpoint + "sendChatAction") {
      chatActions.push({ payload: body, signal: init.signal! });
      return ok(true);
    }
    if (url !== endpoint + "getUpdates") return new Response(null, { status: 409 });
    if (body.offset === -1) return ok([]);

    const signal = init.signal!;
    const wait = AbortSignal.any([signal, t.signal]);
    return new Promise<Response>((resolve, reject) => {
      const cancel = () => reject(wait.reason);
      if (wait.aborted) return cancel();
      wait.addEventListener("abort", cancel, { once: true });
      const current = nextPoll;
      nextPoll = Promise.withResolvers<Poll>();
      const respond = (response: Response) => {
        wait.removeEventListener("abort", cancel);
        resolve(response);
      };
      current.resolve({
        signal,
        async deliver(...updates) {
          respond(ok(updates));
          const next = await nextPoll.promise;
          await setImmediate();
          return next;
        },
        fail: status => respond(new Response(null, { status })),
      });
    });
  }
  return { endpoint, request, replies, menus, acknowledgements, documents, chatActions, nextPoll: () => nextPoll.promise };
}

function mockTelegram(t: TestContext, onSend?: OnSend) {
  const bot = fakeTelegram(t, defaultBot, onSend);
  return { ...bot, fetch: t.mock.method(globalThis, "fetch", bot.request) };
}

function pairing(ui: Awaited<ReturnType<typeof mockPi>>["ui"], replies: Reply[], bot = defaultBot) {
  const widget = () => ui.setWidget.mock.calls.at(-1)?.arguments[1];
  const pairCommand = () => {
    const lines = widget();
    assert.equal(lines?.[0], `Telegram: apri @${bot.username} e invia in privato`);
    const pair = lines?.[1].match(/^(\/pair [23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}) \(entro 5 minuti\)$/)?.[1];
    assert.ok(pair, "No pairing code shown in the local widget");
    return pair;
  };
  const assertCleared = () => {
    assert.deepEqual(ui.setWidget.mock.calls.at(-1)?.arguments, [uiKey, undefined]);
    assert.deepEqual(ui.setStatus.mock.calls.at(-1)?.arguments, [uiKey, undefined]);
  };
  async function requestPair(poll: Poll, pair: string, chat = owner) {
    const start = replies.length;
    const code = pair.slice("/pair ".length);
    const next = await poll.deliver(update(chat, `  /pair  ${code.toLowerCase()}  `));
    assert.equal(replies.length, start + 1);
    const { chat_id, text } = replies[start];
    assert.equal(chat_id, chat);
    const verifier = text.match(/^Per confermare, digita nel terminale Pi: \/telegram-approve ([1-9][0-9]{5})\nPoi invia \/status qui\.$/)?.[1];
    assert.ok(verifier, "Expected the bot's local approval instructions");
    assert.ok(!text.includes(code));
    const pending = widget()?.join("\n");
    assert.ok(pending, "Expected a pending approval message in the local widget");
    assert.ok(!pending.includes(code) && !pending.includes(verifier) && !pending.includes(bot.token));
    return { poll: next, verifier };
  }
  return { widget, pairCommand, assertCleared, requestPair };
}

test("Telegram is opt-in and read-only, with session-local pairing and cancellable polling", { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fetch, replies, documents, chatActions, nextPoll } = mockTelegram(t);
  const { command, shutdown, ui, getBranch, isIdle, mutatePi, sendUserMessage, setIdle, startTerminal, finishTurn, getAvailable, setModel } = await mockPi(t, [
    entry({ role: "assistant", stopReason: "stop", content: [
      { type: "thinking", thinking: "private reasoning" }, { type: "text", text: "Visible answer" },
      { type: "toolCall", name: "read", arguments: { path: "private arguments" } },
      { type: "text", text: "Second line" },
    ] }),
    entry({ role: "toolResult", content: [{ type: "text", text: "private tool output" }] }),
    entry({ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "partial answer" }] }),
  ]);
  const { widget, pairCommand, assertCleared, requestPair } = pairing(ui, replies);

  await command("telegram-on", "", "rpc");
  await command("telegram-on", "unexpected argument");
  await setImmediate();
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(ui.setWidget.mock.callCount(), 0);

  const firstPoll = nextPoll();
  await command("telegram-on", "last");
  let poll = await firstPoll;
  const pair = pairCommand();
  poll = await poll.deliver(update(owner, `${pair} extra`), update(owner, "/status"), update(owner, "/last"));
  assert.deepEqual(replies, []);
  assert.equal(isIdle.mock.callCount(), 0);
  assert.equal(getBranch.mock.callCount(), 0);

  const pending = await requestPair(poll, pair);
  await command("telegram-approve", pair.slice("/pair ".length));
  await command("telegram-approve", `${pending.verifier} extra`);
  await command("telegram-approve", pending.verifier, "rpc");
  poll = await pending.poll.deliver(update(owner, `/telegram-approve ${pending.verifier}`),
    update(owner, "/status"), update(owner, "/last"));
  assert.equal(replies.length, 1);
  assert.equal(isIdle.mock.callCount(), 0);
  assert.equal(getBranch.mock.callCount(), 0);

  setIdle(false);
  await command("telegram-approve", `  ${pending.verifier}  `);
  setIdle(true);
  assert.equal(widget(), undefined);
  assert.deepEqual(ui.setStatus.mock.calls.at(-1)?.arguments, [uiKey, "Telegram @observer_bot: sola lettura"]);

  poll = await poll.deliver(update(outsider, "/status"), update(outsider, "/last"),
    update(owner, "/history"), update(owner, "/stop"), update(owner, "run this prompt"),
    update(owner, "/model"), update(owner, modelCommand));
  assert.equal(replies.length, 1);
  assert.deepEqual(documents, []);
  assert.equal(isIdle.mock.callCount(), 0);
  assert.equal(getBranch.mock.callCount(), 0);
  assert.equal(mutatePi.mock.callCount(), 0);
  assert.equal(sendUserMessage.mock.callCount(), 0);

  poll = await poll.deliver(update(owner, "/status"), update(owner, "/last"));
  assert.deepEqual(replies.slice(1), [
    { chat_id: owner, text: "Progetto: example\nModello: test/model\nStato: libero" },
    { chat_id: owner, text: "Visible answer\nSecond line" },
  ]);
  assert.equal(getBranch.mock.callCount(), 1);
  setIdle(false);
  poll = await poll.deliver(update(owner, "/last"));
  assert.deepEqual(replies.slice(3), [{ chat_id: owner, text: "Pi è occupato. Riprova quando ha finito." }]);
  assert.equal(getBranch.mock.callCount(), 1);
  setIdle(true);
  await startTerminal("Terminal prompt in last mode");
  await finishTurn("Answer in last mode");
  await setImmediate();
  assert.equal(replies.length, 4);
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(chatActions, [], "read-only updates must not send chat actions");

  assert.equal(poll.signal.aborted, false);
  await command("telegram-off");
  assert.equal(poll.signal.aborted, true);
  assertCleared();

  const reconnectedPoll = nextPoll();
  await command("telegram-on", "status");
  poll = await reconnectedPoll;
  const newPair = pairCommand();
  assert.notEqual(newPair, pair);
  poll = await poll.deliver(update(owner, pair), update(owner, "/status"), update(owner, "/last"));
  assert.equal(replies.length, 4);
  assert.ok(widget());

  const reconnected = await requestPair(poll, newPair);
  await command("telegram-approve", reconnected.verifier);
  await startTerminal("Terminal prompt in status mode");
  await finishTurn("Answer in status mode");
  poll = await reconnected.poll.deliver(update(owner, "/status"), update(owner, "/last"),
    update(owner, "/history"), update(owner, "/stop"), update(owner, "run this prompt"),
    update(owner, "/model"), update(owner, modelCommand));
  assert.equal(getAvailable.mock.callCount(), 0);
  assert.equal(setModel.mock.callCount(), 0);
  assert.deepEqual(replies.slice(5), [
    { chat_id: owner, text: "Progetto: example\nModello: test/model\nStato: libero" },
    { chat_id: owner, text: "La condivisione delle risposte non è attiva." },
  ]);
  assert.equal(getBranch.mock.callCount(), 1);
  assert.equal(mutatePi.mock.callCount(), 0);
  assert.equal(sendUserMessage.mock.callCount(), 0);
  assert.deepEqual(documents, []);
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(chatActions, [], "status-only updates must not send chat actions");

  assert.equal(poll.signal.aborted, false);
  await shutdown();
  assert.equal(poll.signal.aborted, true);
  assertCleared();

  const fetchCalls = fetch.mock.callCount();
  const widgetCalls = ui.setWidget.mock.callCount();
  await command("telegram-on", "status");
  await setImmediate();
  assert.equal(fetch.mock.callCount(), fetchCalls);
  assert.equal(ui.setWidget.mock.callCount(), widgetCalls);
});

test("Telegram chat and mirror require local approval and deliver only to the paired chat", { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fetch, replies, documents, chatActions, nextPoll } = mockTelegram(t);
  const { command, shutdown, ui, getBranch, getEntry, startTurn, startTerminal, finishTurn, isIdle, mutatePi, sendUserMessage, emit } = await mockPi(t, [
    entry({ role: "user", content: "Earlier question" }),
    entry({ role: "assistant", content: [
      { type: "thinking", thinking: "private reasoning" },
      { type: "text", text: "Earlier answer" },
      { type: "toolCall", name: "read", arguments: { path: "private arguments" } },
    ] }),
    entry({ role: "toolResult", content: [{ type: "text", text: "private tool output" }] }),
    entry({ role: "user", content: "Omitted question" }),
    { type: "context_edit", targetId: "3", replacement: null },
  ], [entry({ role: "user", content: "Question on another branch" })]);
  const { widget, pairCommand, assertCleared, requestPair } = pairing(ui, replies);
  const probes = (chat: number) => [update(chat, "not approved"), update(chat, "/history"), update(chat, "/stop")];
  const assertBlocked = (replyCount: number, idleChecks = 0) => {
    assert.equal(replies.length, replyCount);
    assert.deepEqual(documents, []);
    assert.equal(getBranch.mock.callCount(), 0);
    assert.equal(isIdle.mock.callCount(), idleChecks);
    assert.equal(mutatePi.mock.callCount(), 0);
    assert.equal(sendUserMessage.mock.callCount(), 0);
  };

  const firstPoll = nextPoll();
  await command("telegram-on");
  let poll = await firstPoll;
  const pair = pairCommand();
  const wrongPair = pair.slice(0, -1) + (pair.endsWith("2") ? "3" : "2");
  poll = await poll.deliver(update(owner, wrongPair), ...probes(owner), ...probes(outsider));
  assertBlocked(0);

  const pending = await requestPair(poll, pair);
  poll = await pending.poll.deliver(update(owner, `/telegram-approve ${pending.verifier}`), ...probes(owner), ...probes(outsider));
  assertBlocked(1);
  const pendingWidget = widget();
  await command("telegram-approve", pending.verifier === "100000" ? "100001" : "100000");
  assert.deepEqual(ui.notify.mock.calls.at(-1)?.arguments, ["Conferma Telegram non valida o scaduta.", "warning"]);
  assert.deepEqual(widget(), pendingWidget);
  const wrongCodeIdleChecks = isIdle.mock.callCount();
  poll = await poll.deliver(...probes(owner), ...probes(outsider));
  assertBlocked(1, wrongCodeIdleChecks);

  await startTerminal("Question before approval");
  await command("telegram-approve", pending.verifier);
  assert.deepEqual(ui.notify.mock.calls.at(-1)?.arguments, ["Aspetta che Pi sia libero e ripeti la conferma Telegram.", "warning"]);
  assert.deepEqual(widget(), pendingWidget);
  const busyIdleChecks = isIdle.mock.callCount();
  poll = await poll.deliver(...probes(owner), ...probes(outsider));
  assertBlocked(1, busyIdleChecks);
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(chatActions, [], "unapproved updates must not send chat actions");

  await finishTurn("Answer before approval");
  await setImmediate();
  assertBlocked(1, busyIdleChecks);

  await command("telegram-approve", pending.verifier);
  assert.equal(widget(), undefined);
  assert.deepEqual(ui.setStatus.mock.calls.at(-1)?.arguments, [uiKey, "Telegram @observer_bot: chat completa + specchio"]);
  await setImmediate();
  assert.equal(replies.length, 1, "approval must not send unsolicited history");
  assert.deepEqual(documents, []);
  assert.equal(getBranch.mock.callCount(), 0);

  await command("telegram-approve", pending.verifier);
  const idleChecks = isIdle.mock.callCount();
  poll = await poll.deliver(...probes(outsider), update(owner, "/history", "group"));
  assertBlocked(1, idleChecks);

  poll = await poll.deliver(update(owner, "/history"));
  const snapshot = [
    "Utente:\nEarlier question", "Pi:\nEarlier answer",
    "Utente:\nQuestion before approval", "Pi:\nAnswer before approval",
  ].join("\n\n");
  assert.deepEqual(replies.slice(1), [{ chat_id: owner, text: `Cronologia Pi (1/1)\n\n${snapshot}` }]);
  assert.deepEqual(documents, []);
  assert.equal(getBranch.mock.callCount(), 1);

  await startTerminal("New terminal question");
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(chatActions, [], "history and mirrored turns must not send chat actions");
  await finishTurn("New terminal answer");
  await setImmediate();
  const mirrored = { chat_id: owner, text: "Terminale:\nNew terminal question\n\nPi:\nNew terminal answer" };
  assert.deepEqual(replies.slice(2), [mirrored]);
  assert.deepEqual(documents, []);

  const prompt = "  Keep /template literal\nSecond line  \n";
  const answer = "An ordinary answer";
  const started = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<void>();
  const turn = Promise.withResolvers<string>();
  sendUserMessage.mock.mockImplementation(wire => {
    turn.resolve((async () => {
      assert.match(wire, /^\u2063pi-telegram:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n/);
      assert.equal(wire.slice(wire.indexOf("\n") + 1), prompt);
      const input = await emit("input", { source: "extension", text: wire }) as { action: string; text: string } | undefined;
      assert.equal(input?.action, "transform");
      assert.equal(input.text, prompt);
      await startTurn(input.text);
      started.resolve();

      await complete.promise;
      return finishTurn(answer);
    })());
  });
  try {
    [poll] = await Promise.all([poll.deliver(update(owner, prompt)), Promise.race([started.promise, turn.promise])]);
    assert.deepEqual(sendUserMessage.mock.calls.map(call => call.arguments[1]), [{ expandPromptTemplates: false }]);

    const readsBeforeAnswer = getBranch.mock.callCount();
    poll = await poll.deliver(update(outsider, "/stop"), update(outsider, "/history"));
    assert.equal(mutatePi.mock.callCount(), 0);
    assert.equal(getBranch.mock.callCount(), readsBeforeAnswer);
    assert.deepEqual(replies.slice(2), [mirrored]);
    assert.deepEqual(documents, []);
    assert.deepEqual(chatActions, []);
    t.mock.timers.tick(500);
    await setImmediate();
    assert.deepEqual(chatActions.map(({ payload }) => payload), [{ chat_id: owner, action: "typing" }]);
    assert.deepEqual(ui.notify.mock.calls.at(-1)?.arguments, ["Telegram ha accettato l’indicatore «sta scrivendo…».", "info"]);
    assert.equal(chatActions[0].signal.aborted, false);
  } finally {
    complete.resolve();
  }
  const messageEntryId = await turn.promise;
  assert.equal(chatActions[0].signal.aborted, true);

  const branchReads = getBranch.mock.callCount();
  poll = await poll.deliver(update(owner, "/history"), update(outsider, "/history"));
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(chatActions.length, 1, "commands must not send chat actions");
  assert.ok(getEntry.mock.calls.some(call => call.arguments[0] === messageEntryId));
  const updatedHistory = [
    snapshot, "Utente:\nNew terminal question", "Pi:\nNew terminal answer",
    `Utente:\n${prompt}`, `Pi:\n${answer}`,
  ].join("\n\n");
  assert.deepEqual(replies.slice(2), [
    mirrored, { chat_id: owner, text: answer },
    { chat_id: owner, text: `Cronologia Pi (1/1)\n\n${updatedHistory}` },
  ]);
  assert.equal(getBranch.mock.callCount(), branchReads + 1);
  assert.deepEqual(documents, []);

  await startTerminal("Question before turning Telegram off");
  assert.equal(poll.signal.aborted, false);
  const callsBeforeOff = fetch.mock.callCount();
  await command("telegram-off");
  assert.equal(poll.signal.aborted, true);
  assertCleared();
  await finishTurn("Answer after turning Telegram off");
  await setImmediate();
  assert.equal(fetch.mock.callCount(), callsBeforeOff);

  const restarted = nextPoll();
  await command("telegram-on");
  const pairedAgain = await requestPair(await restarted, pairCommand());
  const repliesBeforeApproval = replies.length;
  const readsBeforeApproval = getBranch.mock.callCount();
  const preflight = "Submitted before approval, started after";
  await emit("input", { source: "interactive", text: preflight });
  await command("telegram-approve", pairedAgain.verifier);
  await setImmediate();
  assert.equal(replies.length, repliesBeforeApproval, "re-approval must not send unsolicited history");
  assert.equal(getBranch.mock.callCount(), readsBeforeApproval);

  poll = await pairedAgain.poll.deliver(update(owner, "/history"));
  const restartedHistory = [
    updatedHistory, "Utente:\nQuestion before turning Telegram off", "Pi:\nAnswer after turning Telegram off",
  ].join("\n\n");
  assert.equal(getBranch.mock.callCount(), readsBeforeApproval + 1);
  await startTurn(preflight);
  await finishTurn("Answer to preapproval input");
  await startTerminal("Question after reconnecting");
  await finishTurn("Answer after reconnecting");
  await setImmediate();
  assert.deepEqual(replies.slice(repliesBeforeApproval), [
    { chat_id: owner, text: `Cronologia Pi (1/1)\n\n${restartedHistory}` },
    { chat_id: owner, text: "Terminale:\nQuestion after reconnecting\n\nPi:\nAnswer after reconnecting" },
  ]);
  assert.deepEqual(documents, []);

  await startTerminal("Question before shutdown");
  assert.equal(poll.signal.aborted, false);
  const fetchCalls = fetch.mock.callCount();
  await shutdown();
  assert.equal(poll.signal.aborted, true);
  assertCleared();
  await finishTurn("Answer after shutdown");
  await command("telegram-on");
  await setImmediate();
  assert.equal(fetch.mock.callCount(), fetchCalls);
});

test("/model lists scoped available IDs and switches the next live prompt without exposing auth errors", { timeout: 3000 }, async t => {
  const { replies, menus, documents, nextPoll } = mockTelegram(t);
  const { command, ui, ctx, models, scopedModels, getAvailable, authorizeModel, setModel, sendUserMessage } = await mockPi(t);
  const outOfScope = { provider: "other", id: "outside" };
  models.push(modelTarget, outOfScope, { provider: "router/vendor", id: "new-model" });
  scopedModels.push({ model: { ...modelTarget } }, { model: { provider: "test", id: "unavailable" } });
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  let poll = await pair.poll.deliver(update(owner, "/model"), update(owner, modelCommand));
  assert.equal(replies.length, 1);
  await command("telegram-approve", pair.verifier);
  poll = await poll.deliver(update(outsider, "/model"), update(outsider, modelCommand), update(owner, modelCommand, "group"));
  assert.equal(replies.length, 1);
  assert.equal(getAvailable.mock.callCount(), 0);
  assert.equal(setModel.mock.callCount(), 0);

  poll = await poll.deliver(update(owner, "/help"), update(owner, "/model"), update(owner, "/model other/outside"),
    update(owner, "/model test/unavailable"), update(owner, "/model Router/vendor/new-model"),
    update(owner, "/model private-untrusted-input"));
  assert.match(replies[1].text, /\/model \[provider\/id\]/);
  assert.equal(replies[2].text, "Modello attivo: test/model\nRagionamento: off\n\nScegli un provider\nPagina 1/1\nUso: /model <provider/id>");
  assert.deepEqual(menus[0].buttons.map(({ text }) => text), ["router"]);
  const unavailable = "Modello non disponibile. Consulta /model.\nUso: /model <provider/id>";
  assert.deepEqual(replies.slice(3).map(reply => reply.text), Array(4).fill(unavailable));
  assert.equal(setModel.mock.callCount(), 0);
  assert.deepEqual(documents, []);

  authorizeModel.mock.mockImplementationOnce(async () => false);
  authorizeModel.mock.mockImplementationOnce(async () => { throw new Error("private provider credential"); }, 1);
  const failed = "Non è stato possibile cambiare il modello di Pi.";
  poll = await poll.deliver(update(owner, modelCommand));
  assert.deepEqual(replies.at(-1), { chat_id: owner, text: failed });
  poll = await poll.deliver(update(owner, modelCommand));
  assert.deepEqual(replies.at(-1), { chat_id: owner, text: failed });
  assert.equal(ctx.model.id, "model");

  poll = await poll.deliver(update(owner, `  ${modelCommand}  `));
  assert.equal(setModel.mock.calls[2].arguments[0], modelTarget, "pass the registry model, not the scope copy");
  assert.deepEqual(replies.at(-1), { chat_id: owner, text: "Modello della sessione: router/vendor/new-model." });
  assert.deepEqual(ui.notify.mock.calls.at(-1)?.arguments, ["Modello della sessione cambiato da Telegram.", "info"]);
  poll = await poll.deliver(update(owner, "/status"), update(owner, modelCommand));
  assert.match(replies.at(-2)?.text ?? "", /Modello: router\/vendor\/new-model/);
  assert.equal(replies.at(-1)?.text, "Il modello richiesto è già attivo.");
  assert.equal(setModel.mock.callCount(), 3);
  assert.equal(sendUserMessage.mock.callCount(), 0);

  let promptModel: Model | undefined;
  sendUserMessage.mock.mockImplementation(() => { promptModel = ctx.model; });
  await poll.deliver(update(owner, "Next live prompt"));
  assert.equal(sendUserMessage.mock.callCount(), 1);
  assert.equal(promptModel, modelTarget);
});

test("/model paginates large catalogues and never offers ambiguous IDs", { timeout: 3000 }, async t => {
  const { replies, menus, documents, nextPoll } = mockTelegram(t);
  const { command, ui, models, setModel } = await mockPi(t);
  const { pairCommand, requestPair } = pairing(ui, replies);
  models.push({ provider: "ambiguous", id: "provider/model" }, { provider: "ambiguous/provider", id: "model" });
  for (let i = 0; i < 200; i++) models.push({ provider: "catalogue", id: `model-${String(i).padStart(3, "0")}` });
  for (let i = 0; i < 8; i++) models.push({ provider: `custom-${i}`, id: "model" });
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = await pair.poll.deliver(update(owner, "/model ambiguous/provider/model"), update(owner, "/model"));
  assert.match(replies[1].text, /^Modello non disponibile/);
  const root = menus.at(-1)!;
  assert.equal(root.edit, false);
  assert.ok(root.buttons.every(({ text }) => !text.includes("ambiguous")));
  poll = await poll.deliver(tap(root, "Successiva ›"));
  let last = menus.at(-1)!;
  assert.match(last.text, /Pagina 2\/2/);
  assert.deepEqual(last.buttons.map(({ text }) => text), ["custom-7", "✓ test", "‹ Precedente", "🧠 Thinking"]);
  poll = await poll.deliver(tap(last, "‹ Precedente"));
  poll = await poll.deliver(tap(menus.at(-1), "catalogue"));
  last = menus.at(-1)!;
  assert.match(last.text, /Pagina 1\/25/);
  assert.equal(last.buttons[0].text, "model-000");
  poll = await poll.deliver(tap(last, "Successiva ›"));
  last = menus.at(-1)!;
  assert.match(last.text, /Pagina 2\/25/);
  assert.equal(last.buttons[0].text, "model-008");
  poll = await poll.deliver(tap(last, "model-008"));
  assert.equal(setModel.mock.calls[0].arguments[0].id, "model-008");
  poll = await poll.deliver(tap(menus.at(-1), "‹ Modelli"));
  last = menus.at(-1)!;
  assert.match(last.text, /Pagina 2\/25/);
  assert.equal(last.buttons[0].text, "✓ model-008");
  await poll.deliver(tap(last, "‹ Precedente"));
  assert.equal(menus.at(-1)?.buttons[0].text, "model-000");
  assert.ok(menus.slice(1).every(menu => menu.edit && menu.message_id === root.message_id));
  assert.deepEqual(documents, []);
});

test("approved owner navigates providers, selects a model and applies its supported thinking levels", { timeout: 3000 }, async t => {
  const { replies, menus, acknowledgements, nextPoll } = mockTelegram(t);
  const { command, ui, ctx, models, getAvailable, setModel, getThinkingLevel, setThinkingLevel, sendUserMessage, mutatePi } = await mockPi(t);
  const upgraded: Model = { ...modelTarget, reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "extra", max: "maximum" } };
  models.push(upgraded);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  const unapproved = callback(owner, 1, "unapproved-token");
  let poll = await pair.poll.deliver(unapproved, update(owner, "/thinking"));
  assert.deepEqual(acknowledgements, [unapproved.callback_query.id]);
  assert.equal(getAvailable.mock.callCount(), 0);
  assert.equal(replies.length, 1);
  await command("telegram-approve", pair.verifier);

  poll = await poll.deliver(update(owner, "/model"));
  const root = menus.at(-1)!;
  assert.match(root.text, /Modello attivo: test\/model\nRagionamento: off/);
  assert.deepEqual(root.buttons.map(({ text }) => text), ["router", "✓ test", "🧠 Thinking"]);
  const calls = getAvailable.mock.callCount();
  const wrongChat = tap(root, "router", outsider);
  const wrongUser = tap(root, "router", owner, outsider);
  poll = await poll.deliver(wrongChat, wrongUser);
  assert.equal(getAvailable.mock.callCount(), calls, "neither a different paired identity nor forged owner query reaches live");
  assert.deepEqual(acknowledgements, [unapproved.callback_query.id, wrongChat.callback_query.id]);
  assert.equal(menus.length, 1);
  assert.equal(replies.length, 2);

  poll = await poll.deliver(tap(root, "🧠 Thinking"));
  assert.deepEqual(menus.at(-1)?.buttons.map(({ text }) => text), ["✓ off", "‹ Provider"]);
  poll = await poll.deliver(tap(menus.at(-1), "‹ Provider"));
  poll = await poll.deliver(tap(menus.at(-1), "router"));
  poll = await poll.deliver(tap(menus.at(-1), "vendor/new-model"));
  assert.equal(ctx.model, upgraded);
  assert.equal(setModel.mock.callCount(), 1);
  let last = menus.at(-1)!;
  assert.match(last.text, /Modello attivo: router\/vendor\/new-model\nRagionamento: medium/);
  assert.deepEqual(last.buttons.map(({ text }) => text), ["off", "low", "✓ medium", "high", "xhigh", "max", "‹ Modelli"]);
  poll = await poll.deliver(tap(last, "xhigh"));
  last = menus.at(-1)!;
  assert.equal(getThinkingLevel(), "xhigh");
  assert.ok(last.buttons.some(({ text }) => text === "✓ xhigh"));
  poll = await poll.deliver(tap(last, "‹ Modelli"));
  assert.equal(menus.at(-1)?.buttons[0].text, "✓ vendor/new-model");
  poll = await poll.deliver(tap(menus.at(-1), "‹ Provider"));
  assert.equal(menus.at(-1)?.buttons[0].text, "✓ router");
  poll = await poll.deliver(tap(menus.at(-1), "test"));
  poll = await poll.deliver(tap(menus.at(-1), "model"));
  assert.equal(getThinkingLevel(), "off");
  assert.deepEqual(menus.at(-1)?.buttons.map(({ text }) => text), ["✓ off", "‹ Modelli"]);
  assert.ok(menus.slice(1).every(menu => menu.edit && menu.message_id === root.message_id));

  poll = await poll.deliver(update(owner, "/thinking"));
  last = menus.at(-1)!;
  assert.equal(last.edit, false);
  assert.notEqual(last.message_id, root.message_id);
  assert.deepEqual(last.buttons.map(({ text }) => text), ["✓ off", "‹ Provider"]);
  await poll.deliver(tap(last, "✓ off"));
  assert.deepEqual(setThinkingLevel.mock.calls.map(call => call.arguments), [["xhigh"]]);
  const tokens = menus.flatMap(({ buttons }) => buttons.map(({ callback_data }) => callback_data));
  assert.equal(new Set(tokens).size, tokens.length);
  assert.ok(tokens.every(token => Buffer.byteLength(token) <= 64 && /^[a-f0-9-]{36}$/.test(token)));
  assert.equal(sendUserMessage.mock.callCount(), 0);
  assert.equal(mutatePi.mock.callCount(), 0);
  assert.equal(ctx.sessionManager.getBranch().length, 0);
});

test("menu actions recheck live scope, model and capabilities, and reject replaced, expired or reset menus", { timeout: 3000 }, async t => {
  const { replies, menus, nextPoll } = mockTelegram(t);
  const { command, ui, models, scopedModels, setModel, setActiveModel, setPendingMessages, setThinkingLevel, emit } = await mockPi(t);
  const initial = models[0];
  const upgraded: Model = { ...modelTarget, reasoning: true, thinkingLevelMap: { xhigh: "extra" } };
  models.push(upgraded);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = pair.poll;
  const latest = () => menus.at(-1)!;
  const stale = () => assert.equal(replies.at(-1)?.text, "Menu non più valido. Usa /model o /thinking.");
  async function press(label: string, menu = latest()) { poll = await poll.deliver(tap(menu, label)); }
  async function open(command: string) { poll = await poll.deliver(update(owner, command)); }

  await open("/model");
  await press("router");
  scopedModels.push({ model: initial });
  await press("vendor/new-model");
  stale();
  scopedModels.length = 0;
  await open("/model");
  await press("router");
  models.pop();
  await press("vendor/new-model");
  stale();
  assert.equal(setModel.mock.callCount(), 0);
  models.push(upgraded);

  setActiveModel(upgraded);
  await open("/thinking");
  const original = latest();
  await open("/thinking");
  await press("xhigh", original);
  stale();
  setPendingMessages(true);
  await press("xhigh");
  assert.equal(replies.at(-1)?.text, "Pi è occupato. Riprova quando ha finito.");
  setPendingMessages(false);
  setActiveModel(initial);
  await press("xhigh");
  stale();

  setActiveModel(upgraded);
  await open("/thinking");
  models[1] = { ...upgraded, thinkingLevelMap: { xhigh: null } };
  await press("xhigh");
  stale();
  assert.equal(setThinkingLevel.mock.callCount(), 0);
  models[1] = upgraded;

  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  await open("/thinking");
  now += 5 * 60_000;
  await press("xhigh");
  stale();
  await open("/thinking");
  emit("session_tree");
  await press("xhigh");
  stale();
  assert.equal(setThinkingLevel.mock.callCount(), 0);
});

test("slash-prefixed terminal preflight blocks both Telegram settings mutations without mirroring", { timeout: 3000 }, async t => {
  const { replies, menus, nextPoll } = mockTelegram(t);
  const { command, ui, models, setActiveModel, setModel, setThinkingLevel, emit, startTurn, finishTurn } = await mockPi(t);
  const reasoning = { ...modelTarget, reasoning: true };
  models.push(reasoning);
  setActiveModel(reasoning);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = await pair.poll.deliver(update(owner, "/thinking"));
  const thinking = menus.at(-1)!;
  const busy = { chat_id: owner, text: "Pi è occupato. Riprova quando ha finito." };
  const before = replies.length;

  emit("input", { source: "interactive", text: "/skill:example" });
  poll = await poll.deliver(update(owner, "/model test/model"), tap(thinking, "high"));
  assert.deepEqual(replies.slice(before), [busy, busy]);
  assert.equal(setModel.mock.callCount(), 0);
  assert.equal(setThinkingLevel.mock.callCount(), 0);

  await startTurn("Expanded skill prompt");
  await finishTurn("Skill answer");
  await setImmediate();
  assert.equal(replies.length, before + 2, "the skill prompt is not eligible for mirroring");
  poll = await poll.deliver(tap(thinking, "high"));
  assert.equal(setThinkingLevel.mock.callCount(), 1, "the guard clears after the run");

  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  emit("input", { source: "interactive", text: "/custom-prompt" });
  now += 24_999;
  poll = await poll.deliver(update(owner, "/model test/model"));
  assert.deepEqual(replies.at(-1), busy);
  now++;
  await poll.deliver(update(owner, "/model test/model"));
  assert.equal(setModel.mock.callCount(), 1, "unstarted preflight stops blocking after 25 seconds");
});

test("an asynchronous selection blocks new menus and drops replies after revocation", { timeout: 3000 }, async t => {
  const { replies, menus, acknowledgements, nextPoll } = mockTelegram(t);
  const { command, ui, ctx, models, authorizeModel, getAvailable, setModel, setThinkingLevel } = await mockPi(t);
  models.push(modelTarget);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = await pair.poll.deliver(update(owner, "/model"));
  poll = await poll.deliver(tap(menus.at(-1), "router"));
  authorizeModel.mock.mockImplementationOnce(async () => { throw new Error("private provider credential"); });
  poll = await poll.deliver(tap(menus.at(-1), "vendor/new-model"));
  assert.deepEqual(replies.at(-1), { chat_id: owner, text: "Non è stato possibile cambiare il modello di Pi." });

  poll = await poll.deliver(update(owner, "/model"));
  poll = await poll.deliver(tap(menus.at(-1), "router"));
  const auth = Promise.withResolvers<boolean>();
  authorizeModel.mock.mockImplementationOnce(() => auth.promise);
  const selecting = menus.at(-1)!;
  poll = await poll.deliver(tap(selecting, "vendor/new-model"));
  const before = replies.length;
  poll = await poll.deliver(update(owner, "/model"), update(owner, "/thinking"), update(owner, "/model test/model"));
  const busy = { chat_id: owner, text: "Pi è occupato. Riprova quando ha finito." };
  assert.deepEqual(replies.slice(before), [busy, busy, busy]);
  assert.equal(menus.at(-1), selecting);
  assert.equal(setModel.mock.callCount(), 2);
  auth.resolve(true);
  await setImmediate();
  assert.equal(ctx.model, modelTarget);
  assert.equal(replies.length, before + 3);
  const applied = menus.at(-1)!;
  assert.equal(applied.edit, true);
  assert.equal(applied.message_id, selecting.message_id);
  assert.match(applied.text, /Modello attivo: router\/vendor\/new-model/);
  poll = await poll.deliver(tap(applied, "‹ Modelli"));
  poll = await poll.deliver(tap(menus.at(-1), "‹ Provider"));
  assert.ok(menus.at(-1)?.buttons.some(({ text }) => text === "✓ router"));

  poll = await poll.deliver(tap(menus.at(-1), "test"));
  const revoked = menus.at(-1)!;
  const revokeAuth = Promise.withResolvers<boolean>();
  authorizeModel.mock.mockImplementationOnce(() => revokeAuth.promise);
  poll = await poll.deliver(tap(revoked, "model"));
  assert.equal(setModel.mock.callCount(), 3);
  await command("telegram-off");
  revokeAuth.resolve(true);
  await setImmediate();
  assert.equal(replies.length, before + 3);
  assert.equal(menus.at(-1), revoked);

  await command("telegram-on", "status");
  const readOnly = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", readOnly.verifier);
  const reads = getAvailable.mock.callCount();
  const answers = acknowledgements.length;
  await readOnly.poll.deliver(tap(revoked, "‹ Provider"), update(owner, "/thinking"), update(owner, "/model"));
  assert.equal(getAvailable.mock.callCount(), reads);
  assert.equal(acknowledgements.length, answers);
  assert.equal(menus.at(-1), revoked);

  await command("telegram-off");
  await command("telegram-on");
  const reconnected = await requestPair(await nextPoll(), pairCommand());
  const count = replies.length;
  poll = await reconnected.poll.deliver(tap(revoked, "‹ Provider"));
  assert.equal(replies.length, count);
  await command("telegram-approve", reconnected.verifier);
  await poll.deliver(tap(revoked, "‹ Provider"));
  assert.equal(replies.at(-1)?.text, "Menu non più valido. Usa /model o /thinking.");
  assert.equal(menus.at(-1), revoked);
  assert.equal(getAvailable.mock.callCount(), reads);
  assert.equal(setModel.mock.callCount(), 3);
  assert.equal(setThinkingLevel.mock.callCount(), 0);
});

test("successful settings changes fall back to one plain confirmation after a failed edit or render", { timeout: 3000 }, async t => {
  let nextEdit: Promise<Response> | undefined;
  const { replies, menus, nextPoll } = mockTelegram(t, init => {
    if (!("message_id" in JSON.parse(String(init.body)))) return;
    const response = nextEdit;
    nextEdit = undefined;
    return response;
  });
  const failed = () => Response.json({ ok: false, error_code: 400 }, { status: 400 });
  const { command, ui, ctx, models, authorizeModel, getAvailable, getThinkingLevel } = await mockPi(t);
  const initial = models[0];
  const reasoning = { ...modelTarget, reasoning: true };
  models.push(reasoning);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = pair.poll;
  async function openModels(provider: string) {
    poll = await poll.deliver(update(owner, "/model"));
    poll = await poll.deliver(tap(menus.at(-1), provider));
  }

  await openModels("router");
  const edit = Promise.withResolvers<Response>();
  nextEdit = edit.promise;
  let before = menus.length;
  poll = await poll.deliver(tap(menus.at(-1), "vendor/new-model"));
  assert.equal(ctx.model, reasoning);
  assert.equal(menus.length, before + 1);
  const replyCount = replies.length;
  poll = await poll.deliver(update(owner, "/thinking"));
  edit.resolve(failed());
  await setImmediate();
  assert.equal(menus.length, before + 2, "one failed edit and only the explicitly requested new menu");
  const newer = menus.at(-1)!;
  assert.equal(newer.edit, false);
  assert.deepEqual(replies.slice(replyCount), [
    { chat_id: owner, text: newer.text },
    { chat_id: owner, text: "Modello della sessione: router/vendor/new-model." },
  ]);

  nextEdit = Promise.resolve(failed());
  before = menus.length;
  poll = await poll.deliver(tap(newer, "high"));
  assert.equal(getThinkingLevel(), "high", "the failed model edit did not invalidate the newer menu");
  assert.equal(menus.length, before + 1);
  assert.deepEqual(replies.slice(replyCount + 2), [{ chat_id: owner, text: "Livello di ragionamento: high." }]);

  await openModels("test");
  const auth = Promise.withResolvers<boolean>();
  authorizeModel.mock.mockImplementationOnce(() => auth.promise);
  before = menus.length;
  poll = await poll.deliver(tap(menus.at(-1), "model"));
  const beforeRender = replies.length;
  getAvailable.mock.mockImplementationOnce(() => { throw new Error("catalogue refresh failed"); });
  auth.resolve(true);
  await setImmediate();
  assert.equal(ctx.model, initial);
  assert.equal(menus.length, before, "no new keyboard after a rendering failure");
  assert.deepEqual(replies.slice(beforeRender), [{ chat_id: owner, text: "Modello della sessione: test/model." }]);

  await openModels("router");
  const revokedEdit = Promise.withResolvers<Response>();
  nextEdit = revokedEdit.promise;
  before = menus.length;
  poll = await poll.deliver(tap(menus.at(-1), "vendor/new-model"));
  assert.equal(ctx.model, reasoning);
  assert.equal(menus.length, before + 1, "the edit was in flight at revocation");
  const beforeRevoke = replies.length;
  await command("telegram-off");
  revokedEdit.resolve(failed());
  await setImmediate();
  assert.equal(replies.length, beforeRevoke, "no fallback message after revocation");
  assert.equal(menus.length, before + 1);
});

test("/model is single-flight, preserves a terminal draft, and drops replies after revocation", { timeout: 3000 }, async t => {
  const { replies, nextPoll } = mockTelegram(t);
  const { command, ui, models, setIdle, setPendingMessages, sendUserMessage, authorizeModel, setModel, emit, ctx, startTurn, startTerminal, finishTurn } = await mockPi(t);
  models.push(modelTarget);
  const { pairCommand, requestPair } = pairing(ui, replies);
  await command("telegram-on");
  const pair = await requestPair(await nextPoll(), pairCommand());
  await command("telegram-approve", pair.verifier);
  let poll = pair.poll;
  const busy = { chat_id: owner, text: "Pi è occupato. Riprova quando ha finito." };

  setIdle(false);
  poll = await poll.deliver(update(owner, modelCommand));
  setIdle(true);
  setPendingMessages(true);
  poll = await poll.deliver(update(owner, modelCommand));
  setPendingMessages(false);
  poll = await poll.deliver(update(owner, "A Telegram turn in preflight"), update(owner, modelCommand));
  assert.deepEqual(replies.slice(1), [busy, busy, busy]);
  assert.equal(setModel.mock.callCount(), 0);
  assert.equal(sendUserMessage.mock.callCount(), 1);
  poll = await poll.deliver(update(owner, "/stop"));

  const terminalPrompt = "Preparing a terminal turn";
  emit("input", { source: "interactive", text: terminalPrompt });
  poll = await poll.deliver(update(owner, modelCommand));
  assert.deepEqual(replies.at(-1), busy);
  assert.equal(setModel.mock.callCount(), 0);
  await startTurn(terminalPrompt);
  await finishTurn("Done");
  await setImmediate();

  const auth = Promise.withResolvers<boolean>();
  authorizeModel.mock.mockImplementationOnce(() => auth.promise);
  const before = replies.length;
  poll = await poll.deliver(update(owner, modelCommand), update(owner, "/model test/model"), update(owner, "A second prompt"));
  assert.equal(setModel.mock.callCount(), 1);
  assert.equal(sendUserMessage.mock.callCount(), 1);
  assert.deepEqual(replies.slice(before), [busy, busy]);
  poll = await poll.deliver(update(owner, "/stop"));
  assert.equal(replies.at(-1)?.text, "Cambio di modello in corso. Non si può interrompere.");
  ui.setEditorText("draft typed during preflight");
  assert.deepEqual(emit("input", { source: "interactive", text: "A local prompt" }), { action: "handled" });
  assert.equal(ui.getEditorText(), "A local prompt\n\ndraft typed during preflight");

  await command("telegram-off");
  assert.equal(poll.signal.aborted, true);
  await command("telegram-on");
  const reconnected = await requestPair(await nextPoll(), pairCommand(), outsider);
  await command("telegram-approve", reconnected.verifier);
  const afterRevoke = replies.length;
  poll = await reconnected.poll.deliver(update(owner, modelCommand), update(owner, "/model"), update(outsider, modelCommand));
  assert.deepEqual(replies.slice(afterRevoke), [{ ...busy, chat_id: outsider }]);
  assert.equal(setModel.mock.callCount(), 1, "disconnect cannot release an unsettled setter");

  auth.resolve(true);
  await setImmediate();
  assert.equal(ctx.model, modelTarget, "Pi can still apply the change after disconnect");
  assert.equal(replies.length, afterRevoke + 1, "no completion sent to either chat");
  await startTerminal(ui.getEditorText());
  await finishTurn("Answer after changing model");
  await poll.deliver(update(outsider, "/model test/model"));
  assert.equal(setModel.mock.callCount(), 2);
  assert.equal(replies.at(-1)?.chat_id, outsider);
  assert.match(replies.at(-1)?.text ?? "", /Modello della sessione: test\/model/);
});

test("named bot profiles connect independently on the same machine", { timeout: 3000 }, async t => {
  const profiles = [
    { name: "codice", token: "123456790:fake-codice", id: 123456790, username: "codice_bot" },
    { name: "ricerca", token: "123456791:fake-ricerca", id: 123456791, username: "ricerca_bot" },
  ];
  const botsDir = join(dirname(tokenPath), "bots");
  await mkdir(botsDir, { mode: 0o700 });
  const bots = await Promise.all(profiles.map(async profile => {
    await writeFile(join(botsDir, profile.name), profile.token, { mode: 0o600 });
    const pi = await mockPi(t, [], [], `/work/${profile.name}`);
    const bot = fakeTelegram(t, profile);
    return { ...pi, ...bot, ...pairing(pi.ui, bot.replies, profile), profile };
  }));
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const bot = bots.find(bot => url.startsWith(bot.endpoint));
    return bot ? bot.request(url, init) : new Response(null, { status: 409 });
  });
  const [codice, ricerca] = bots;

  await codice.command("telegram-on", "../token");
  assert.match(codice.ui.notify.mock.calls.at(-1)?.arguments[0] ?? "", /Usa \/telegram-on/);
  const cleared = Promise.withResolvers<void>();
  codice.ui.setStatus.mock.mockImplementation((_key, value) => { if (value === undefined) cleared.resolve(); });
  await codice.command("telegram-on", "missing");
  await cleared.promise;
  assert.match(codice.ui.notify.mock.calls.at(-1)?.arguments[0] ?? "", /\/bots\/missing /);
  assert.equal(fetch.mock.callCount(), 0, "bad profiles must not fetch with the default token");

  const [codicePoll, ricercaPoll] = await Promise.all(bots.map(async bot => {
    await bot.command("telegram-on", bot.profile.name);
    const pending = await bot.requestPair(await bot.nextPoll(), bot.pairCommand());
    await bot.command("telegram-approve", pending.verifier);
    assert.deepEqual(bot.ui.setStatus.mock.calls.at(-1)?.arguments,
      [uiKey, `Telegram @${bot.profile.username}: chat completa + specchio`]);
    return pending.poll;
  }));

  await codice.command("telegram-on", "ricerca");
  assert.match(codice.ui.notify.mock.calls.at(-1)?.arguments[0] ?? "", /già in avvio o connesso/);
  const activeCodice = await codicePoll.deliver(update(owner, "/status"));
  assert.deepEqual(codice.replies.slice(1), [
    { chat_id: owner, text: "Progetto: codice\nModello: test/model\nStato: libero" },
  ]);
  assert.equal(activeCodice.signal.aborted, false);
  assert.equal(ricercaPoll.signal.aborted, false);
  await codice.command("telegram-off");
  assert.equal(activeCodice.signal.aborted, true);
  assert.equal(ricercaPoll.signal.aborted, false);
  codice.assertCleared();

  ricerca.setIdle(false);
  await ricercaPoll.deliver(update(owner, "/status"));
  assert.deepEqual(ricerca.replies.slice(1), [
    { chat_id: owner, text: "Progetto: ricerca\nModello: test/model\nStato: occupato" },
  ]);
  assert.equal(codice.replies.length, 2);
});

test("only a /history request reports that the active branch has no visible text", { timeout: 3000 }, async t => {
  const { replies, documents, nextPoll } = mockTelegram(t);
  const { command, ui, getBranch } = await mockPi(t, [
    entry({ role: "assistant", content: [{ type: "thinking", thinking: "private reasoning" }] }),
  ]);
  const { pairCommand, requestPair, widget } = pairing(ui, replies);
  const firstPoll = nextPoll();
  await command("telegram-on");
  const pending = await requestPair(await firstPoll, pairCommand());
  await command("telegram-approve", pending.verifier);
  await setImmediate();

  assert.equal(widget(), undefined);
  assert.equal(getBranch.mock.callCount(), 0);
  assert.equal(replies.length, 1);
  assert.deepEqual(documents, []);

  await pending.poll.deliver(update(owner, "/history"));
  assert.deepEqual(replies.slice(1), [{ chat_id: owner, text: "Nessun testo nel ramo attivo." }]);
  assert.equal(getBranch.mock.callCount(), 1);
  assert.deepEqual(documents, []);
});

for (const stop of ["fatal poll", "telegram-off"]) {
  test(`${stop} aborts a multipart /history send and drops the remaining block`, { timeout: 3000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const send = Promise.withResolvers<AbortSignal>();
    const firstLine = "a".repeat(3000);
    const secondLine = "b".repeat(3000);
    const { replies, documents, chatActions, nextPoll } = mockTelegram(t, (init, reply) => {
      if (!reply?.text.startsWith("Cronologia Pi (2/")) return;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init.signal!;
        const wait = AbortSignal.any([signal, t.signal]);
        if (wait.aborted) return reject(wait.reason);
        wait.addEventListener("abort", () => reject(wait.reason), { once: true });
        send.resolve(signal);
      });
    });
    const content = `${firstLine}\n${secondLine}\n${"c".repeat(1000)}`;
    const { command, ui, getBranch } = await mockPi(t, [entry({ role: "user", content })]);
    const { pairCommand, requestPair, assertCleared } = pairing(ui, replies);
    const firstPoll = nextPoll();
    await command("telegram-on");
    const pending = await requestPair(await firstPoll, pairCommand());
    await command("telegram-approve", pending.verifier);
    await setImmediate();
    assert.equal(replies.length, 1);
    assert.deepEqual(documents, []);

    let poll = await pending.poll.deliver(update(owner, "/history"));
    const firstBlock = { chat_id: owner, text: `Cronologia Pi (1/3)\n\nUtente:\n${firstLine}\n` };
    assert.deepEqual(replies.slice(1), [firstBlock]);
    poll = await poll.deliver(update(owner, "/history"));
    assert.deepEqual(replies.slice(2), [{ chat_id: owner, text: "Invio della cronologia già in corso." }]);
    assert.equal(getBranch.mock.callCount(), 1);

    t.mock.timers.tick(999);
    await setImmediate();
    assert.equal(replies.length, 3, "the second block must wait a full second");
    t.mock.timers.tick(1);
    const signal = await send.promise;
    assert.equal(signal.aborted, false);
    assert.deepEqual(replies.slice(3), [{ chat_id: owner, text: `Cronologia Pi (2/3)\n\n${secondLine}\n` }]);
    if (stop === "telegram-off") {
      await command("telegram-off");
    } else {
      poll.fail(409);
      await setImmediate();
      assert.deepEqual(ui.notify.mock.calls.at(-1)?.arguments, ["Telegram: Telegram polling conflict", "error"]);
    }

    assertCleared();
    assert.equal(signal.aborted, true);
    assert.equal(poll.signal.aborted, true);
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(replies.length, 4, "no more blocks after disconnect");
    assert.deepEqual(documents, []);
    assert.deepEqual(chatActions, []);
  });
}

test("interactive status socket reports live state without fetching or reading history", { timeout: 3000 }, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("observer made a network request"));
  const { readInteractiveStatus } = await import("../src/interactive.ts");
  const { command, shutdown, getBranch, setIdle } = await mockPi(t);
  assert.match(await readInteractiveStatus(), /Non collegato/);
  await command("telegram-observe");
  assert.match(await readInteractiveStatus(), /Stato: libero/);
  setIdle(false);
  assert.match(await readInteractiveStatus(), /Stato: occupato/);
  await shutdown();
  assert.match(await readInteractiveStatus(), /Non collegato/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(getBranch.mock.callCount(), 0);
});

test("a 0644 token is refused before fetching", { timeout: 3000 }, async t => {
  await chmod(tokenPath, 0o644);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  const { command, ui } = await mockPi(t);
  const cleared = Promise.withResolvers<void>();
  ui.setStatus.mock.mockImplementation((_key, value) => { if (value === undefined) cleared.resolve(); });

  await command("telegram-on");
  await cleared.promise;
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(ui.notify.mock.calls.at(-1)?.arguments[0] ?? "", /permessi 0600/);
  assert.equal(ui.notify.mock.calls.at(-1)?.arguments[1], "error");
  assert.deepEqual(ui.setWidget.mock.calls.at(-1)?.arguments, [uiKey, undefined]);
});
