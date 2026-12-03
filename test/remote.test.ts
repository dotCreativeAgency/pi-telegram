import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createRemote } from '../src/remote.ts';
import { UnclosedWorkerError, type Worker } from '../src/worker.ts';

function fakeWorker(overrides: Partial<Worker> = {}): Worker {
  return { model: 'test/demo', prompt: async text => `Risposta: ${text}`, stop: async () => {}, close: async () => {}, ...overrides };
}

function setup(start: (signal: AbortSignal) => Promise<Worker>, interactiveStatus = async () => 'Pi libero') {
  const messages: string[] = [];
  const { handle, close } = createRemote({ start, interactiveStatus });
  return { handle, close, messages, command: (text: string) => handle(text, async reply => { messages.push(reply); }) };
}

test('only /new demo starts one worker; only free text reaches it and busy prompts are not queued', async t => {
  const ready = Promise.withResolvers<Worker>();
  const result = Promise.withResolvers<string>();
  const start = t.mock.fn(() => ready.promise);
  const prompt = t.mock.fn((_text: string) => result.promise);
  const stop = t.mock.fn(async () => {});
  const interactive = t.mock.fn(async () => 'Pi locale\nModello: local/model');
  const { command, close, messages } = setup(start, interactive);

  for (const cmd of ['/start', '/help']) {
    for (const supported of ['/new demo', '/stop', '/close', '/status']) assert.ok(command(cmd)?.includes(supported));
  }
  for (const invalid of ['/new', '/new other', '/new demo extra']) assert.match(command(invalid)!, /Uso: \/new demo/);
  assert.match(command('testo prima del worker')!, /\/new demo/);
  assert.equal(start.mock.callCount(), 0);
  assert.equal(command('/status'), undefined);
  assert.deepEqual(messages, []);
  await setImmediate();
  assert.match(messages.pop()!, /^Pi interattivo:\nPi locale\nModello: local\/model\n\nWorker Telegram: non avviato$/);

  assert.match(command('/new demo')!, /Avvio/);
  assert.match(command('/new demo')!, /\/close/);
  assert.match(command('troppo presto')!, /in avvio/);
  command('/status');
  await setImmediate();
  assert.match(messages.pop()!, /Worker Telegram: in avvio/);
  ready.resolve(fakeWorker({ prompt, stop }));
  await setImmediate();
  assert.match(messages.pop()!, /pronto.*test\/demo/);
  assert.match(command('/new demo')!, /\/close/);
  assert.match(command('  /unknown arg')!, /sconosciuto/);
  assert.match(command('/stop')!, /Nessun prompt/);
  assert.equal(command(' \t '), undefined);
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal(stop.mock.callCount(), 0);

  assert.match(command('  un prompt\n')!, /Prompt inviato/);
  assert.match(command('non accodare')!, /occupato/);
  command('/status');
  await setImmediate();
  assert.match(messages.pop()!, /Worker Telegram: occupato\nModello worker: test\/demo/);
  result.resolve('risposta del worker');
  await setImmediate();
  assert.deepEqual(messages, ['risposta del worker']);
  assert.deepEqual(prompt.mock.calls.map(call => call.arguments), [['  un prompt\n']]);
  assert.equal(start.mock.callCount(), 1);
  assert.equal(interactive.mock.callCount(), 3);
  await close();
});

test('/stop affects only the running prompt and does not let a pending stop reach the next prompt', async t => {
  const first = Promise.withResolvers<string>();
  const stopping = Promise.withResolvers<void>();
  const stop = t.mock.fn(() => stopping.promise);
  const workerClose = t.mock.fn(async () => {});
  const { command, close, messages } = setup(async () => fakeWorker({
    prompt: async text => text === 'prima' ? first.promise : 'risposta nuova', stop, close: workerClose,
  }));
  command('/new demo');
  await setImmediate();
  messages.length = 0;
  command('prima');
  assert.match(command('/stop')!, /Interruzione/);
  assert.match(command('/stop')!, /già richiesta/);
  first.reject(new Error('private cancellation detail'));
  await setImmediate();
  assert.match(command('troppo presto')!, /occupato/);
  assert.deepEqual(messages, []);
  stopping.resolve();
  await setImmediate();
  assert.match(command('/stop')!, /Nessun prompt/);
  command('seconda');
  await setImmediate();
  assert.deepEqual(messages, ['risposta nuova']);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal(workerClose.mock.callCount(), 0);
  await close();
});

test('/close cancels startup and waits for a late worker to actually close', async t => {
  const ready = Promise.withResolvers<Worker>();
  const closed = Promise.withResolvers<void>();
  const workerClose = t.mock.fn(() => closed.promise);
  const start = t.mock.fn((_signal: AbortSignal) => ready.promise);
  const { command, messages, close } = setup(start);
  command('/new demo');
  await setImmediate();
  const [signal] = start.mock.calls[0].arguments;
  assert.equal(signal.aborted, false);
  assert.match(command('/close')!, /Chiusura/);
  assert.equal(signal.aborted, true);
  assert.match(command('/new demo')!, /\/close/);
  ready.resolve(fakeWorker({ close: workerClose }));
  await setImmediate();
  assert.deepEqual(messages, []);
  assert.match(command('/close')!, /già in corso/);
  assert.match(command('/new demo')!, /\/close/);
  assert.equal(workerClose.mock.callCount(), 1);
  closed.resolve();
  await setImmediate();
  assert.deepEqual(messages, ['Worker Telegram chiuso.']);
  assert.equal(start.mock.callCount(), 1);
  await close();
});

for (const shutdown of [false, true]) {
  test(`${shutdown ? 'controller shutdown' : '/close'} closes during a prompt without waiting for or delivering its result`, async t => {
    const stale = Promise.withResolvers<string>();
    const workerClose = t.mock.fn(async () => {});
    const start = t.mock.fn(async () => fakeWorker({ prompt: () => stale.promise, close: workerClose }));
    const { command, close, messages } = setup(start);
    command('/new demo');
    await setImmediate();
    command('prompt pendente');
    messages.length = 0;
    if (shutdown) {
      await Promise.all([close(), close()]);
      assert.equal(command('/new demo'), undefined);
    } else {
      command('/close');
      await setImmediate();
      assert.deepEqual(messages, ['Worker Telegram chiuso.']);
      assert.match(command('/new demo')!, /Avvio/);
      await setImmediate();
    }
    const before = [...messages];
    stale.resolve('risposta della sessione chiusa');
    await setImmediate();
    assert.deepEqual(messages, before);
    assert.equal(workerClose.mock.callCount(), 1);
    assert.equal(start.mock.callCount(), shutdown ? 1 : 2);
    await close();
  });
}

test('shutdown aborts pending startup and suppresses its cancellation error', async () => {
  const { command, close, messages } = setup(signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('private startup error')), { once: true });
  }));
  command('/new demo');
  await setImmediate();
  await close();
  assert.deepEqual(messages, []);
});

test('worker and status errors are sanitized, and a rejected send leaves the controller usable', async t => {
  const secret = new Error('private credentials');
  const fail = (): never => { throw secret; };
  const pending = Promise.withResolvers<string>();
  const prompt = t.mock.fn((text: string) => text === 'pendente' ? pending.promise : Promise.reject(secret));
  const worker = fakeWorker({ prompt, stop: fail });
  let starts = 0;
  const { command, handle, close, messages } = setup(async () => {
    if (++starts === 1) throw secret;
    return worker;
  }, fail);
  command('/new demo');
  command('/status');
  await setImmediate();
  assert.match(messages.join('\n'), /Impossibile avviare/);
  assert.match(messages.join('\n'), /Pi interattivo:\nStato non disponibile\./);
  const send = t.mock.fn(async () => { throw secret; });
  handle('/new demo', send);
  await setImmediate();
  assert.equal(send.mock.callCount(), 1);
  command('fallimento');
  await setImmediate();
  assert.match(messages.at(-1)!, /prompt del worker non è riuscito/);
  command('pendente');
  command('/stop');
  assert.match(messages.at(-1)!, /Impossibile interrompere/);
  pending.resolve('ancora attivo');
  await setImmediate();
  assert.equal(messages.at(-1), 'ancora attivo');
  assert.ok(messages.every(text => !text.includes(secret.message)));
  await close();
});

test('an ambiguous Docker startup blocks replacement until cleanup is confirmed', async t => {
  const retryCleanup = t.mock.fn(async () => {});
  const start = t.mock.fn(async () => { throw new UnclosedWorkerError(retryCleanup); });
  const { command, close, messages } = setup(start);
  command('/new demo');
  await setImmediate();
  assert.match(messages.at(-1)!, /non confermata/);
  assert.match(command('/new demo')!, /\/close/);
  command('/close');
  await setImmediate();
  assert.equal(messages.at(-1), 'Worker Telegram chiuso.');
  assert.equal(start.mock.callCount(), 1);
  assert.equal(retryCleanup.mock.callCount(), 1);
  await close();
});

test('unconfirmed closure blocks replacement and further work until a successful close', async t => {
  let attempts = 0;
  const workerClose = t.mock.fn(async () => {
    if (++attempts < 3) throw new Error('private shutdown detail');
  });
  const stale = Promise.withResolvers<string>();
  const start = t.mock.fn(async () => fakeWorker({ close: workerClose, prompt: () => stale.promise }));
  const { command, close, messages } = setup(start);
  command('/new demo');
  await setImmediate();
  command('prompt pendente');
  command('/close');
  await setImmediate();
  assert.match(messages.at(-1)!, /^Chiusura del worker non confermata\./);
  assert.match(command('/new demo')!, /\/close/);
  assert.match(command('non inoltrare')!, /non disponibile/);
  command('/status');
  await setImmediate();
  assert.match(messages.at(-1)!, /Worker Telegram: chiusura non confermata\nModello worker: test\/demo/);
  const before = [...messages];
  stale.reject(new Error('private prompt error'));
  await setImmediate();
  assert.deepEqual(messages, before);
  await assert.rejects(close(), { message: 'Chiusura del worker non confermata.' });
  await close();
  assert.equal(start.mock.callCount(), 1);
  assert.equal(workerClose.mock.callCount(), 3);
});
