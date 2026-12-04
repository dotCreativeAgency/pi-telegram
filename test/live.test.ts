import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { TelegramReply } from '../src/telegram.ts';

// These tests exercise prompts and history, not Pi's model capabilities.
const liveUrl = new URL('../src/live.ts', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@earendil-works/pi-ai/models' && context.parentURL === liveUrl) {
      return { shortCircuit: true, url: 'data:text/javascript,export function getSupportedThinkingLevels() { throw new Error("Unexpected thinking lookup"); }' };
    }
    return next(specifier, context);
  },
});
const { createLiveSession, historyMessages } = await import('../src/live.ts').finally(() => hook.deregister());

function setup(branch: unknown[] = []) {
  const handlers = new Map<string, (event: object, ctx: ExtensionContext) => unknown>();
  const entries = new Map<string, object>();
  let idle = true;
  let pendingMessages = false;
  const emit = Object.assign((type: string, fields: object = {}) => {
    if (type === 'agent_settled') idle = true;
    return handlers.get(type)?.({ type, ...fields }, ctx);
  }, {
    persist(message: object) {
      const id = (entries.size + 1).toString(16).padStart(8, '0');
      const entry = { type: 'message', id, message };
      entries.set(id, entry);
      branch.push(entry);
      return id;
    },
  });
  type Step = (event: typeof emit, wire: string) => void | Promise<void>;
  const runs: ((step: Step) => Promise<void>)[] = [];
  const inject = mock.fn((wire: string, _options: { expandPromptTemplates: boolean }) => {
    const { promise, resolve } = Promise.withResolvers<Step>();
    // Register the continuation inside sendUserMessage, but resolve it from the test's own scope.
    const done = promise.then(step => step(emit, wire));
    runs.push(step => {
      resolve(step);
      return done;
    });
  });
  const abort = mock.fn();
  const ctx = {
    isIdle: () => idle,
    hasPendingMessages: () => pendingMessages,
    abort,
    sessionManager: {
      getBranch: () => branch,
      getEntry: (id: string) => entries.get(id),
      getLeafId: () => (branch.at(-1) as { id?: string } | undefined)?.id ?? null,
    },
  } as unknown as ExtensionContext;
  const live = createLiveSession({
    on: (type: string, handler: (event: object, ctx: ExtensionContext) => unknown) => handlers.set(type, handler),
    sendUserMessage: inject,
  } as unknown as ExtensionAPI);
  const controller = new AbortController();
  const send = mock.fn(async (_reply: TelegramReply, _signal?: AbortSignal) => {});
  const typing = mock.fn((_signal: AbortSignal) => {});
  return {
    ctx, emit, inject, runs, send, typing, controller, abort, reset: live.reset, enableMirror: live.enableMirror,
    busy: () => { idle = false; },
    setPendingMessages: (value: boolean) => { pendingMessages = value; },
    handle: (text: string) => live.handle(text, ctx, () => 'Stato di prova', send, controller.signal, typing),
    replies: () => send.mock.calls.map(call => call.arguments[0]),
  };
}

type Emit = ReturnType<typeof setup>['emit'];
const textBlock = (text: string) => ({ type: 'text', text });
const userMessage = (content: unknown) => ({ role: 'user', content });
const assistantMessage = (content: unknown, stopReason = 'stop') => ({ role: 'assistant', stopReason, content });
const before = (emit: Emit, prompt: string) => emit('before_agent_start', { messageType: 'user', prompt });
function user(emit: Emit, text: string) {
  const message = userMessage([textBlock(text)]);
  emit('message_start', { message });
  emit('message_end', { message });
  return emit.persist(message);
}
const input = (emit: Emit, text: string, source = 'extension', streamingBehavior?: 'steer' | 'followUp') =>
  emit('input', { text, source, streamingBehavior });
function startLocal(live: ReturnType<typeof setup>, prompt: string) {
  input(live.emit, prompt, 'interactive');
  live.busy();
  before(live.emit, prompt);
}
const custom = (emit: Emit) => emit('message_start', { message: { role: 'custom', content: 'contesto estensione' } });
const settled = (emit: Emit, aborted = false) => emit('agent_settled', { aborted });
const unconfirmed = 'Non è stato possibile confermare la richiesta a Pi.';
const noAnswer = 'Nessuna risposta testuale di Pi da inoltrare.';

function finishTurn(emit: Emit, raw: object, finalized = raw) {
  emit('message_end', { message: raw });
  const id = emit.persist(finalized);
  emit('turn_end', { message: raw, messageEntryId: id });
  return id;
}

function answer(emit: Emit, text: string, reason?: string) {
  return finishTurn(emit, assistantMessage([textBlock(text)], reason));
}

function admit(emit: Emit, wire: string) {
  const result = input(emit, wire) as { action: string; text?: string } | undefined;
  assert.equal(result?.action, 'transform');
  assert.ok(typeof result.text === 'string');
  return result.text;
}

function start(emit: Emit, wire: string) {
  const text = admit(emit, wire);
  before(emit, text);
  emit('agent_start');
  emit('turn_start');
  user(emit, text);
  return text;
}

test('strips the wire prefix, relays persisted finalized text only after settling, and does not await transport', async () => {
  const live = setup();
  const transport = Promise.withResolvers<void>();
  live.send.mock.mockImplementation(() => transport.promise);
  const prompt = '  prova /testo\n\n';
  assert.equal(live.handle(prompt), undefined);
  const [wire, options] = live.inject.mock.calls[0].arguments;
  assert.match(wire.split('\n')[0], /^\u2063pi-telegram:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(wire.slice(wire.indexOf('\n') + 1), prompt);
  assert.deepEqual(options, { expandPromptTemplates: false });
  assert.equal(live.typing.mock.callCount(), 1);
  const [typingSignal] = live.typing.mock.calls[0].arguments;
  assert.equal(typingSignal.aborted, false);
  assert.match(String(live.handle('non accodare')), /occupato/);
  assert.equal(live.inject.mock.callCount(), 1);
  assert.equal(live.typing.mock.callCount(), 1);

  await live.runs[0](async (emit, wire) => {
    await Promise.resolve();
    assert.equal(start(emit, wire), prompt);
    assert.deepEqual(input(emit, wire), { action: 'handled' });
    answer(emit, 'Preambolo strumento', 'toolUse');
    emit('turn_start');
    finishTurn(emit, assistantMessage([textBlock('Segreto prima della finalizzazione')]), assistantMessage([
      textBlock('Risposta'), { type: 'thinking', thinking: 'Segreto' }, textBlock('Seconda riga'),
    ]));
    const unpersisted = assistantMessage([textBlock('Segreto senza entry persistita')]);
    emit('message_end', { message: unpersisted });
    emit('turn_end', { message: unpersisted, messageEntryId: 'deadbeef' });
    emit('agent_end');
    assert.deepEqual(live.replies(), []);
    assert.equal(typingSignal.aborted, false);
    assert.equal(settled(emit), undefined);
    assert.equal(typingSignal.aborted, true);
    assert.deepEqual(live.replies(), ['Risposta\nSeconda riga']);
    assert.equal(live.send.mock.calls[0].arguments[1]?.aborted, false);
  });
  transport.resolve();
});

test('a synchronous Pi rejection never starts typing, and a typing failure does not reject the prompt', async () => {
  const live = setup();
  live.inject.mock.mockImplementationOnce(() => { throw new Error('Pi'); });
  assert.equal(live.handle('rifiutata'), unconfirmed);
  assert.equal(live.typing.mock.callCount(), 0);

  live.typing.mock.mockImplementationOnce(() => { throw new Error('trasporto'); });
  assert.equal(live.handle('accettata'), undefined);
  assert.equal(live.typing.mock.callCount(), 1);
  await live.runs[0]((emit, wire) => {
    start(emit, wire);
    answer(emit, 'risposta');
    settled(emit);
  });
  assert.deepEqual(live.replies(), ['risposta']);
});

test('an unrelated terminal run with identical text cannot claim the pending request', async () => {
  const live = setup();
  const prompt = 'stesso testo';
  assert.equal(live.handle(prompt), undefined);
  before(live.emit, prompt);
  assert.equal(live.typing.mock.calls[0].arguments[0].aborted, true);
  user(live.emit, prompt);
  answer(live.emit, 'risposta al terminale');
  settled(live.emit);
  await live.runs[0]((emit, wire) => {
    assert.deepEqual(input(emit, wire), { action: 'handled' });
  });
  assert.deepEqual(live.replies(), [unconfirmed]);
});

test('rejects transformed prompts, mismatched initial users, overlapping starts and unrelated settlements', async () => {
  for (const mismatch of ['prompt', 'user', 'order', 'start', 'settlement', 'message']) {
    const live = setup();
    live.handle('richiesta');
    const progress = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const done = live.runs[0](async (emit, wire) => {
      const prompt = admit(emit, wire);
      before(emit, mismatch === 'prompt' ? 'trasformato' : prompt);
      emit('agent_start');
      emit('turn_start');
      if (mismatch === 'order') answer(emit, 'risposta prima dell’utente');
      user(emit, mismatch === 'user' ? 'utente diverso' : 'richiesta');
      if (mismatch === 'start') before(emit, 'richiesta');
      answer(emit, 'testo da non inoltrare');
      progress.resolve();
      await resume.promise;
      settled(emit);
    });
    await progress.promise;
    if (mismatch === 'message') answer(live.emit, 'testo da evento estraneo');
    if (mismatch === 'settlement') settled(live.emit);
    resume.resolve();
    await done;
    assert.deepEqual(live.replies(), [unconfirmed], mismatch);
  }
});

test('terminal follow-ups in the Telegram run never replace a finished answer or supply a missing one', async () => {
  for (const finished of [true, false]) {
    const live = setup();
    live.handle('richiesta');
    await live.runs[0]((emit, wire) => {
      const prompt = start(emit, wire);
      answer(emit, 'testo Telegram', finished ? 'stop' : 'toolUse');
      emit('turn_start');
      user(emit, prompt); // Even a follow-up with identical text is a new user message.
      answer(emit, 'testo terminale');
      settled(emit);
    });
    assert.deepEqual(live.replies(), [finished ? 'testo Telegram' : noAnswer]);
  }
});

test('custom messages cannot replace the Telegram answer or supply a missing one, even on the first turn', async () => {
  for (const finished of [true, false]) {
    const live = setup();
    live.handle('richiesta');
    await live.runs[0]((emit, wire) => {
      start(emit, wire);
      if (finished) answer(emit, 'risposta Telegram');
      custom(emit);
      answer(emit, 'risposta estranea');
      settled(emit);
    });
    assert.deepEqual(live.replies(), [finished ? 'risposta Telegram' : noAnswer]);
  }
});

test('a context edit committed after the assistant turn can replace or omit the Telegram reply', async () => {
  for (const content of ['Risposta rivista', null]) {
    const branch: object[] = [];
    const live = setup(branch);
    live.handle('richiesta');
    await live.runs[0]((emit, wire) => {
      start(emit, wire);
      const targetId = emit.persist(assistantMessage([textBlock('Risposta originale')]));
      emit('turn_end', { messageEntryId: targetId });
      branch.push({ type: 'context_edit', targetId, replacement: content === null ? null : { content } });
      settled(emit);
    });
    assert.deepEqual(live.replies(), [content ?? noAnswer]);
  }
});

test('a length-limited answer over 3900 UTF-16 code units is sent intact as a document', async () => {
  const live = setup();
  const response = '🐈'.repeat(1951);
  live.handle('richiesta');
  await live.runs[0]((emit, wire) => {
    start(emit, wire);
    answer(emit, response, 'length');
    settled(emit);
  });
  assert.deepEqual(live.replies(), [{ filename: 'risposta-pi.txt', text: response }]);
});

test('signal abort and reset suppress both stale run output and in-flight delivery', async () => {
  for (const disconnect of ['abort', 'reset'] as const) {
    for (const beforeSettled of [true, false]) {
      const live = setup();
      const progress = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const transport = Promise.withResolvers<void>();
      live.send.mock.mockImplementation(() => transport.promise);
      live.handle('richiesta');
      const done = live.runs[0](async (emit, wire) => {
        start(emit, wire);
        answer(emit, 'risposta');
        if (beforeSettled) {
          progress.resolve();
          await resume.promise;
        }
        settled(emit);
      });
      await (beforeSettled ? progress.promise : done);
      const [typingSignal] = live.typing.mock.calls[0].arguments;
      assert.equal(typingSignal.aborted, !beforeSettled);
      if (disconnect === 'abort') live.controller.abort();
      else live.reset();
      assert.equal(typingSignal.aborted, true);
      resume.resolve();
      await done;
      if (beforeSettled) assert.deepEqual(live.replies(), []);
      else {
        assert.deepEqual(live.replies(), ['risposta']);
        assert.equal(live.send.mock.calls[0].arguments[1]?.aborted, true);
      }
      transport.resolve();
      assert.equal(live.abort.mock.callCount(), 0);
      if (disconnect === 'abort') assert.equal(live.handle('/status'), undefined);
    }
  }
});

test('unscoped deferred input is handled, reports a generic failure, and releases the pending slot', async () => {
  const live = setup();
  live.handle('richiesta');
  const [wire] = live.inject.mock.calls[0].arguments;
  assert.equal(input(live.emit, wire, 'interactive'), undefined);
  assert.equal(input(live.emit, 'altra estensione'), undefined);
  assert.deepEqual(input(live.emit, '\u2063pi-telegram:unknown'), { action: 'handled' });
  assert.deepEqual(live.replies(), []);
  assert.deepEqual(input(live.emit, wire), { action: 'handled' });
  assert.deepEqual(live.replies(), [unconfirmed]);
  assert.equal(live.handle('richiesta'), undefined);
  const [newWire] = live.inject.mock.calls[1].arguments;
  assert.notEqual(newWire, wire);
  await live.runs[0]((emit, oldWire) => {
    assert.deepEqual(input(emit, oldWire), { action: 'handled' });
  });
  await live.runs[1]((emit, wire) => {
    start(emit, wire);
    answer(emit, 'nuova risposta');
    settled(emit);
  });
  assert.deepEqual(live.replies(), [unconfirmed, 'nuova risposta']);
});

test('expired, stopped, or disconnected submissions are handled before admission, even with their original scope', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const revoke of ['timeout', 'abort', 'reset', 'stop']) {
    const live = setup();
    live.handle('richiesta');
    if (revoke === 'timeout') {
      t.mock.timers.tick(24_999);
      assert.deepEqual(live.replies(), []);
      t.mock.timers.tick(1);
    } else if (revoke === 'abort') live.controller.abort();
    else if (revoke === 'reset') live.reset();
    else assert.match(String(live.handle('/stop')), /Interruzione/);
    assert.equal(live.typing.mock.calls[0].arguments[0].aborted, true, revoke);
    const [wire] = live.inject.mock.calls[0].arguments;
    assert.deepEqual(input(live.emit, wire), { action: 'handled' });
    await live.runs[0]((emit, wire) => {
      assert.deepEqual(input(emit, wire), { action: 'handled' });
    });
    assert.deepEqual(live.replies(), revoke === 'timeout' ? [unconfirmed] : []);
    assert.equal(live.inject.mock.callCount(), 1);
    assert.equal(live.abort.mock.callCount(), 0);
  }
});

test('an admitted submission revoked before the initial user aborts at the next start hook', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const revoke of ['timeout', 'abort', 'stop']) {
    for (const at of ['input', 'before_agent_start', 'agent_start']) {
      const live = setup();
      live.handle('richiesta');
      const progress = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const done = live.runs[0](async (emit, wire) => {
        const events = [() => admit(emit, wire), () => before(emit, 'richiesta'), () => emit('agent_start')];
        const index = ['input', 'before_agent_start', 'agent_start'].indexOf(at);
        for (const step of events.slice(0, index + 1)) step();
        progress.resolve();
        await resume.promise;
        const next = events[index + 1] ?? (() => user(emit, 'richiesta'));
        next();
        assert.equal(live.abort.mock.callCount(), 1, `${revoke} after ${at}`);
        settled(emit, true);
      });
      await progress.promise;
      if (revoke === 'timeout') t.mock.timers.tick(25_000);
      else if (revoke === 'abort') live.controller.abort();
      else assert.match(String(live.handle('/stop')), /Interruzione/); // Pi can still report idle during preflight.
      resume.resolve();
      await done;
      assert.deepEqual(live.replies(), revoke === 'timeout' ? [unconfirmed] : []);
    }
  }
});

test('the preflight deadline does not expire an admitted user turn', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const live = setup();
  live.handle('richiesta');
  await live.runs[0]((emit, wire) => {
    start(emit, wire);
    t.mock.timers.tick(60_000);
    assert.deepEqual(live.replies(), []);
    answer(emit, 'risposta dopo un turno lungo');
    settled(emit);
  });
  assert.deepEqual(live.replies(), ['risposta dopo un turno lungo']);
});

test('help and status are local; arbitrary slash and shell syntax never reach Pi', () => {
  const live = setup();
  assert.equal(live.handle('/status'), 'Stato di prova');
  assert.equal(live.handle('/start'), live.handle('/help'));
  assert.match(String(live.handle('/help')), /\/history/);
  assert.match(String(live.handle('/help')), /\/stop/);
  for (const text of ['/ask testo', '  /reload', '/status argomento', '/skill:esempio', '!pwd', '\n !!pwd']) {
    assert.match(String(live.handle(text)), /sconosciuto|shell/);
  }
  assert.equal(live.handle('  '), undefined);
  assert.equal(live.inject.mock.callCount(), 0);
  assert.equal(live.typing.mock.callCount(), 0);
});

test('busy Pi rejects prompts without queuing and /stop aborts only the active Pi work', async () => {
  const live = setup();
  assert.match(String(live.handle('/stop')), /non ha lavoro/);
  assert.equal(live.abort.mock.callCount(), 0);
  live.busy();
  assert.match(String(live.handle('non accodare')), /occupato/);
  assert.equal(live.inject.mock.callCount(), 0);
  assert.match(String(live.handle('/stop')), /Interruzione/);
  assert.equal(live.abort.mock.callCount(), 1);
  settled(live.emit, true);
  assert.deepEqual(live.replies(), []);
  assert.equal(live.typing.mock.callCount(), 0);

  const telegramRun = setup();
  telegramRun.handle('richiesta');
  const [typingSignal] = telegramRun.typing.mock.calls[0].arguments;
  await telegramRun.runs[0]((emit, wire) => {
    start(emit, wire);
    telegramRun.busy();
    assert.equal(typingSignal.aborted, false);
    assert.match(String(telegramRun.handle('/stop')), /Interruzione/);
    assert.equal(typingSignal.aborted, true);
    assert.equal(telegramRun.abort.mock.callCount(), 1);
    assert.equal(telegramRun.typing.mock.callCount(), 1);
    answer(emit, 'testo interrotto', 'aborted');
    settled(emit, true);
  });
  assert.deepEqual(telegramRun.replies(), []);
});

test('mirrors only new persisted terminal text at settlement, using the approved sender without awaiting it', async () => {
  const live = setup();
  const { emit } = live;
  user(emit, 'vecchia richiesta');
  answer(emit, 'vecchia risposta');
  const owner = mock.fn(async (_reply: TelegramReply, _signal?: AbortSignal) => { throw new Error('trasporto'); });
  live.enableMirror(owner, live.controller.signal);
  assert.equal(owner.mock.callCount(), 0);

  startLocal(live, 'domanda grezza');
  user(emit, 'domanda persistita');
  answer(emit, 'preambolo', 'toolUse');
  finishTurn(emit, assistantMessage([textBlock('risposta grezza')]), assistantMessage([
    { type: 'thinking', thinking: 'pensiero' }, textBlock('risposta persistita'),
  ]));
  emit('agent_end');
  assert.equal(owner.mock.callCount(), 0);
  assert.equal(settled(emit), undefined);
  assert.deepEqual(owner.mock.calls.map(call => call.arguments[0]), ['Terminale:\ndomanda persistita\n\nPi:\nrisposta persistita']);
  assert.deepEqual(live.replies(), []);
  settled(emit);
  await Promise.resolve();
  assert.equal(owner.mock.callCount(), 1);
  assert.equal(live.typing.mock.callCount(), 0);
});

test('Telegram replies are not mirrored, but later terminal steering is batched in order even with identical text', async () => {
  const live = setup();
  live.enableMirror(live.send, live.controller.signal);
  live.handle('richiesta');
  await live.runs[0]((emit, wire) => {
    start(emit, wire);
    answer(emit, 'solo Telegram');
    settled(emit);
  });
  assert.deepEqual(live.replies(), ['solo Telegram']);

  live.handle('richiesta');
  await live.runs[1]((emit, wire) => {
    const prompt = start(emit, wire);
    live.busy();
    answer(emit, 'seconda risposta Telegram');
    input(emit, 'invio esterno senza deliverAs'); // Pi rejects it instead of queuing it.
    input(emit, prompt, 'interactive', 'steer');
    input(emit, 'altra richiesta locale', 'interactive', 'steer');
    user(emit, prompt);
    user(emit, 'altra richiesta locale');
    answer(emit, 'risposta locale', 'length');
    settled(emit);
  });
  assert.deepEqual(live.replies(), [
    'solo Telegram', 'seconda risposta Telegram',
    'Terminale:\nrichiesta\n\nTerminale:\naltra richiesta locale\n\nPi:\nrisposta locale',
  ]);
});

test('mirror applies the latest edits, omits private entries, and keeps safe text from an aborted run', () => {
  const branch: object[] = [];
  const live = setup(branch);
  const { emit } = live;
  live.enableMirror(live.send, live.controller.signal);
  startLocal(live, 'prima richiesta');
  const firstUser = user(emit, 'prima richiesta');
  const firstAnswer = answer(emit, 'testo omesso');
  input(emit, 'seconda richiesta', 'interactive', 'steer');
  const nextUser = user(emit, 'seconda richiesta');
  emit.persist({ role: 'system', content: 'segreto di sistema' });
  emit.persist({ role: 'custom', content: 'segreto custom' });
  emit.persist({ role: 'bashExecution', output: 'output shell' });
  emit.persist({ role: 'toolResult', content: [textBlock('output strumento')] });
  answer(emit, 'risposta interrotta', 'aborted');
  input(emit, 'fuori dal limite del turno', 'interactive', 'steer');
  user(emit, 'fuori dal limite del turno');
  branch.push(
    { type: 'context_edit', targetId: firstUser, replacement: null },
    { type: 'context_edit', targetId: firstAnswer, replacement: null },
    { type: 'context_edit', targetId: nextUser, replacement: { content: 'prima modifica' } },
    { type: 'context_edit', targetId: nextUser, replacement: { content: [textBlock('testo rivisto'), { type: 'image' }] } },
  );
  settled(emit, true);
  assert.deepEqual(live.replies(), ['Terminale:\ntesto rivisto']);

  startLocal(live, 'senza turno persistito');
  user(emit, 'senza turno persistito');
  settled(emit, true);
  assert.deepEqual(live.replies(), ['Terminale:\ntesto rivisto']);
});

test('mirror does not replay a run started before linking, tree navigation, or a sibling branch', () => {
  const branch: object[] = [];
  const live = setup(branch);
  const { emit } = live;
  for (const when of ['preflight', 'active', 're-pair']) {
    live.reset();
    if (when === 're-pair') live.enableMirror(live.send, live.controller.signal);
    input(emit, 'già in corso', 'interactive');
    if (when === 're-pair') live.reset();
    live.busy();
    if (when === 'active') before(emit, 'già in corso');
    live.enableMirror(live.send, live.controller.signal);
    if (when !== 'active') before(emit, 'già in corso');
    user(emit, 'già in corso');
    answer(emit, 'già in corso');
    settled(emit);
    assert.deepEqual(live.replies(), []);
  }

  startLocal(live, 'nuovo');
  const fork = branch.length;
  user(emit, 'nuovo');
  answer(emit, 'risposta nuova');
  branch.splice(fork);
  user(emit, 'richiesta di un altro ramo');
  emit.persist(assistantMessage([textBlock('risposta di un altro ramo')]));
  settled(emit);
  assert.deepEqual(live.replies(), []);

  startLocal(live, 'altro turno');
  user(emit, 'altro turno');
  answer(emit, 'altra risposta');
  emit('session_tree');
  settled(emit);
  assert.deepEqual(live.replies(), []);
});

test('mirror suppresses stale batches and cancels in-flight delivery on reset or revocation', () => {
  for (const disconnect of ['reset', 'abort']) {
    for (const queued of [true, false]) {
      const live = setup();
      const { emit } = live;
      const transport = Promise.withResolvers<void>();
      live.send.mock.mockImplementation(() => transport.promise);
      live.enableMirror(live.send, live.controller.signal);
      startLocal(live, 'richiesta');
      user(emit, 'richiesta');
      answer(emit, 'risposta');
      if (queued) assert.equal(settled(emit), undefined);
      if (disconnect === 'reset') live.reset();
      else live.controller.abort();
      live.enableMirror(live.send, new AbortController().signal);
      if (!queued) settled(emit);
      assert.deepEqual(live.replies(), queued ? ['Terminale:\nrichiesta\n\nPi:\nrisposta'] : []);
      if (queued) assert.equal(live.send.mock.calls[0].arguments[1]?.aborted, true);
      transport.resolve();
    }
  }
});

test('mirror skips queued follow-ups left by a previous pairing on local and Telegram starts', async () => {
  for (const source of ['local', 'Telegram']) {
    const live = setup();
    const { emit } = live;
    const oldOwner = mock.fn(async (_reply: TelegramReply) => {});
    live.enableMirror(oldOwner, live.controller.signal);
    startLocal(live, 'richiesta precedente');
    user(emit, 'richiesta precedente');
    const queued = 'richiesta accodata privata';
    input(emit, queued, 'interactive', 'followUp');
    live.setPendingMessages(true);
    assert.match(String(live.handle('/stop')), /Interruzione/);
    settled(emit, true);
    live.reset();
    live.enableMirror(live.send, new AbortController().signal);

    const finish = () => {
      live.setPendingMessages(false);
      // Pi drains the old follow-up without emitting another input event.
      user(emit, queued);
      answer(emit, 'risposta accodata privata');
      settled(emit);
    };
    if (source === 'local') {
      startLocal(live, 'richiesta locale');
      user(emit, 'richiesta locale');
      answer(emit, 'risposta locale');
      finish();
    } else {
      live.handle('richiesta Telegram');
      await live.runs[0]((emit, wire) => {
        start(emit, wire);
        answer(emit, 'risposta Telegram');
        finish();
      });
    }
    const expected = source === 'local' ? [] : ['risposta Telegram'];
    assert.deepEqual(live.replies(), expected, source);
    assert.equal(oldOwner.mock.callCount(), 0);

    startLocal(live, 'nuova richiesta');
    user(emit, 'nuova richiesta');
    answer(emit, 'nuova risposta');
    settled(emit);
    assert.deepEqual(live.replies(), [...expected, 'Terminale:\nnuova richiesta\n\nPi:\nnuova risposta'], source);
  }
});

test('mirror requires a matching, ordinary idle interactive input', () => {
  for (const [source, text, prompt, busy] of [
    [undefined, '', 'privata'],
    ['extension', 'privata', 'privata'],
    ['rpc', 'privata', 'privata'],
    ['interactive', 'privata', 'privata', true],
    ['interactive', 'intercettata', 'privata'],
    ['interactive', '/skill:privata', 'istruzioni espanse'],
    ['interactive', ' /privata', ' /privata'],
    ['interactive', ' !pwd', ' !pwd'],
  ] as const) {
    const branch: object[] = [];
    const live = setup(branch);
    const { emit } = live;
    live.enableMirror(live.send, live.controller.signal);
    if (busy) live.busy();
    if (source) input(emit, text, source);
    live.busy();
    before(emit, prompt);
    const targetId = user(emit, prompt);
    answer(emit, 'risposta privata');
    branch.push({ type: 'context_edit', targetId, replacement: { content: 'richiesta rivista' } });
    settled(emit);
    assert.deepEqual(live.replies(), [], `${source}: ${text} -> ${prompt}`);
  }
});

test('mirror skips custom starts even with an outstanding interactive input', () => {
  const live = setup();
  const { emit } = live;
  live.enableMirror(live.send, live.controller.signal);
  input(emit, 'intercettata', 'interactive');
  live.busy();
  emit('before_agent_start', { messageType: 'custom' });
  input(emit, 'accodata', 'interactive', 'steer');
  user(emit, 'accodata');
  answer(emit, 'risposta');
  settled(emit);
  assert.deepEqual(live.replies(), []);
});

test('an external input that fails or is handled before starting cannot suppress the next terminal run', () => {
  for (const source of ['extension', 'rpc']) {
    const live = setup();
    const { emit } = live;
    live.enableMirror(live.send, live.controller.signal);
    input(emit, 'non avviata', source); // No before_agent_start or agent_settled for this input.
    startLocal(live, 'nuovo');
    user(emit, 'nuovo');
    answer(emit, 'risposta');
    settled(emit);
    assert.deepEqual(live.replies(), ['Terminale:\nnuovo\n\nPi:\nrisposta']);
  }
});

test('queued external and control inputs drop the mirror batch without poisoning the next run', async () => {
  for (const [source, text] of [['extension', 'privata'], ['rpc', 'privata'], ['interactive', '/privata'], ['interactive', '!privata']]) {
    for (const when of ['local', 'Telegram', 'Telegram pre-start']) {
      const live = setup();
      const { emit } = live;
      live.enableMirror(live.send, live.controller.signal);
      const queue = () => input(emit, text, source, 'followUp');
      const finish = () => {
        user(emit, 'accodata e persistita');
        answer(emit, 'risposta privata');
        settled(emit);
      };
      if (when === 'local') {
        startLocal(live, 'richiesta');
        user(emit, 'richiesta');
        answer(emit, 'risposta locale');
        queue();
        finish();
      } else {
        live.handle('richiesta');
        await live.runs[0]((emit, wire) => {
          const prompt = admit(emit, wire);
          live.busy();
          if (when === 'Telegram pre-start') queue();
          before(emit, prompt);
          user(emit, prompt);
          answer(emit, 'risposta Telegram');
          if (when === 'Telegram') queue();
          finish();
        });
      }
      const expected = when === 'local' ? [] : ['risposta Telegram'];
      assert.deepEqual(live.replies(), expected, `${source} ${text} in ${when}`);
      startLocal(live, 'nuovo');
      user(emit, 'nuovo');
      answer(emit, 'risposta');
      settled(emit);
      assert.deepEqual(live.replies(), [...expected, 'Terminale:\nnuovo\n\nPi:\nrisposta']);
    }
  }
});

test('mirror uses one document over 3900 UTF-16 code units and refuses documents over 8 MiB', () => {
  const live = setup();
  const { emit } = live;
  live.enableMirror(live.send, live.controller.signal);
  const prefix = 'Terminale:\nq\n\nPi:\n';
  const exact = '🐈'.repeat((3900 - prefix.length) / 2);
  const maxBytes = '🐈'.repeat(Math.floor((8 * 1024 * 1024 - prefix.length) / 4)) + 'xx';
  const run = (text: string) => {
    startLocal(live, 'q');
    user(emit, 'q');
    answer(emit, text);
    settled(emit);
  };
  run(exact);
  run(`${exact}x`);
  run(maxBytes);
  run(`${maxBytes}x`);
  assert.equal(Buffer.byteLength(prefix + maxBytes), 8 * 1024 * 1024);
  assert.deepEqual(live.replies().slice(0, 3), [prefix + exact,
    { filename: 'conversazione-pi.txt', text: `${prefix}${exact}x` },
    { filename: 'conversazione-pi.txt', text: prefix + maxBytes },
  ]);
  assert.equal(live.send.mock.callCount(), 4);
  assert.match(String(live.replies()[3]), /supera il limite di 8 MiB/);
});

test('/history uses the latest edit on the active branch and exports only visible user/assistant text, even before compaction', () => {
  const entry = (message: object, id?: string) => ({ type: 'message', id, message });
  const edit = (targetId: string, content: unknown) => ({ type: 'context_edit', targetId, replacement: content === null ? null : { content } });
  const branch = [
    entry(userMessage('testo originale'), 'user'),
    entry({ role: 'system', content: 'segreto di sistema' }),
    entry(assistantMessage([textBlock('chiamo uno strumento'), { type: 'toolCall', arguments: { secret: true } }], 'toolUse')),
    entry(assistantMessage([textBlock('tentativo omesso')]), 'omit'),
    edit('user', 'prima modifica'),
    edit('omit', 'tentativo ancora visibile'),
    { type: 'compaction', summary: 'riepilogo privato' },
    { type: 'custom_message', content: 'messaggio iniettato' },
    { type: 'branch_summary', summary: 'ramo alternativo' },
    entry({ role: 'custom', display: true, content: 'testo custom' }),
    entry({ role: 'toolResult', content: [textBlock('output strumento')] }),
    entry({ role: 'bashExecution', output: 'output shell' }),
    entry(userMessage([{ type: 'image', data: 'immagine' }, textBlock('domanda')])),
    entry(assistantMessage([{ type: 'thinking', thinking: 'pensiero' }, textBlock('testo visibile')], 'length')),
  ];
  const live = setup(branch);
  branch.push(edit('user', [textBlock('ultima modifica'), { type: 'image', data: 'privata' }]), edit('omit', null));
  assert.equal(live.handle('/history'),
    'Cronologia Pi (1/1)\n\nUtente:\nultima modifica\n\nPi:\nchiamo uno strumento\n\nUtente:\ndomanda\n\nPi:\ntesto visibile');
  branch.splice(-2); // Navigate to a sibling without those edits.
  assert.equal(live.handle('/history'),
    'Cronologia Pi (1/1)\n\nUtente:\nprima modifica\n\nPi:\nchiamo uno strumento\n\nPi:\ntentativo ancora visibile\n\nUtente:\ndomanda\n\nPi:\ntesto visibile');
  assert.deepEqual(live.replies(), []);
  assert.equal(live.typing.mock.callCount(), 0);
});

function historyBodies(messages: string[]): string[] {
  return messages.map((message, i) => {
    const header = `Cronologia Pi (${i + 1}/${messages.length})\n\n`;
    assert.ok(message.startsWith(header));
    assert.ok(message.length <= 3900 && message.isWellFormed());
    return message.slice(header.length);
  });
}

test('history uses numbered, Unicode-safe blocks and prefers a nearby newline', () => {
  const live = setup();
  assert.deepEqual(historyMessages(live.ctx), []);
  assert.equal(live.handle('/history'), 'Nessun testo nel ramo attivo.');
  const line = 'a'.repeat(3791);
  const beforeEmoji = 'b'.repeat(3859); // The next code unit alone would split the emoji at 3860.
  user(live.emit, `${line}\n${beforeEmoji}🐈  `);
  answer(live.emit, 'risposta\uD800');

  const bodies = historyBodies(historyMessages(live.ctx));
  assert.deepEqual(bodies, [`Utente:\n${line}\n`, beforeEmoji, '🐈  \n\nPi:\nrisposta\uFFFD']);
});

test('/history warns when the transcript exceeds the UTF-8 byte limit', () => {
  const eightMiB = 8 * 1024 * 1024;
  const exact = '🐈'.repeat((eightMiB - 8) / 4);
  const message = userMessage(exact);
  const live = setup([{ type: 'message', message }]);
  const joined = historyBodies(historyMessages(live.ctx)).join('');
  assert.equal(Buffer.byteLength(joined), eightMiB);
  assert.equal(joined, `Utente:\n${exact}`);
  message.content = `${exact}x`;
  const warning = live.handle('/history');
  assert.match(String(warning), /supera il limite di 8 MiB/);
  assert.deepEqual(historyMessages(live.ctx), [warning]);
  assert.deepEqual(live.replies(), []);
});

test('/history sends the first block immediately, paces the rest, and cancels on disconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const live = setup();
  const text = 'x'.repeat(8000);
  user(live.emit, text);
  const messages = historyMessages(live.ctx);
  assert.equal(historyBodies(messages).join(''), `Utente:\n${text}`);
  assert.equal(messages.length, 3);

  assert.equal(live.handle('/history'), undefined);
  assert.deepEqual(live.replies(), messages.slice(0, 1));
  assert.match(String(live.handle('/history')), /già in corso/);
  assert.equal(live.handle('/status'), 'Stato di prova');
  assert.equal(live.typing.mock.callCount(), 0);
  await setImmediate();
  t.mock.timers.tick(999);
  await setImmediate();
  assert.deepEqual(live.replies(), messages.slice(0, 1));
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(live.replies(), messages.slice(0, 2));
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.deepEqual(live.replies(), messages);

  assert.equal(live.handle('/history'), undefined);
  await setImmediate();
  live.controller.abort();
  assert.equal(live.send.mock.calls[3].arguments[1]?.aborted, true);
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.deepEqual(live.replies(), [...messages, messages[0]]);
});

test('/history reset cancels in-flight delivery without unlocking a newer export', async () => {
  const live = setup();
  const transport = Promise.withResolvers<void>();
  live.send.mock.mockImplementationOnce(() => transport.promise);
  user(live.emit, 'x'.repeat(4000));
  const [first] = historyMessages(live.ctx);
  try {
    assert.equal(live.handle('/history'), undefined);
    const active = live.send.mock.calls[0].arguments[1];
    assert.equal(active?.aborted, false);
    live.reset();
    assert.equal(active?.aborted, true);

    assert.equal(live.handle('/history'), undefined);
    transport.reject(new Error('trasporto'));
    await setImmediate();
    assert.deepEqual(live.replies(), [first, first]);
    assert.match(String(live.handle('/history')), /già in corso/);
  } finally {
    live.reset();
    transport.resolve();
  }
});
