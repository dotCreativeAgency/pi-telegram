import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { TelegramMessage } from './telegram.ts';

const MAX_REPLY_LENGTH = 3900;
const TRUNCATION_NOTICE = '\n\n[Messaggio troncato]';
const PAIR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const APPROVE_COMMAND = 'telegram-approve';

export function capReply(text: string): string {
  if (text.length <= MAX_REPLY_LENGTH) return text.toWellFormed();
  // shortcut: tronca in un solo messaggio; suddividi solo se serve inviare il testo completo.
  const prefix = text.slice(0, MAX_REPLY_LENGTH - TRUNCATION_NOTICE.length);
  return prefix.replace(/[\uD800-\uDBFF]$/u, '').toWellFormed() + TRUNCATION_NOTICE;
}

export function createObserver({ status, last, onPaired, onPairRequest }: {
  status: () => string;
  last?: () => string;
  onPaired: () => void;
  onPairRequest: () => void;
}) {
  // 50 bit per il codice remoto; il PIN più corto si accetta solo dal terminale.
  const code = Array.from(randomBytes(10), byte => PAIR_ALPHABET[byte & 31]).join('');
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const pairCode = Buffer.from(code);
  const help = `Modalità di sola lettura.\n/status — Stato di Pi\n${last ? '/last — Ultimo risultato\n' : ''}/help — Mostra i comandi`;
  let paired: { chatId: number; userId: number } | undefined;
  let pending: { chatId: number; userId: number; verifier: string } | undefined;

  function approve(verifier: string): boolean {
    if (!pending || Date.now() >= expiresAt || verifier.length !== pending.verifier.length) return false;
    const input = Buffer.from(verifier);
    const expected = Buffer.from(pending.verifier);
    if (input.length !== expected.length || !timingSafeEqual(input, expected)) return false;
    paired = { chatId: pending.chatId, userId: pending.userId };
    pending = undefined;
    onPaired();
    return true;
  }

  function handle({ chatId, userId, text }: TelegramMessage): string | undefined {
    if (!paired) {
      if (pending || Date.now() >= expiresAt) return;
      const value = /^\/pair[ \t]+([a-z0-9]+)$/i.exec(text.trim())?.[1];
      if (value?.length !== pairCode.length || !timingSafeEqual(Buffer.from(value.toUpperCase()), pairCode)) return;
      const verifier = String(randomInt(100_000, 1_000_000));
      pending = { chatId, userId, verifier };
      onPairRequest();
      return `Per confermare, digita nel terminale Pi: /${APPROVE_COMMAND} ${verifier}\nPoi invia /status qui.`;
    }

    if (chatId !== paired.chatId || userId !== paired.userId) return;
    switch (text) {
      case '/start':
      case '/help':
        return help;
      case '/status':
        return capReply(status());
      case '/last':
        return last ? capReply(last()) : 'La condivisione delle risposte non è attiva.';
      default:
        return undefined;
    }
  }

  return {
    code, expiresAt, handle, approve,
    isPaired: ({ chatId, userId }: Pick<TelegramMessage, 'chatId' | 'userId'>) =>
      paired?.chatId === chatId && paired.userId === userId,
  };
}
