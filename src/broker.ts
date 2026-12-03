import type { Interface } from "node:readline";
import { APPROVE_COMMAND, capReply, createObserver } from "./observer.ts";
import { createRemote } from "./remote.ts";
import { runTelegram } from "./telegram.ts";
import type { Worker } from "./worker.ts";

export async function runBroker({ token, signal, terminal, notice, start, interactiveStatus }: {
  token: string;
  signal: AbortSignal;
  terminal: Interface;
  notice: (message: string) => void;
  start: (signal: AbortSignal) => Promise<Worker>;
  interactiveStatus: () => Promise<string>;
}) {
  const local = new AbortController();
  const active = AbortSignal.any([signal, local.signal]);
  const remote = createRemote({ start, interactiveStatus });
  let observer: ReturnType<typeof createObserver> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let retryReported = false;

  function approve(line: string) {
    const [command, verifier, extra] = line.trim().split(/\s+/);
    if (!active.aborted && command === `/${APPROVE_COMMAND}` && verifier && !extra && !observer?.approve(verifier)) {
      notice("Conferma non valida o scaduta.");
    }
  }
  terminal.on("line", approve);
  try {
    await runTelegram(token, {
      signal: active,
      onReady(username) {
        retryReported = false;
        observer = createObserver({
          status: () => "Usa /status dopo l’abbinamento.",
          onPairRequest: () => notice("Conferma in questo riquadro con il comando che hai ricevuto nella tua chat."),
          onPaired() {
            clearTimeout(expiry);
            notice("Abbinamento completato. Invia /help su Telegram.");
          },
        });
        notice(`Apri @${username} e invia in privato /pair ${observer.code} (entro 5 minuti).`);
        expiry = setTimeout(() => {
          notice("Codice scaduto. Riavvia il servizio per riprovare.");
          local.abort();
        }, Math.max(0, observer.expiresAt - Date.now()));
      },
      onMessage(message, send) {
        if (observer?.isPaired(message)) return remote.handle(message.text, (text, cancel) => send(capReply(text), cancel));
        return observer?.handle(message);
      },
      onRetry() {
        if (retryReported) return;
        retryReported = true;
        notice("Telegram temporaneamente non disponibile. Riprovo…");
      },
    });
  } finally {
    local.abort();
    clearTimeout(expiry);
    terminal.off("line", approve);
    // Retry once on shutdown if the daemon did not confirm removal.
    await remote.close().catch(() => remote.close());
  }
}
