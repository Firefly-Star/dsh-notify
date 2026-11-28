/**
 * Watch the Session log for interactions that need a human, and turn them into
 * desktop cards.
 *
 * `ask_user_question` and `exit_plan_mode` are ordinary tool calls, so the
 * append-only `session/event` feed carries them for every Session, current or
 * not. That is exactly the property the page lacks when it is closed or on a
 * different session. The watcher is observe-only: it never answers, blocks, or
 * mutates the call.
 */

import { cleanText } from './rate-limit.js';
import { sessionLabel } from './session-label.js';

const ASK_TOOLS = new Set(['ask_user_question', 'request_user_input']);
const PLAN_TOOL = 'exit_plan_mode';
const CARD_DELAY_MS = 250;

/**
 * Read a batch of questions out of the raw tool-call arguments.
 * @param {unknown} raw - JSON text recorded on the tool/call event.
 * @returns {Array<{id:string,question:string,header?:string,options?:Array<{label:string}>,multiSelect?:boolean}>|null}
 */
export function parseAskArguments(raw) {
  if (typeof raw !== 'string') return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const questions = Array.isArray(parsed?.questions) ? parsed.questions : null;
  if (questions === null || questions.length === 0) return null;

  const items = [];
  for (const question of questions) {
    if (question === null || typeof question !== 'object') continue;
    if (typeof question.question !== 'string' || question.question.trim() === '') continue;
    const options = Array.isArray(question.options)
      ? question.options
        .filter((option) => option !== null && typeof option === 'object' && typeof option.label === 'string')
        .map((option) => ({ label: option.label }))
      : undefined;
    items.push({
      id: typeof question.id === 'string' ? question.id : String(items.length + 1),
      question: question.question.trim(),
      ...(typeof question.header === 'string' ? { header: question.header } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(question.multi_select === true || question.multiSelect === true ? { multiSelect: true } : {}),
    });
  }
  return items.length > 0 ? items : null;
}

/**
 * Pull a readable title out of exit_plan_mode's `plan` markdown.
 * @param {unknown} raw
 * @param {string} fallback
 * @returns {string}
 */
export function extractPlanTitle(raw, fallback = '计划待审批') {
  if (typeof raw !== 'string') return fallback;
  let plan;
  try {
    const parsed = JSON.parse(raw);
    plan = typeof parsed?.plan === 'string' ? parsed.plan : '';
  } catch {
    return fallback;
  }
  const line = plan
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  if (line === undefined) return fallback;
  return cleanText(line.replace(/^#{1,6}\s*/, '').replace(/^[*_`~]+|[*_`~]+$/g, ''), 120) || fallback;
}

/** Whether a tool result is the timed "still pending" payload, not an answer. */
function resultIsPending(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  const text = blocks.find((block) => block?.type === 'text')?.text;
  if (typeof text !== 'string') return false;
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && parsed.pending === true;
  } catch {
    return false;
  }
}

/**
 * Install the Session-log watcher.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./notifier.js').DesktopNotifier} notifier
 * @param {object} config
 * @returns {{dispose:() => void}}
 */
export function createQuestionWatcher(ctx, notifier, config) {
  /** @type {Map<string,{id:string,timer:NodeJS.Timeout|null,pending:boolean}>} */
  const seen = new Map();
  let disposed = false;

  const log = (message) => {
    const logger = ctx?.logger;
    if (typeof logger?.warn === 'function') logger.warn(`dsh-notify: ${message}`);
  };

  const forget = (callId) => {
    const entry = seen.get(callId);
    if (entry === undefined) return null;
    if (entry.timer !== null) clearTimeout(entry.timer);
    seen.delete(callId);
    return entry;
  };

  const schedule = (callId, cardId, card) => {
    const timer = setTimeout(() => {
      const entry = seen.get(callId);
      if (entry !== undefined) entry.timer = null;
      if (disposed) return;
      notifier.show(card).then((result) => {
        if (!result.delivered) log(`could not show ${card.kind}: ${result.reason ?? 'unknown'}`);
      }).catch((error) => {
        log(`could not show ${card.kind}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, CARD_DELAY_MS);
    timer.unref?.();
    seen.set(callId, { id: cardId, timer, pending: false });
  };

  const showQuestion = (session, callId) => {
    if (config.notifyQuestions === false) return;
    schedule(callId, `q:${callId}`, {
      id: `q:${callId}`,
      kind: 'question',
      level: 'warning',
      title: sessionLabel(ctx, session),
      // The row deliberately carries only the conversation and the kind.
      // Question text and options stay in DSH.
      body: '',
      footer: '',
      // Rows are a list, not transient toasts: the helper ignores duration and
      // keeps the row until the user reads/ignores it or the question settles.
      durationMs: 8000,
      sound: config.sound !== false,
    });
  };

  const showPlan = (session, callId) => {
    if (config.notifyPlanReview === false) return;
    schedule(callId, `p:${callId}`, {
      id: `p:${callId}`,
      kind: 'question',
      level: 'warning',
      title: sessionLabel(ctx, session),
      body: '',
      footer: '',
      durationMs: 8000,
      sound: config.sound !== false,
    });
  };

  const onSessionEvent = (session, event) => {
    if (disposed || event === null || typeof event !== 'object') return;
    try {
      if (event.type === 'tool/call') {
        const data = event.data;
        if (data === null || typeof data !== 'object') return;
        const callId = String(data.callId ?? '');
        if (callId === '' || seen.has(callId)) return;

        if (ASK_TOOLS.has(data.name)) {
          if (parseAskArguments(data.arguments) === null) return;
          showQuestion(session, callId);
          return;
        }
        if (data.name === PLAN_TOOL) {
          showPlan(session, callId);
        }
        return;
      }

      if (event.type === 'tool/result') {
        const callId = String(event.data?.message?.toolCallId ?? '');
        if (callId === '') return;
        const entry = seen.get(callId);
        if (entry === undefined) return;
        if (resultIsPending(event.data.message)) {
          // A timed ask timed out but the question is still answerable; keep
          // the card until its own timeout or a late user-question-reply.
          entry.pending = true;
          return;
        }
        forget(callId);
        notifier.dismiss(entry.id);
        return;
      }

      if (event.type === 'user/message') {
        // A late answer to a continued question has no matching tool result.
        const source = event.data?.source;
        if (source?.kind !== 'user-question-reply') return;
        const callId = String(source.callId ?? '');
        const entry = forget(callId);
        if (entry !== null) notifier.dismiss(entry.id);
      }
    } catch (error) {
      log(`session event handler failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const off = typeof ctx.on === 'function'
    ? ctx.on('session/event', onSessionEvent, { global: true })
    : undefined;

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of seen.values()) {
        if (entry.timer !== null) clearTimeout(entry.timer);
        notifier.dismiss(entry.id);
      }
      seen.clear();
      if (typeof off === 'function') off();
    },
  };
}
