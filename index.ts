import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import { isBotProfile, readToken, tokenPath } from "./src/config.ts";
import { exposeStatus } from "./src/interactive.ts";
import { createLiveSession } from "./src/live.ts";
import { APPROVE_COMMAND, createObserver } from "./src/observer.ts";
import { runTelegram, type TelegramTypingResult } from "./src/telegram.ts";

const WIDGET = "pi-telegram";

function statusReply(ctx: ExtensionContext): string {
  const model = ctx.model;
  return `Progetto: ${basename(ctx.cwd)}\nModello: ${model ? `${model.provider}/${model.id}` : "non selezionato"}\nStato: ${ctx.isIdle() ? "libero" : "occupato"}`;
}

function lastReply(ctx: ExtensionContext): string {
  if (!ctx.isIdle()) return "Pi è occupato. Riprova quando ha finito.";
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type !== "message" || entry.message.role !== "assistant" || entry.message.stopReason !== "stop") continue;
    const text = entry.message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim();
    if (text) return text;
  }
  return "Non ci sono ancora risposte completate da mostrare.";
}

export default function (pi: ExtensionAPI) {
  const live = createLiveSession(pi);
  let connection: {
    controller: AbortController;
    done: Promise<void>;
    approve: (verifier: string) => "approved" | "busy" | "invalid";
  } | undefined;
  let observing: Promise<() => Promise<void>> | undefined;
  let shuttingDown = false;

  pi.registerCommand("telegram-observe", {
    description: "Condividi solo lo stato di questa sessione con il servizio Telegram locale",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui" || shuttingDown || args.trim()) return;
      if (connection || observing) return ctx.ui.notify("Telegram è già collegato. Scollegalo prima con /telegram-off.", "info");
      const listener = exposeStatus(() => statusReply(ctx));
      observing = listener;
      try {
        await listener;
        if (observing === listener && !shuttingDown) ctx.ui.setStatus(WIDGET, "Telegram: solo stato (servizio locale)");
      } catch {
        if (observing === listener) observing = undefined;
        if (!shuttingDown) ctx.ui.notify("Socket Telegram non disponibile. Controlla che la cartella config sia privata (0700) e che non ci sia già un osservatore.", "error");
      }
    },
  });

  function connect(mode: "status" | "last" | "chat", ctx: ExtensionContext, profile?: string) {
    if (connection || observing) return ctx.ui.notify("Telegram è già in avvio o connesso. Usa /telegram-off per scollegarlo.", "info");

    const controller = new AbortController();
    const { signal } = controller;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let observer: ReturnType<typeof createObserver> | undefined;
    let enableMirror: (() => void) | undefined;
    const ui = ctx.ui;
    const status = () => statusReply(ctx);
    const retryArg = profile ?? (mode === "chat" ? "" : mode);
    if (mode === "last") ui.notify("Con /last il bot potrà leggere l’ultima risposta della sessione, anche precedente al collegamento.", "warning");
    if (mode === "chat") ui.notify("Telegram riceverà i nuovi prompt e risposte del terminale. La chat può usare gli strumenti attivi di Pi e consultare il ramo attivo con /history. Approva solo dalla tua chat privata.", "warning");
    ui.setWidget(WIDGET, ["Telegram: verifica del bot in corso…"]);
    const done = (async () => {
      let token: string;
      try {
        token = await readToken(profile);
      } catch {
        if (!signal.aborted) ui.notify(`Token non valido o non leggibile. Controlla ${tokenPath(profile)} (cartella privata, file personale con permessi 0600).`, "error");
        return;
      }
      if (signal.aborted) return;

      let retryReported = false;
      let lastTypingResult: TelegramTypingResult | undefined;
      await runTelegram(token, {
        signal,
        onReady(username) {
          retryReported = false;
          observer = createObserver({
            status,
            last: mode === "last" ? () => lastReply(ctx) : undefined,
            onPairRequest() {
              ui.setWidget(WIDGET, ["Telegram: conferma dal terminale con il comando ricevuto nella tua chat."]);
            },
            onPaired() {
              clearTimeout(expiry);
              ui.setWidget(WIDGET, undefined);
              ui.setStatus(WIDGET, `Telegram @${username}: ${mode === "chat" ? "chat completa + specchio" : "sola lettura"}`);
              enableMirror?.();
              enableMirror = undefined;
            },
          });
          ui.setWidget(WIDGET, [`Telegram: apri @${username} e invia in privato`, `/pair ${observer.code} (entro 5 minuti)`]);
          expiry = setTimeout(() => {
            ui.notify(`Codice Telegram scaduto. Usa /telegram-on${retryArg ? ` ${retryArg}` : ""} per riprovare.`, "warning");
            controller.abort();
          }, Math.max(0, observer.expiresAt - Date.now()));
        },
        onMessage(message, send, startTyping) {
          if (mode === "chat" && observer?.isPaired(message)) {
            return live.handle(message.text, ctx, status, send, signal, startTyping);
          }
          const reply = observer?.handle(message);
          if (mode === "chat" && reply !== undefined) {
            // Retain the pairing request's chat-bound sender, and recheck its identity at approval.
            enableMirror ??= () => {
              if (!signal.aborted && observer?.isPaired(message)) live.enableMirror(send, signal);
            };
          }
          return reply;
        },
        onCallback: mode === "chat" ? (query, send) => {
          if (observer?.isPaired(query)) return live.handleCallback(query.data, ctx, send, signal);
        } : undefined,
        onTypingResult(result) {
          if (result === lastTypingResult) return;
          lastTypingResult = result;
          if (result === "accepted") ui.notify("Telegram ha accettato l’indicatore «sta scrivendo…».", "info");
          else {
            const detail = result === "unconfirmed" ? "nessuna conferma" : `codice ${result}`;
            ui.notify(`Indicatore «sta scrivendo…» non confermato da Telegram (${detail}).`, "warning");
          }
        },
        onRetry() {
          if (retryReported) return;
          retryReported = true;
          ui.notify("Telegram temporaneamente non disponibile. Riprovo…", "warning");
        },
      });
    })().catch(error => {
      if (!signal.aborted) ui.notify(`Telegram: ${error.message}`, "error");
    }).finally(() => {
      controller.abort();
      clearTimeout(expiry);
      if (mode === "chat") live.reset();
      ui.setWidget(WIDGET, undefined);
      ui.setStatus(WIDGET, undefined);
      connection = undefined;
    });
    connection = {
      controller,
      done,
      approve(verifier) {
        if (signal.aborted) return "invalid";
        // During compaction the TUI can buffer prompts without emitting an input event.
        if (mode === "chat" && !ctx.isIdle()) return "busy";
        return observer?.approve(verifier) ? "approved" : "invalid";
      },
    };
  }

  pi.registerCommand("telegram-on", {
    description: "Abilita Telegram con il bot predefinito o un profilo (status o last per la sola lettura)",
    handler: (args, ctx) => {
      if (ctx.mode !== "tui" || shuttingDown) return;
      const arg = args.trim();
      if (!arg) return connect("chat", ctx);
      if (arg === "status" || arg === "last") return connect(arg, ctx);
      if (isBotProfile(arg)) return connect("chat", ctx, arg);
      ctx.ui.notify("Usa /telegram-on [nome], /telegram-on status o /telegram-on last. Non incollare il token in Pi.", "warning");
    },
  });

  pi.registerCommand(APPROVE_COMMAND, {
    description: "Conferma dal terminale l’abbinamento Telegram",
    handler: (args, ctx) => {
      if (ctx.mode !== "tui" || shuttingDown) return;
      const result = connection?.approve(args.trim());
      if (result === "busy") ctx.ui.notify("Aspetta che Pi sia libero e ripeti la conferma Telegram.", "warning");
      else if (result !== "approved") ctx.ui.notify("Conferma Telegram non valida o scaduta.", "warning");
    },
  });

  async function disconnect() {
    const active = connection;
    active?.controller.abort();
    await active?.done;
    if (observing) {
      const listener = observing;
      observing = undefined;
      const stop = await listener.catch(() => undefined);
      await stop?.();
    }
  }

  pi.registerCommand("telegram-off", {
    description: "Scollega Telegram e revoca l’abbinamento per questa sessione",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") return;
      if (args.trim()) return ctx.ui.notify("Usa /telegram-off senza argomenti.", "warning");
      await disconnect();
      ctx.ui.setStatus(WIDGET, undefined);
      ctx.ui.notify("Telegram scollegato.", "info");
    },
  });
  pi.on("session_shutdown", async () => {
    shuttingDown = true;
    await disconnect();
  });
}
