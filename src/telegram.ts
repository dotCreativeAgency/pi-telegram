import timers from "node:timers/promises";

export type TelegramMessage = { chatId: number; userId: number; text: string };
export type TelegramKeyboardReply = { text: string; keyboard: { text: string; callback_data: string }[][] };
export type TelegramReply = string | { filename: string; text: string } | TelegramKeyboardReply;
export type SendTelegramReply = (reply: TelegramReply, cancel?: AbortSignal) => Promise<void>;
export type StartTelegramTyping = (cancel: AbortSignal) => void;
export type TelegramTypingResult = "accepted" | "unconfirmed" | number;

class TelegramError extends Error {}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function errorStatus(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599;
}

function updateId(value: unknown): number {
  const id = object(value)?.update_id;
  return positiveId(id) && id < Number.MAX_SAFE_INTEGER ? id : 0;
}

function isDirectMessage(message: Record<string, unknown>): boolean {
  return !message.is_topic_message && !message.is_automatic_forward && ![
    "forward_origin", "forward_from", "forward_from_chat", "forward_from_message_id",
    "forward_signature", "forward_sender_name", "forward_date", "via_bot", "sender_chat",
    "message_thread_id", "direct_messages_topic", "business_connection_id", "sender_business_bot",
  ].some(field => field in message);
}

function privateText(update: unknown): TelegramMessage | undefined {
  const message = object(object(update)?.message);
  const chat = object(message?.chat);
  const user = object(message?.from);
  if (!message || chat?.type !== "private" || user?.is_bot !== false ||
      !positiveId(chat.id) || chat.id !== user.id ||
      typeof message.text !== "string" || !message.text ||
      "edit_date" in message || !isDirectMessage(message)) return;

  return { chatId: chat.id, userId: chat.id, text: message.text };
}

function validCallbackData(data: unknown): data is string {
  return typeof data === "string" && data.length > 0 && data.length <= 64 &&
    data.isWellFormed() && Buffer.byteLength(data) <= 64;
}

function keyboardMarkup(keyboard: unknown): TelegramKeyboardReply["keyboard"] | undefined {
  if (!Array.isArray(keyboard)) return;
  const rows: TelegramKeyboardReply["keyboard"] = [];
  for (const row of keyboard) {
    if (!Array.isArray(row) || !row.length) return;
    const buttons: TelegramKeyboardReply["keyboard"][number] = [];
    for (const item of row) {
      const button = object(item);
      if (typeof button?.text !== "string" || !button.text || !validCallbackData(button.callback_data)) return;
      buttons.push({ text: button.text, callback_data: button.callback_data });
    }
    rows.push(buttons);
  }
  return rows;
}

function privateCallback(value: unknown, botId: number) {
  const callback = object(value);
  if (!callback || typeof callback.id !== "string" || !callback.id || !validCallbackData(callback.data) ||
      "inline_message_id" in callback || "game_short_name" in callback) return;

  const message = object(callback.message);
  const chat = object(message?.chat);
  const sender = object(message?.from);
  const user = object(callback.from);
  if (!message || !positiveId(message.message_id) || !positiveId(message.date) ||
      sender?.id !== botId || sender.is_bot !== true || chat?.type !== "private" ||
      !positiveId(chat.id) || user?.is_bot !== false || user.id !== chat.id || !isDirectMessage(message)) return;

  return { id: callback.id, messageId: message.message_id, query: { chatId: chat.id, userId: chat.id, data: callback.data } };
}

export async function runTelegram(token: string, options: {
  signal: AbortSignal;
  onReady: (username: string) => void;
  onMessage: (message: TelegramMessage, send: SendTelegramReply, startTyping: StartTelegramTyping) => TelegramReply | undefined;
  onCallback?: (query: { chatId: number; userId: number; data: string }, send: SendTelegramReply) => TelegramReply | undefined;
  onRetry: (message: string) => void;
  onTypingResult?: (status: TelegramTypingResult) => void;
}): Promise<void> {
  const { signal, onReady, onMessage, onCallback, onRetry, onTypingResult } = options;
  const background = new AbortController();
  const backgroundSignal = AbortSignal.any([signal, background.signal]);

  async function request(method: "getMe" | "getUpdates" | "sendMessage" | "sendDocument" | "sendChatAction" |
    "answerCallbackQuery" | "editMessageText", params: object, timeout: number, active = signal) {
    const multipart = params instanceof FormData;
    for (let backoff = 1000; ; backoff = Math.min(backoff * 2, 30_000)) {
      active.throwIfAborted();
      let status = 0;
      let incomplete = false;
      let body: Record<string, unknown> | undefined;
      try {
        const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
          method: "POST",
          redirect: "error",
          headers: multipart ? undefined : { "content-type": "application/json" },
          body: multipart ? params : JSON.stringify(params),
          signal: AbortSignal.any([active, AbortSignal.timeout(timeout)]),
        });
        status = response.status;
        body = object(await response.json());
      } catch {
        // Fetch and JSON errors can contain the token or server-controlled text.
        incomplete = true;
      }
      active.throwIfAborted();
      if (method === "answerCallbackQuery") return;

      const code = body?.ok === false ? body.error_code : undefined;
      if (method === "sendChatAction") {
        const accepted = status >= 200 && status < 300 && body?.ok === true && body.result === true;
        onTypingResult?.(accepted ? "accepted" : errorStatus(code) ? code : errorStatus(status) ? status : "unconfirmed");
        return accepted;
      }
      if (status >= 200 && status < 300 && body?.ok === true && "result" in body) return body.result;
      // Do not retry an edit or send a replacement menu if its state may already have advanced.
      if (method === "editMessageText") throw new TelegramError("Telegram could not edit the keyboard reply");
      const hasCode = (value: number) => status === value || code === value;
      if (hasCode(409)) throw new TelegramError("Telegram polling conflict");
      if (hasCode(401) || hasCode(404)) throw new TelegramError("Telegram rejected the bot token");
      if (hasCode(403)) throw new TelegramError("Telegram request forbidden");
      if (hasCode(429)) {
        const seconds = object(body?.parameters)?.retry_after;
        const wait = positiveId(seconds) ? Math.min(seconds * 1000, 2_147_483_647) : 0;
        onRetry("Telegram rate limited; retrying");
        await timers.setTimeout(Math.max(backoff, wait), undefined, { signal: active });
      } else if (hasCode(408) || (typeof code === "number" && code >= 500) || status >= 500 ||
          (incomplete && status < 300)) {
        onRetry("Telegram temporarily unavailable; retrying");
        await timers.setTimeout(backoff, undefined, { signal: active });
      } else {
        throw new TelegramError("Invalid or unsuccessful Telegram response");
      }
    }
  }

  async function typeInChat(chatId: number, cancel: AbortSignal) {
    const active = AbortSignal.any([backgroundSignal, cancel]);
    try {
      let wait = 500;
      while (!active.aborted) {
        await timers.setTimeout(wait, undefined, { signal: active, ref: false });
        const started = performance.now();
        if (!await request("sendChatAction", { chat_id: chatId, action: "typing" }, 2000, active)) return;
        wait = Math.max(1, started + 4000 - performance.now());
      }
    } catch {
      // Typing is best effort; failures must not affect polling or replies.
    }
  }

  async function poll(offset: number, timeout: number): Promise<unknown[]> {
    const result = await request("getUpdates", {
      offset, timeout, allowed_updates: onCallback ? ["message", "callback_query"] : ["message"],
      ...(offset === -1 ? { limit: 1 } : {}),
    }, timeout ? 35_000 : 10_000);
    if (!Array.isArray(result)) throw new TelegramError("Invalid Telegram updates");
    return result;
  }

  try {
    signal.throwIfAborted();
    if (!/^[A-Za-z0-9:_-]+$/.test(token)) throw new TelegramError("Invalid Telegram bot token");
    const bot = object(await request("getMe", {}, 10_000));
    if (bot?.is_bot !== true || !positiveId(bot.id) || typeof bot.username !== "string" ||
        !/^[A-Za-z0-9_]{1,32}$/.test(bot.username)) throw new TelegramError("Invalid Telegram bot identity");

    const backlog = await poll(-1, 0);
    let offset = backlog.reduce<number>((next, update) => {
      const id = updateId(update);
      return id ? Math.max(next, id + 1) : next;
    }, 0);
    signal.throwIfAborted();
    onReady(bot.username);

    let sending = Promise.resolve();
    let queued = 0;
    function queueReply(chatId: number, reply: TelegramReply, cancel?: AbortSignal, messageId?: number): Promise<void> {
      if (queued >= 16) return Promise.reject(new TelegramError("Telegram reply queue full"));
      const details = object(reply);
      const text = typeof reply === "string" ? reply : details?.text;
      const isKeyboard = details && "keyboard" in details;
      const keyboard = isKeyboard ? keyboardMarkup(details.keyboard) : undefined;
      const filename = isKeyboard ? undefined : details?.filename;
      const isDocument = typeof reply !== "string" && !isKeyboard;
      if (isKeyboard && (!keyboard || typeof text !== "string")) {
        return Promise.reject(new TelegramError("Invalid Telegram keyboard reply"));
      }
      if (typeof text !== "string" || (isDocument &&
        (typeof filename !== "string" || !/^[A-Za-z0-9_-]+\.txt$/.test(filename)))) {
        return Promise.reject(new TelegramError("Invalid Telegram document reply"));
      }
      if (isDocument && Buffer.byteLength(text) > 8 * 1024 * 1024) {
        return Promise.reject(new TelegramError("Telegram document exceeds 8 MiB"));
      }
      const deadline = AbortSignal.timeout(isDocument ? 20_000 : 8000);
      const active = AbortSignal.any(cancel ? [signal, cancel, deadline] : [signal, deadline]);
      queued++;
      const pending = sending.then(async () => {
        // shortcut: a lost response can duplicate a reply on retry; switch to at-most-once sends if needed.
        if (typeof filename === "string") {
          active.throwIfAborted();
          const form = new FormData();
          form.set("chat_id", String(chatId));
          form.set("document", new Blob([text], { type: "text/plain;charset=utf-8" }), filename);
          await request("sendDocument", form, 10_000, active);
        } else {
          const params = {
            chat_id: chatId, text, link_preview_options: { is_disabled: true },
            ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
          };
          if (keyboard && messageId !== undefined) {
            await request("editMessageText", { ...params, message_id: messageId }, 4000, active);
          } else {
            await request("sendMessage", params, 4000, active);
          }
        }
      }).finally(() => { queued--; });
      sending = pending.catch(() => {});
      return pending;
    }

    while (!signal.aborted) {
      const updates = await poll(offset, 25);
      const seen = new Set<number>();
      let next = offset;
      for (const update of updates) {
        signal.throwIfAborted();
        const id = updateId(update);
        if (!id || id < offset || seen.has(id)) continue;
        seen.add(id);
        next = Math.max(next, id + 1);
        const envelope = object(update);
        if (envelope && "callback_query" in envelope) {
          if (!onCallback) continue;
          const callback = privateCallback(envelope.callback_query, bot.id);
          if (!callback) continue;
          const { id: callbackId, messageId, query } = callback;
          const { chatId } = query;
          void request("answerCallbackQuery", { callback_query_id: callbackId }, 1000, backgroundSignal).catch(() => {});
          const send: SendTelegramReply = (reply, cancel) => queueReply(chatId, reply, cancel, messageId);
          const reply = onCallback(query, send);
          if (reply !== undefined) void send(reply).catch(() => {});
          continue;
        }
        const message = privateText(update);
        if (!message) continue;
        const chatId = message.chatId;
        const send: SendTelegramReply = (reply, cancel) => queueReply(chatId, reply, cancel);
        let typingStarted = false;
        const startTyping: StartTelegramTyping = cancel => {
          if (typingStarted || cancel.aborted) return;
          typingStarted = true;
          void typeInChat(chatId, cancel);
        };
        const reply = onMessage(message, send, startTyping);
        if (reply !== undefined) void send(reply).catch(() => {});
      }
      offset = next;
    }
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof TelegramError) throw error;
    throw new TelegramError("Telegram observer failed");
  } finally {
    background.abort();
  }
}
