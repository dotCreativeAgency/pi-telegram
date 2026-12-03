import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObserver } from '../src/observer.ts';

const owner = { chatId: 101, userId: 202 };

function uncalled(): never {
  assert.fail('Unexpected callback');
}

function verifierFrom(reply: string | undefined): string {
  const verifier = reply?.match(/^Per confermare, digita nel terminale Pi: \/telegram-approve ([1-9][0-9]{5})\nPoi invia \/status qui\.$/)?.[1];
  assert.ok(verifier);
  return verifier;
}

test('only the locally approved chat and user can read status and the last result', (t) => {
  const status = t.mock.fn(() => 'Pi inattivo');
  const last = t.mock.fn(() => 'Ultimo risultato 🐱');
  const onPaired = t.mock.fn();
  const onPairRequest = t.mock.fn();
  const { code, handle, approve } = createObserver({ status, last, onPaired, onPairRequest });
  const pair = `/pair ${code}`;
  assert.match(code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/);

  const commands = ['/start', '/help', '/status', '/last', '/stop', 'scrivi un prompt'];
  const wrongCode = (code[0] === 'A' ? 'B' : 'A') + code.slice(1);
  for (const text of [
    ...commands, `/pair ${wrongCode}`, `/pair ${code.slice(1)}`, `${pair}A`,
    `/pair 0${code.slice(1)}`, `/pair${code}`, `/pair\u00a0${code}`, `${pair} extra`,
  ]) {
    assert.equal(handle({ ...owner, text }), undefined, JSON.stringify(text));
  }
  assert.equal(status.mock.callCount(), 0);
  assert.equal(last.mock.callCount(), 0);
  assert.equal(onPaired.mock.callCount(), 0);
  assert.equal(onPairRequest.mock.callCount(), 0);
  assert.equal(approve(code), false);

  const verifier = verifierFrom(handle({ ...owner, text: ` \t/PAIR  \t${code.toLowerCase()} \n` }));
  assert.deepEqual(onPairRequest.mock.calls.map(call => call.arguments), [[]]);
  assert.equal(onPaired.mock.callCount(), 0);
  assert.equal(approve(code), false);
  assert.equal(approve(`0${verifier.slice(1)}`), false);
  assert.equal(approve(`è${verifier.slice(1)}`), false);
  assert.equal(handle({ ...owner, text: `/telegram-approve ${verifier}` }), undefined);
  for (const text of commands) {
    assert.equal(handle({ ...owner, text }), undefined);
  }
  assert.equal(status.mock.callCount(), 0);
  assert.equal(last.mock.callCount(), 0);
  assert.equal(onPaired.mock.callCount(), 0);
  assert.equal(approve(verifier), true);
  assert.equal(approve(verifier), false);
  assert.equal(onPaired.mock.callCount(), 1);

  for (const sender of [{ ...owner, chatId: 303 }, { ...owner, userId: 404 }]) {
    for (const text of [...commands, pair]) {
      assert.equal(handle({ ...sender, text }), undefined);
    }
  }
  for (const text of ['/stop', 'scrivi un prompt', '/status extra', '/status ', '/last@bot', '/HELP']) {
    assert.equal(handle({ ...owner, text }), undefined);
  }
  assert.equal(status.mock.callCount(), 0);
  assert.equal(last.mock.callCount(), 0);

  for (const text of ['/start', '/help']) {
    const help = handle({ ...owner, text });
    assert.ok(help?.includes('sola lettura'));
    assert.ok(help.includes('/status') && help.includes('/last'));
  }
  assert.equal(handle({ ...owner, text: '/status' }), 'Pi inattivo');
  assert.equal(handle({ ...owner, text: '/last' }), 'Ultimo risultato 🐱');
  assert.equal(status.mock.callCount(), 1);
  assert.equal(last.mock.callCount(), 1);
});

test('another /pair cannot replace the pending candidate', (t) => {
  const onPaired = t.mock.fn();
  const onPairRequest = t.mock.fn();
  const { code, handle, approve } = createObserver({ status: () => 'Inattivo', last: uncalled, onPaired, onPairRequest });
  const text = `/pair ${code}`;
  const outsider = { chatId: 303, userId: 404 };
  const verifier = verifierFrom(handle({ ...owner, text }));
  assert.equal(handle({ ...owner, text }), undefined);
  assert.equal(handle({ ...outsider, text }), undefined);
  assert.equal(handle({ ...outsider, text: '/status' }), undefined);
  assert.equal(handle({ ...outsider, text: '/last' }), undefined);
  assert.equal(onPairRequest.mock.callCount(), 1);
  assert.equal(approve(verifier), true);
  assert.equal(handle({ ...owner, text }), undefined);
  assert.equal(handle({ ...outsider, text }), undefined);
  assert.equal(handle({ ...outsider, text: '/status' }), undefined);
  assert.equal(handle({ ...owner, text: '/status' }), 'Inattivo');
  assert.equal(onPaired.mock.callCount(), 1);
});

test('pairing expires at five minutes without expiring an existing binding', (t) => {
  let now = 1_000;
  t.mock.method(Date, 'now', () => now);
  const onPaired = t.mock.fn();
  const onPairRequest = t.mock.fn();
  const callbacks = { status: () => 'Inattivo', last: uncalled, onPaired, onPairRequest };
  const active = createObserver(callbacks);
  const pending = createObserver(callbacks);
  const expired = createObserver(callbacks);
  assert.equal(active.expiresAt, 301_000);
  now = active.expiresAt - 1;
  const activeVerifier = verifierFrom(active.handle({ ...owner, text: `/pair ${active.code}` }));
  const pendingVerifier = verifierFrom(pending.handle({ ...owner, text: `/pair ${pending.code}` }));
  assert.equal(active.approve(activeVerifier), true);
  now = expired.expiresAt;
  assert.equal(pending.approve(pendingVerifier), false);
  assert.equal(pending.handle({ ...owner, text: '/status' }), undefined);
  assert.equal(expired.handle({ ...owner, text: `/pair ${expired.code}` }), undefined);
  assert.equal(expired.handle({ ...owner, text: '/status' }), undefined);
  assert.equal(active.handle({ ...owner, text: '/status' }), 'Inattivo');
  assert.equal(onPairRequest.mock.callCount(), 2);
  assert.equal(onPaired.mock.callCount(), 1);
});

test('/last defaults to off and is omitted from help', () => {
  const { code, handle, approve } = createObserver({
    status: uncalled,
    onPairRequest: () => {},
    onPaired: () => {},
  });
  assert.equal(handle({ ...owner, text: '/last' }), undefined);
  assert.equal(approve(verifierFrom(handle({ ...owner, text: `/pair ${code}` }))), true);
  assert.equal(handle({ ...owner, text: '/last' }), 'La condivisione delle risposte non è attiva.');
  for (const text of ['/start', '/help']) {
    const help = handle({ ...owner, text });
    assert.ok(help?.includes('/status'));
    assert.ok(!help.includes('/last'));
  }
});

test('reply cap counts UTF-16 and does not split a surrogate pair', () => {
  const limit = 3900;
  const notice = '\n\n[Messaggio troncato]';
  const exactFit = '🐱'.repeat(limit / 2);
  const prefix = 'è'.repeat(limit - notice.length - 1);
  let result = exactFit;
  const { code, handle, approve } = createObserver({
    status: () => result,
    last: () => result,
    onPairRequest: () => {},
    onPaired: () => {},
  });
  assert.equal(approve(verifierFrom(handle({ ...owner, text: `/pair ${code}` }))), true);

  for (const text of ['/status', '/last']) {
    result = exactFit;
    assert.equal(handle({ ...owner, text }), exactFit);
    result = `${prefix}🐱${'à'.repeat(50)}`;
    const reply = handle({ ...owner, text });
    assert.ok(reply && reply.length <= limit && reply.isWellFormed());
    assert.equal(reply, prefix + notice);
    result = 'Testo \uD800 non valido';
    assert.equal(handle({ ...owner, text }), 'Testo � non valido');
  }
});
