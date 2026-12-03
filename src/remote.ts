import { UnclosedWorkerError, type Worker } from './worker.ts';

type Send = (text: string, cancel?: AbortSignal) => Promise<void>;
type Task = { running: boolean; stop?: 'pending' | 'done' };
type Session = {
  controller: AbortController;
  ready: Promise<Worker>;
  worker?: Worker;
  task?: Task;
  closing?: Promise<void> | 'failed';
};

const help = '/new demo — Avvia una sessione Telegram separata\n/stop — Interrompe il prompt in corso\n/close — Chiude la sessione Telegram o ne annulla l’avvio\n/status — Mostra lo stato di Pi interattivo e del worker Telegram';
const closeFailure = 'Chiusura del worker non confermata.';

async function deliver(send: Send, text: string, cancel?: AbortSignal): Promise<void> {
  try {
    await send(text, cancel);
  } catch {
    // Transport failures must not change worker state or leak error details.
  }
}

export function createRemote({ start, interactiveStatus }: {
  start: (signal: AbortSignal) => Promise<Worker>;
  interactiveStatus: () => Promise<string>;
}) {
  let session: Session | undefined;
  let shutdown = false;

  function open(send: Send): void {
    const controller = new AbortController();
    const ready = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return start(controller.signal);
    });
    const current: Session = { controller, ready };
    session = current;
    void ready.then(worker => {
      current.worker = worker;
      if (!current.closing) return deliver(send, `Worker Telegram pronto (${worker.model}).`, current.controller.signal);
    }, error => {
      if (current.closing) return;
      if (error instanceof UnclosedWorkerError) {
        current.closing = 'failed';
        return deliver(send, `${closeFailure} Riprova con /close.`);
      }
      session = undefined;
      return deliver(send, 'Impossibile avviare il worker Telegram.');
    });
  }

  function closeSession(current: Session): Promise<void> {
    if (current.closing && current.closing !== 'failed') return current.closing;
    // Start owns cleanup until it returns a worker, even if cancellation has already been requested.
    const closing = (async () => {
      try {
        const worker = await current.ready.catch(async error => {
          if (error instanceof UnclosedWorkerError) await error.retryCleanup();
        });
        await worker?.close();
        session = undefined;
      } catch {
        current.closing = 'failed';
        throw new Error(closeFailure);
      }
    })();
    current.closing = closing;
    current.controller.abort();
    return closing;
  }

  async function prompt(current: Session, worker: Worker, text: string, send: Send): Promise<void> {
    const task: Task = { running: true };
    current.task = task;
    let reply: string;
    try {
      reply = await worker.prompt(text);
    } catch {
      reply = 'Il prompt del worker non è riuscito.';
    }
    task.running = false;
    if (task.stop !== 'pending') current.task = undefined;
    if (!current.closing && !task.stop) await deliver(send, reply || 'Il worker non ha restituito testo.', current.controller.signal);
  }

  async function stopPrompt(current: Session, worker: Worker, task: Task, send: Send): Promise<void> {
    task.stop = 'pending';
    try {
      await worker.stop();
      task.stop = 'done';
    } catch {
      task.stop = undefined;
      if (!current.closing) void deliver(send, 'Impossibile interrompere il prompt del worker.');
    } finally {
      if (!task.running) current.task = undefined;
    }
  }

  function workerStatus(): string {
    if (!session) return 'non avviato';
    const { closing, worker, task } = session;
    const state = closing === 'failed' ? 'chiusura non confermata'
      : closing ? 'in chiusura'
      : !worker ? 'in avvio'
      : worker.alive === false ? 'non disponibile (usa /close)'
      : task ? 'occupato' : 'libero';
    return worker ? `${state}\nModello worker: ${worker.model}` : state;
  }

  async function report(send: Send): Promise<void> {
    const interactive = await Promise.resolve().then(interactiveStatus).catch(() => 'Stato non disponibile.');
    if (!shutdown) await deliver(send, `Pi interattivo:\n${interactive}\n\nWorker Telegram: ${workerStatus()}`);
  }

  function handle(text: string, send: Send): string | undefined {
    const input = text.trim();
    if (shutdown || !input) return;
    const current = session;
    const worker = current?.worker;
    if (/^\/new(?:\s|$)/.test(input)) {
      if (!/^\/new\s+demo$/.test(input)) return 'Uso: /new demo.';
      if (current) return 'Una sessione Telegram è già in avvio, attiva o in chiusura. Usa /close prima di /new.';
      open(send);
      return 'Avvio del worker Telegram…';
    }
    switch (input) {
      case '/start':
      case '/help':
        return help;
      case '/status':
        void report(send);
        return;
      case '/stop': {
        const task = current?.task;
        if (!current || current.closing || !worker || !task?.running) return 'Nessun prompt del worker in corso.';
        if (task.stop) return 'Interruzione del prompt già richiesta.';
        void stopPrompt(current, worker, task, send);
        return 'Interruzione del prompt in corso…';
      }
      case '/close':
        if (!current) return 'Nessuna sessione Telegram da chiudere.';
        if (current.closing && current.closing !== 'failed') return 'Chiusura del worker già in corso.';
        void closeSession(current).then(() => {
          if (!shutdown) return deliver(send, 'Worker Telegram chiuso.');
        }, () => {
          if (!shutdown) return deliver(send, `${closeFailure} Riprova con /close.`);
        });
        return 'Chiusura del worker Telegram in corso…';
      default:
        if (input.startsWith('/')) return 'Comando sconosciuto. Usa /help.';
        if (current?.closing) return 'Worker Telegram non disponibile. Usa /status o /close.';
        if (!current) return 'Avvia una sessione Telegram con /new demo.';
        if (!worker) return 'Il worker Telegram è ancora in avvio.';
        if (worker.alive === false) return 'Worker Telegram non disponibile. Usa /close.';
        if (current.task) return 'Il worker Telegram è occupato. Riprova quando ha finito.';
        void prompt(current, worker, text, send);
        return 'Prompt inviato al worker Telegram…';
    }
  }

  async function close(): Promise<void> {
    shutdown = true;
    if (session) await closeSession(session);
  }

  return { handle, close };
}
