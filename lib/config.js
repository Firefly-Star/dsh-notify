/**
 * Resolved configuration for dsh-notify.
 *
 * The plugin deliberately has no schemastery schema: every option has a safe
 * default and the profile patch can override it. Keeping the resolver pure
 * makes the defaults testable without a Cordis context.
 */

export const DEFAULTS = Object.freeze({
  /** Watch ask_user_question calls. */
  notifyQuestions: true,
  /** Watch exit_plan_mode, which also waits for the user. */
  notifyPlanReview: true,
  /** notify_user rows. */
  notifyAgentPing: true,
  /** Turn completed normally. Off by default: every prompt would notify. */
  notifyTurnComplete: false,
  /** Turn failed (timeouts, ECANCELED, provider errors). */
  notifyTurnError: true,
  /** Turn was cancelled (usually the user pressed stop). */
  notifyTurnAborted: false,
  /** Turn was blocked before it could start. */
  notifyTurnBlocked: false,
  /** A step hit the output-token ceiling. */
  notifyTurnMaxTokens: false,
  /** A crash-orphaned turn was closed on resume. */
  notifyTurnInterrupted: false,
  /** Include subagent child sessions in turn notifications. */
  includeSubagents: false,
  /** Register the notify_user tool. */
  tool: true,
  /** Play a short Windows system sound when a row is added. */
  sound: true,
  /** notify_user rate limit. */
  rateLimitPerMinute: 8,
  /** zh | en — reserved for host-side strings. */
  locale: 'zh',
  /** auto follows DSH; light/dark force the desktop list only. */
  theme: 'auto',
});

const ZH = Object.freeze({
  questionTitle: '需要你回答',
  planTitle: '计划待审批',
  options: '{n} 个选项',
  agentFooter: 'agent 通知',
  now: '现在',
  notification: '通知',
});

const EN = Object.freeze({
  questionTitle: 'Your answer is needed',
  planTitle: 'Plan awaiting review',
  options: '{n} options',
  agentFooter: 'agent notification',
  now: 'now',
  notification: 'Notification',
});

/**
 * Pick a locale dictionary.
 * @param {string} locale
 * @returns {typeof ZH}
 */
export function dictionaryFor(locale) {
  return locale === 'en' ? EN : ZH;
}

/**
 * Turn raw plugin config into the values the host code reads.
 * @param {object} [config] - second argument of the Cordis plugin.
 * @returns {object}
 */
export function resolveConfig(config = {}) {
  const merged = { ...DEFAULTS, ...config };
  return {
    ...merged,
    locale: merged.locale === 'en' ? 'en' : 'zh',
    theme: merged.theme === 'light' || merged.theme === 'dark' ? merged.theme : 'auto',
    rateLimitPerMinute: clampInt(merged.rateLimitPerMinute, 1, 60, DEFAULTS.rateLimitPerMinute),
  };
}

/**
 * Clamp a numeric option, falling back when it is not a finite number.
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
export function clampInt(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
