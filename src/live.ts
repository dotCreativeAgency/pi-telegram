import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import timers from 'node:timers/promises';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import type { ContextEditEntry, ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';
import { capReply } from './observer.ts';
import type { SendTelegramReply, StartTelegramTyping, TelegramKeyboardReply, TelegramReply } from './telegram.ts';

const PREFLIGHT_TIMEOUT = 25_000;
const WIRE_PREFIX = '\u2063pi-telegram:';
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_REPLY_LENGTH = 3900;
const MENU_TTL = 5 * 60_000;
const PAGE_SIZE = 8;
const help = 'Chat con questa sessione Pi: invia un messaggio di testo quando Pi è libero.\n/status — Stato di Pi\n/history — Cronologia testuale del ramo attivo\n/model [provider/id] — Mostra o cambia il modello della sessione\n/thinking — Scegli il livello di ragionamento\n/stop — Interrompe il lavoro in corso in Pi';
const unconfirmed = 'Non è stato possibile confermare la richiesta a Pi.';
const busy = 'Pi è occupato. Riprova quando ha finito.';
const modelUsage = 'Uso: /model <provider/id>';
const modelFailed = 'Non è stato possibile cambiare il modello di Pi.';
const menuFailed = 'Non è stato possibile leggere i modelli o il livello di ragionamento di Pi.';
const staleMenu = 'Menu non più valido. Usa /model o /thinking.';

type Model = NonNullable<ExtensionContext['model']>;
type ThinkingLevel = ReturnType<typeof getSupportedThinkingLevels>[number];
const modelRef = ({ provider, id }: Model) => `${provider}/${id}`;
const modelKey = ({ provider, id }: Model) => `${provider}\0${id}`;

type Catalogue = Map<string, Model | undefined>;
function availableModels(ctx: ExtensionContext): Catalogue {
  const scope = new Set(ctx.scopedModels.map(({ model }) => modelKey(model)));
  const models: Catalogue = new Map();
  for (const model of ctx.modelRegistry.getAvailable()) {
    if (scope.size && !scope.has(modelKey(model))) continue;
    const ref = modelRef(model);
    // A slash can be part of an ID. Do not select ambiguous references.
    models.set(ref, models.has(ref) ? undefined : model);
  }
  return models;
}

type ProviderPage = { type: 'providers'; page: number };
type ModelPage = { type: 'models'; provider: string; page: number; back: ProviderPage };
type ThinkingPage = { type: 'thinking'; back: ModelPage | ProviderPage };
type MenuView = ProviderPage | ModelPage | ThinkingPage;
type MenuAction = MenuView
  | { type: 'selectModel'; ref: string; back: ModelPage }
  | { type: 'selectThinking'; key: string; level: ThinkingLevel; view: ThinkingPage };
type Menu = { expiresAt: number; actions: Map<string, MenuAction> };
const providers: ProviderPage = { type: 'providers', page: 0 };

function eligibleCurrent(model: Model, models: Catalogue): Model | undefined {
  const eligible = models.get(modelRef(model));
  return eligible && modelKey(eligible) === modelKey(model) ? eligible : undefined;
}

function thinkingLevels(model: Model, models: Catalogue): ThinkingLevel[] {
  const eligible = eligibleCurrent(model, models);
  if (!eligible) return [];
  const levels = getSupportedThinkingLevels(model);
  if (eligible === model) return levels;
  const availableLevels = getSupportedThinkingLevels(eligible);
  return levels.filter(level => availableLevels.includes(level));
}

type ReplyTarget = { send: SendTelegramReply; signal: AbortSignal };

type Pending = ReplyTarget & {
  text: string;
  wire: string;
  phase: 'preflight' | 'admitted' | 'initialUser' | 'answer' | 'followUp';
  cancelStart: boolean;
  typing: AbortController;
  deadline: number;
  answerId?: string;
  timer?: ReturnType<typeof setTimeout>;
  release: () => void;
};

function visibleText(content: string | readonly { type: string; text?: string }[]): string {
  return typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function persistedAssistant(ctx: ExtensionContext, id: string) {
  const entry = ctx.sessionManager.getEntry(id);
  return entry?.type === 'message' && entry.message.role === 'assistant' ? entry.message : undefined;
}

function transcript(branch: SessionEntry[], entries: SessionEntry[], userLabel: string): string | null {
  const edits = new Map<string, ContextEditEntry['replacement']>();
  for (const entry of branch) {
    if (entry.type === 'context_edit') edits.set(entry.targetId, entry.replacement);
  }
  const parts: string[] = [];
  let bytes = 0;
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const { message } = entry;
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const edit = edits.get(entry.id);
    if (edit === null) continue;
    const text = visibleText(edit?.content ?? message.content);
    if (!text.trim()) continue;
    const part = `${parts.length ? '\n\n' : ''}${message.role === 'user' ? userLabel : 'Pi'}:\n${text}`;
    bytes += Buffer.byteLength(part);
    if (bytes > MAX_DOCUMENT_BYTES) return null;
    parts.push(part);
  }
  return parts.join('');
}

export function historyMessages(ctx: ExtensionContext): string[] {
  const branch = ctx.sessionManager.getBranch();
  const snapshot = transcript(branch, branch, 'Utente');
  if (snapshot === null) return ['La cronologia supera il limite di 8 MiB e non è stata inviata.'];
  const text = snapshot.toWellFormed();
  const size = MAX_REPLY_LENGTH - 40; // Leave room for the numbering header.
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const newline = text.slice(start, end).lastIndexOf('\n');
      if (newline >= size / 2) end = start + newline + 1;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts.map((part, i) => `Cronologia Pi (${i + 1}/${parts.length})\n\n${part}`);
}

async function deliver({ send, signal }: ReplyTarget, reply: TelegramReply): Promise<void> {
  if (signal.aborted) return;
  try {
    await send(reply, signal);
  } catch {
    // Transport failures must not affect Pi or expose connection details.
  }
}

export function createLiveSession(pi: ExtensionAPI) {
  // In Pi 1.7.0 the prompt's lifecycle inherits the scope of sendUserMessage, including async preflight.
  const origin = new AsyncLocalStorage<Pending>();
  let resetController = new AbortController();
  let historyExport: AbortSignal | undefined;
  let pending: Pending | undefined;
  let changingModel = false;
  let terminalPreflightUntil = 0;
  let menu: Menu | undefined;
  let mirror: ReplyTarget | undefined;
  let submittedMirror: { target: ReplyTarget; text: string; scope: Pending | undefined } | undefined;
  let mirrorRun: {
    target: ReplyTarget;
    scope: Pending | undefined;
    baseline: string | null;
    skipFirstUser: boolean;
    lastTurnId?: string;
  } | undefined;

  function clearMirrorState(): void {
    submittedMirror = undefined;
    mirrorRun = undefined;
  }

  function submitMirror(ctx: ExtensionContext, text: string | undefined): void {
    if (!ctx.isIdle()) return;
    submittedMirror = text !== undefined && mirror && !mirror.signal.aborted
      ? { target: mirror, text, scope: origin.getStore() } : undefined;
  }

  function captureMirror(ctx: ExtensionContext, target: ReplyTarget, skipFirstUser: boolean): void {
    // Pi can drain a pre-existing queue without emitting another input event.
    if (ctx.hasPendingMessages()) return;
    mirrorRun = { target, scope: origin.getStore(), baseline: ctx.sessionManager.getLeafId(), skipFirstUser };
  }

  function settleMirror(ctx: ExtensionContext): void {
    const run = mirrorRun;
    if (!run || run.scope !== origin.getStore()) return;
    mirrorRun = undefined;
    // shortcut: skip interruptions before a persisted turn can verify the branch, add a user-entry anchor if needed.
    if (run.target !== mirror || run.target.signal.aborted || !run.lastTurnId) return;

    const branch = ctx.sessionManager.getBranch();
    const baseline = run.baseline === null ? -1 : branch.findIndex(entry => entry.id === run.baseline);
    const end = branch.findIndex(entry => entry.id === run.lastTurnId);
    // The run's last persisted turn must still be a descendant of the starting leaf.
    if ((run.baseline !== null && baseline < 0) || end <= baseline) return;

    let skipUser = run.skipFirstUser;
    let terminalUser = false;
    const entries = branch.slice(baseline + 1, end + 1).filter(entry => {
      if (entry.type !== 'message') return false;
      if (entry.message.role === 'user') {
        if (skipUser) {
          skipUser = false;
          return false;
        }
        terminalUser = true;
        return true;
      }
      return terminalUser && entry.message.role === 'assistant' &&
        (entry.message.stopReason === 'stop' || entry.message.stopReason === 'length');
    });
    const text = transcript(branch, entries, 'Terminale');
    if (text === null) void deliver(run.target, 'La conversazione supera il limite di 8 MiB e non è stata inviata.');
    else if (text) void deliver(run.target, text.length <= MAX_REPLY_LENGTH
      ? text.toWellFormed() : { filename: 'conversazione-pi.txt', text });
  }

  function clearSessionViews(): void {
    clearMirrorState();
    menu = undefined;
  }

  pi.on('session_tree', clearSessionViews);
  pi.on('session_start', clearSessionViews);

  function finish(current: Pending, reply?: TelegramReply): void {
    if (pending !== current) return;
    current.release();
    if (reply !== undefined) void deliver(current, reply);
  }

  function expire(current: Pending): void {
    current.cancelStart = true;
    finish(current, unconfirmed);
  }

  function canStart(current: Pending): boolean {
    if (current !== pending || current.cancelStart || current.signal.aborted) return false;
    if (performance.now() < current.deadline) return true;
    expire(current);
    return false;
  }

  function attributed(): Pending | undefined {
    const current = pending;
    if (!current || current.signal.aborted) return;
    const scoped = origin.getStore();
    if (scoped === current) return current;
    if (!scoped) finish(current, unconfirmed);
  }

  pi.on('input', ({ source, text, streamingBehavior }, ctx) => {
    if (source === 'interactive' && changingModel) {
      // Pi clears the editor before emitting input. Keep any draft typed since submission too.
      const draft = ctx.ui.getEditorText();
      ctx.ui.setEditorText(draft ? `${text}\n\n${draft}` : text);
      ctx.ui.notify('Cambio di modello in corso da Telegram. Invia di nuovo il prompt quando è terminato.', 'warning');
      return { action: 'handled' };
    }
    // shortcut: Pi has no public pending preflight API; bound the guard to 25 s until one is available.
    if (source === 'interactive' && !streamingBehavior && ctx.isIdle()) {
      terminalPreflightUntil = performance.now() + PREFLIGHT_TIMEOUT;
    }
    if (source !== 'extension' || !text.startsWith(WIRE_PREFIX)) {
      const local = source === 'interactive' && !/^[!/]/.test(text.trimStart());
      if (streamingBehavior) {
        // shortcut: drop the batch on untrusted queue input until Pi exposes per-message source.
        if (!local) clearMirrorState();
      } else submitMirror(ctx, local ? text : undefined);
      return;
    }
    const current = pending;
    if (current?.wire === text && canStart(current)) {
      // Pi drains agent_settled submissions from the settling run's async scope.
      if (origin.getStore() !== current) finish(current, unconfirmed);
      else if (current.phase === 'preflight') {
        current.phase = 'admitted';
        submitMirror(ctx, current.text);
        return { action: 'transform', text: current.text };
      }
    }
    return { action: 'handled' };
  });

  pi.on('before_agent_start', (event, ctx) => {
    terminalPreflightUntil = 0;
    mirrorRun = undefined;
    const submitted = submittedMirror;
    submittedMirror = undefined;
    const current = origin.getStore();
    const target = submitted && submitted.target === mirror && !submitted.target.signal.aborted &&
      submitted.scope === current && event.messageType === 'user' && event.prompt === submitted.text
      ? submitted.target : undefined;
    if (current?.phase === 'admitted' && event.messageType === 'user') {
      if (!canStart(current) || event.prompt !== current.text || event.images?.length) {
        ctx.abort();
        finish(current, unconfirmed);
      } else {
        current.phase = 'initialUser';
        if (target) captureMirror(ctx, target, true);
      }
      return;
    }
    if (target && (!current || current !== pending)) captureMirror(ctx, target, false);
    const active = attributed();
    if (active) finish(active, unconfirmed);
  });

  // Later start hooks can outlast preflight; Pi awaits agent_start before the first request.
  pi.on('agent_start', (_, ctx) => {
    const current = origin.getStore();
    if (current?.phase === 'initialUser' && !canStart(current)) ctx.abort();
  });

  pi.on('message_start', ({ message }, ctx) => {
    if (message.role === 'custom') {
      const current = attributed();
      // Initial extension context and a locally queued custom message share the same event.
      if (current?.phase === 'answer') current.phase = 'followUp';
      return;
    }
    if (message.role !== 'user') return;
    const scoped = origin.getStore();
    if (scoped?.phase === 'initialUser' && !canStart(scoped)) {
      if (!ctx.signal?.aborted) ctx.abort();
      return;
    }
    const current = attributed();
    if (!current) return;
    if (current.phase === 'answer' || current.phase === 'followUp') {
      current.phase = 'followUp';
      return;
    }
    const { content } = message;
    if (current.phase !== 'initialUser' || (typeof content !== 'string' && content.some(block => block.type !== 'text')) ||
        visibleText(content) !== current.text) {
      finish(current, unconfirmed);
      return;
    }
    clearTimeout(current.timer);
    current.phase = 'answer';
  });

  pi.on('turn_end', ({ messageEntryId }, ctx) => {
    const run = mirrorRun;
    if (run && run.scope === origin.getStore() && persistedAssistant(ctx, messageEntryId)) run.lastTurnId = messageEntryId;
    const current = attributed();
    if (!current || current.phase === 'followUp') return;
    if (current.phase !== 'answer') {
      finish(current, unconfirmed);
      return;
    }
    const message = persistedAssistant(ctx, messageEntryId);
    if ((message?.stopReason === 'stop' || message?.stopReason === 'length') &&
        message.content.some(block => block.type === 'text' && block.text.trim())) current.answerId = messageEntryId;
  });

  function settleRemote(aborted: boolean, ctx: ExtensionContext): void {
    const current = attributed();
    if (!current) return;
    if (aborted) return finish(current);
    const { answerId, phase } = current;
    const branch = answerId ? ctx.sessionManager.getBranch() : [];
    const entry = branch.find(item => item.id === answerId);
    const edit = branch.findLast(item => item.type === 'context_edit' && item.targetId === answerId);
    const replacement = edit?.type === 'context_edit' ? edit.replacement : undefined;
    const answer = entry?.type === 'message' && entry.message.role === 'assistant' && replacement !== null
      ? visibleText(replacement?.content ?? entry.message.content) : undefined;
    if (!answer?.trim()) {
      finish(current, phase === 'answer' || phase === 'followUp' ? 'Nessuna risposta testuale di Pi da inoltrare.' : unconfirmed);
    } else if (answer.length <= MAX_REPLY_LENGTH) finish(current, answer.toWellFormed());
    else if (Buffer.byteLength(answer) > MAX_DOCUMENT_BYTES) finish(current, 'La risposta supera il limite di 8 MiB.');
    else finish(current, { filename: 'risposta-pi.txt', text: answer });
  }

  pi.on('agent_settled', ({ aborted }, ctx) => {
    terminalPreflightUntil = 0;
    settleRemote(aborted, ctx);
    settleMirror(ctx);
    submittedMirror = undefined;
  });

  async function sendHistory(messages: string[], send: SendTelegramReply, active: AbortSignal): Promise<void> {
    try {
      for (const [i, message] of messages.entries()) {
        if (i) await timers.setTimeout(1000, undefined, { signal: active, ref: false });
        active.throwIfAborted();
        await send(message, active);
      }
    } catch {
      // Stop an incomplete export without exposing transport details.
    } finally {
      if (historyExport === active) historyExport = undefined;
    }
  }

  function modelSettingsBusy(ctx: ExtensionContext): boolean {
    return !!(changingModel || pending || performance.now() < terminalPreflightUntil || !ctx.isIdle() || ctx.hasPendingMessages());
  }

  function renderMenu(view: MenuView, ctx: ExtensionContext, models = availableModels(ctx)): TelegramReply {
    const current = ctx.model;
    const effort = pi.getThinkingLevel();
    const status = `Modello attivo: ${current ? modelRef(current) : 'non selezionato'}\nRagionamento: ${current ? effort : '—'}`;
    const actions = new Map<string, MenuAction>();
    const keyboard: TelegramKeyboardReply['keyboard'] = [];
    const button = (text: string, action: MenuAction) => {
      const callback_data = randomUUID();
      actions.set(callback_data, action);
      return { text: text.length > 60 ? `${text.slice(0, 59).toWellFormed()}…` : text.toWellFormed(), callback_data };
    };
    const back = (label: string, action: MenuView) => keyboard.push([button(label, action)]);
    function page<T>(items: T[], state: ProviderPage | ModelPage, row: (item: T) => void): string {
      if (!items.length) return 'Nessun modello disponibile.';
      const pages = Math.ceil(items.length / PAGE_SIZE);
      const selected = Math.min(state.page, pages - 1);
      items.slice(selected * PAGE_SIZE, (selected + 1) * PAGE_SIZE).forEach(row);
      const nav = [];
      if (selected > 0) nav.push(button('‹ Precedente', { ...state, page: selected - 1 }));
      if (selected + 1 < pages) nav.push(button('Successiva ›', { ...state, page: selected + 1 }));
      if (nav.length) keyboard.push(nav);
      return `Pagina ${selected + 1}/${pages}`;
    }

    let detail: string;
    switch (view.type) {
      case 'providers': {
        const names = [...new Set([...models.values()].flatMap(model => model ? [model.provider] : []))].sort();
        detail = `Scegli un provider\n${page(names, view, provider => keyboard.push([button(
          `${current?.provider === provider ? '✓ ' : ''}${provider}`, { type: 'models', provider, page: 0, back: view },
        )]))}\n${modelUsage}`;
        if (current && eligibleCurrent(current, models)) back('🧠 Thinking', { type: 'thinking', back: view });
        break;
      }
      case 'models': {
        const refs = [...models.keys()].filter(ref => models.get(ref)?.provider === view.provider).sort();
        detail = `Scegli un modello — ${view.provider}\n${page(refs, view, ref => {
          const model = models.get(ref)!;
          keyboard.push([button(`${current && modelKey(current) === modelKey(model) ? '✓ ' : ''}${model.id}`,
            { type: 'selectModel', ref, back: view })]);
        })}`;
        back('‹ Provider', view.back);
        break;
      }
      case 'thinking': {
        const levels = current ? thinkingLevels(current, models) : [];
        detail = levels.length ? 'Scegli il livello di ragionamento' : 'Nessun livello di ragionamento disponibile.';
        if (current) for (const level of levels) {
          keyboard.push([button(`${level === effort ? '✓ ' : ''}${level}`,
            { type: 'selectThinking', key: modelKey(current), level, view })]);
        }
        back(view.back.type === 'models' ? '‹ Modelli' : '‹ Provider', view.back);
        break;
      }
    }
    const text = capReply(`${status}\n\n${detail}`);
    menu = keyboard.length ? { expiresAt: performance.now() + MENU_TTL, actions } : undefined;
    return keyboard.length ? { text, keyboard } : text;
  }

  async function confirmSelection(target: ReplyTarget, confirmation: string, render: () => TelegramReply | undefined): Promise<void> {
    if (target.signal.aborted) return;
    menu = undefined;
    let rendered: Menu | undefined;
    try {
      const reply = render();
      if (reply !== undefined) {
        rendered = menu;
        await target.send(reply, target.signal);
        return;
      }
    } catch {
      // A newer page may have opened while the edit was in flight.
      if (menu === rendered) menu = undefined;
    }
    await deliver(target, confirmation);
  }

  async function changeModel(model: Model, ctx: ExtensionContext, target: ReplyTarget,
                             selection?: { menu: Menu; back: ModelPage }): Promise<void> {
    changingModel = true;
    let changed = false;
    try {
      changed = await pi.setModel(model);
    } catch {
      // Provider authentication errors may include credentials.
    } finally {
      changingModel = false;
    }
    if (changed) {
      try {
        // Pi emits model_select, but its built-in footer needs a redraw if thinking did not change.
        ctx.ui.notify('Modello della sessione cambiato da Telegram.', 'info');
      } catch {
        // Pi may have torn down the terminal UI while authenticating.
      }
    }
    const confirmation = changed ? capReply(`Modello della sessione: ${modelRef(model)}.`) : modelFailed;
    if (selection) {
      if (target.signal.aborted || menu !== selection.menu || performance.now() >= menu.expiresAt) return;
      if (changed) {
        await confirmSelection(target, confirmation, () => {
          const current = ctx.model;
          const models = availableModels(ctx);
          if (current && modelKey(current) === modelKey(model) && eligibleCurrent(current, models)) {
            return renderMenu({ type: 'thinking', back: selection.back }, ctx, models);
          }
        });
        return;
      }
      menu = undefined;
    }
    await deliver(target, confirmation);
  }

  function handleModel(arg: string, ctx: ExtensionContext, send: SendTelegramReply, signal: AbortSignal): TelegramReply | undefined {
    try {
      if (changingModel || (arg && modelSettingsBusy(ctx))) return busy;
      const models = availableModels(ctx);
      if (!arg) return renderMenu(providers, ctx, models);
      const model = models.get(arg);
      if (!model) return `Modello non disponibile. Consulta /model.\n${modelUsage}`;
      // A refreshed registry entry can have new settings even with the same provider and ID.
      if (model === ctx.model) return 'Il modello richiesto è già attivo.';
      menu = undefined;
      void changeModel(model, ctx, { send, signal: AbortSignal.any([signal, resetController.signal]) });
    } catch {
      return arg ? modelFailed : menuFailed;
    }
  }

  function handleCallback(data: string, ctx: ExtensionContext, send: SendTelegramReply, signal: AbortSignal): TelegramReply | undefined {
    if (signal.aborted) return;
    const active = menu;
    if (active && performance.now() >= active.expiresAt) menu = undefined;
    const action = menu?.actions.get(data);
    if (!active || !action) return staleMenu;
    try {
      const selecting = action.type === 'selectModel' || action.type === 'selectThinking';
      if (selecting && modelSettingsBusy(ctx)) return busy;
      const models = availableModels(ctx);
      switch (action.type) {
        case 'selectModel': {
          const model = models.get(action.ref);
          if (!model || model.provider !== action.back.provider) {
            menu = undefined;
            return staleMenu;
          }
          if (model === ctx.model) return renderMenu({ type: 'thinking', back: action.back }, ctx, models);
          // Consume the old buttons but keep the menu's identity until the setter settles.
          active.actions.clear();
          void changeModel(model, ctx, { send, signal: AbortSignal.any([signal, resetController.signal]) },
            { menu: active, back: action.back });
          return;
        }
        case 'selectThinking': {
          const current = ctx.model;
          if (!current || modelKey(current) !== action.key || !thinkingLevels(current, models).includes(action.level)) {
            menu = undefined;
            return staleMenu;
          }
          if (pi.getThinkingLevel() === action.level) return renderMenu(action.view, ctx, models);
          pi.setThinkingLevel(action.level);
          void confirmSelection({ send, signal: AbortSignal.any([signal, resetController.signal]) },
            `Livello di ragionamento: ${action.level}.`, () => renderMenu(action.view, ctx, models));
          return;
        }
        default: return renderMenu(action, ctx, models);
      }
    } catch {
      return action.type === 'selectThinking' ? 'Non è stato possibile cambiare il livello di ragionamento di Pi.' : menuFailed;
    }
  }

  function handle(text: string, ctx: ExtensionContext, status: () => string, send: SendTelegramReply,
                  signal: AbortSignal, startTyping?: StartTelegramTyping): TelegramReply | undefined {
    const input = text.trim();
    if (!input || signal.aborted) return;
    switch (input) {
      case '/start':
      case '/help': return help;
      case '/status': return capReply(status());
      case '/thinking': {
        if (changingModel) return busy;
        try {
          return renderMenu({ type: 'thinking', back: providers }, ctx);
        } catch {
          return menuFailed;
        }
      }
      case '/history': {
        if (historyExport && !historyExport.aborted) return 'Invio della cronologia già in corso.';
        const messages = historyMessages(ctx);
        if (messages.length < 2) return messages[0] ?? 'Nessun testo nel ramo attivo.';
        const active = AbortSignal.any([signal, resetController.signal]);
        historyExport = active;
        void sendHistory(messages, send, active);
        return;
      }
      case '/stop': {
        const starting = pending && pending.phase !== 'answer' && pending.phase !== 'followUp' ? pending : undefined;
        if (starting) {
          starting.cancelStart = true;
          finish(starting);
        } else pending?.typing.abort();
        if (!ctx.isIdle()) ctx.abort();
        else if (!starting) return changingModel
          ? 'Cambio di modello in corso. Non si può interrompere.' : 'Pi non ha lavoro in corso.';
        return 'Interruzione richiesta a Pi.';
      }
    }
    if (/^\/model(?=\s|$)/.test(input)) return handleModel(input.slice(6).trim(), ctx, send, signal);
    if (input.startsWith('/')) return 'Comando sconosciuto. Usa /help.';
    if (input.startsWith('!')) return 'I comandi shell diretti non sono disponibili da Telegram.';
    if (changingModel || pending || !ctx.isIdle()) return busy;

    const active = AbortSignal.any([signal, resetController.signal]);
    const current: Pending = {
      text, wire: `${WIRE_PREFIX}${randomUUID()}\n${text}`, send, signal: active,
      phase: 'preflight', cancelStart: false, typing: new AbortController(), deadline: performance.now() + PREFLIGHT_TIMEOUT,
      release() {
        if (pending === current) pending = undefined;
        clearTimeout(current.timer);
        active.removeEventListener('abort', current.release);
        current.typing.abort();
      },
    };
    pending = current;
    active.addEventListener('abort', current.release, { once: true });
    current.timer = setTimeout(() => expire(current), PREFLIGHT_TIMEOUT).unref();
    try {
      origin.run(current, () => pi.sendUserMessage(current.wire, { expandPromptTemplates: false }));
    } catch {
      current.release();
      return unconfirmed;
    }
    try {
      if (!current.typing.signal.aborted) startTyping?.(current.typing.signal);
    } catch {
      // Typing is best-effort and must not affect the accepted prompt.
    }
  }

  function enableMirror(send: SendTelegramReply, signal: AbortSignal): void {
    mirror = { send, signal: AbortSignal.any([signal, resetController.signal]) };
  }

  function reset(): void {
    // Revoke replies, not the host setter: it can still complete, so keep its lock until it settles.
    resetController.abort();
    resetController = new AbortController();
    mirror = undefined;
    clearSessionViews();
  }

  return { handle, handleCallback, enableMirror, reset };
}
