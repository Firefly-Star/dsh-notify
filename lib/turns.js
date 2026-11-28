/**
 * Turn lifecycle notifications.
 *
 * A `turn/end` event says why a turn ended. We map the reasons the user cares
 * about to tags, and let each tag be enabled independently in plugin settings:
 *
 *   completed  → 任务完成 (off by default: every prompt would notify)
 *   error      → 任务失败 (on by default: request timeout, ECANCELED, …)
 *   aborted    → 已中断   (off: usually the user pressed stop)
 *   blocked    → 被阻塞   (off)
 *   max-tokens → 达到输出上限 (off)
 *   interrupted→ 异常中断 (off)
 */

import { sessionLabel } from './session-label.js';

export const TURN_TAGS = Object.freeze({
  completed: { kind: 'completed', level: 'success', setting: 'notifyTurnComplete' },
  error: { kind: 'error', level: 'urgent', setting: 'notifyTurnError' },
  aborted: { kind: 'aborted', level: 'warning', setting: 'notifyTurnAborted' },
  blocked: { kind: 'blocked', level: 'warning', setting: 'notifyTurnBlocked' },
  'max-tokens': { kind: 'max-tokens', level: 'warning', setting: 'notifyTurnMaxTokens' },
  interrupted: { kind: 'interrupted', level: 'warning', setting: 'notifyTurnInterrupted' },
});

/**
 * Map a turn-end reason kind to the tag card.
 * @param {unknown} reasonKind
 * @returns {{kind:string,level:string,setting:string}|undefined}
 */
export function turnTagFor(reasonKind) {
  return typeof reasonKind === 'string' ? TURN_TAGS[reasonKind] : undefined;
}

/** Whether this Session is a subagent child rather than a top-level conversation. */
export function isSubagentSession(session) {
  return session?.meta?.origin === 'subagent' || (Number(session?.meta?.delegationDepth) || 0) > 0;
}

/**
 * Apply the user's per-tag switches.
 * @param {object} config
 * @param {{setting:string}} tag
 * @returns {boolean}
 */
export function shouldNotifyTurn(config, tag) {
  return config[tag.setting] === true;
}

/**
 * Watch `turn/end` and add one row per enabled reason.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./notifier.js').DesktopNotifier} notifier
 * @param {object} config
 * @returns {{dispose:() => void}}
 */
export function createTurnWatcher(ctx, notifier, config) {
  /** @type {Set<string>} */
  const seen = new Set();
  let disposed = false;

  const log = (message) => {
    const logger = ctx?.logger;
    if (typeof logger?.warn === 'function') logger.warn(`dsh-notify: ${message}`);
  };

  const handler = (session, event) => {
    if (disposed || event?.type !== 'turn/end') return;
    try {
      const tag = turnTagFor(event.data?.reason?.kind);
      if (tag === undefined) return;
      if (!shouldNotifyTurn(config, tag)) return;
      if (config.includeSubagents !== true && isSubagentSession(session)) return;

      const turn = String(event.data?.turn ?? '');
      const id = `t:${String(session?.id ?? '')}:${turn}:${tag.kind}`;
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 512) knownTurnIdsPrune(seen);

      notifier.show({
        id,
        kind: tag.kind,
        level: tag.level,
        title: sessionLabel(ctx, session),
        body: '',
        footer: '',
        durationMs: 8000,
        sound: config.sound !== false,
      }).then((result) => {
        if (!result.delivered) log(`could not show ${tag.kind}: ${result.reason ?? 'unknown'}`);
      }).catch((error) => {
        log(`could not show ${tag.kind}: ${error instanceof Error ? error.message : String(error)}`);
      });
    } catch (error) {
      log(`turn handler failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const off = typeof ctx.on === 'function'
    ? ctx.on('session/event', handler, { global: true })
    : undefined;

  return {
    dispose() {
      disposed = true;
      if (typeof off === 'function') off();
      seen.clear();
    },
  };
}

/** Keep the dedupe set bounded without a timer. */
function knownTurnIdsPrune(seen) {
  let drop = seen.size - 384;
  for (const id of seen) {
    if (drop-- <= 0) break;
    seen.delete(id);
  }
}
