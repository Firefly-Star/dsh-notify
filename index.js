/**
 * dsh-notify host half.
 *
 * Three sources feed one desktop card layer:
 *   1. `ask_user_question` / `exit_plan_mode` tool calls in the Session log,
 *      caught for every Session, not only the one the browser shows;
 *   2. `turn/end` reasons (completed, error, aborted, blocked, max-tokens,
 *      interrupted), each with its own on/off setting;
 *   3. the `notify_user` tool, registered for every agent.
 *
 * The card layer is a compiled-in-place WinForms helper (helper/Program.cs)
 * rather than a Windows toast: current Windows builds reject unpackaged toast
 * registrations with `0x80073D54`, and a browser Notification dies with the
 * browser. The helper is a child of this process, so it lives exactly as long
 * as DSH does.
 *
 * @module dsh-notify
 */

import { defineTool } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import { resolveConfig } from './lib/config.js';
import { DesktopNotifier } from './lib/notifier.js';
import { createQuestionWatcher } from './lib/questions.js';
import { SettingsStore, registerSettingsRoute } from './lib/settings-store.js';
import { startThemeSync } from './lib/theme.js';
import { buildNotifyTool } from './lib/tool.js';
import { createTurnWatcher } from './lib/turns.js';

export const name = 'dsh-notify';

/** Settings page fields; booleans are per-tag notification switches. */
export const Config = z.object({
  notifyQuestions: z.boolean().default(true).description('Notification for ask_user_question'),
  notifyPlanReview: z.boolean().default(true).description('Notification for exit_plan_mode (plan review)'),
  notifyAgentPing: z.boolean().default(true).description('Rows created by the notify_user tool'),
  notifyTurnComplete: z.boolean().default(false).description('A turn completed normally'),
  notifyTurnError: z.boolean().default(true).description('A turn failed (timeout, ECANCELED, provider error)'),
  notifyTurnAborted: z.boolean().default(false).description('A turn was cancelled'),
  notifyTurnBlocked: z.boolean().default(false).description('A turn was blocked before it started'),
  notifyTurnMaxTokens: z.boolean().default(false).description('A step hit the output-token ceiling'),
  notifyTurnInterrupted: z.boolean().default(false).description('A crash-orphaned turn was closed on resume'),
  includeSubagents: z.boolean().default(false).description('Include subagent child sessions'),
  tool: z.boolean().default(true).description('Register the notify_user tool'),
  sound: z.boolean().default(true).description('Play a system sound for a new row'),
  rateLimitPerMinute: z.number().step(1).min(1).max(60).default(8).description('notify_user rate limit'),
  theme: z.union(['auto', 'light', 'dark']).default('auto').description('auto follows DSH ui-theme'),
  locale: z.union(['zh', 'en']).default('zh').description('Reserved host-side locale'),
});

/** `tools` is required; `sessionTitle` is an optional lookup. */
export const inject = ['tools'];

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);

  const settings = new SettingsStore(resolved);
  const settingsRoute = registerSettingsRoute(ctx, settings);
  ctx.effect(() => () => settingsRoute.dispose(), 'dsh-notify: settings route');

  const notifier = new DesktopNotifier(ctx, resolved);
  const themeSync = startThemeSync(ctx, notifier, resolved);
  ctx.effect(() => () => themeSync.dispose(), 'dsh-notify: theme sync');
  notifier.warmup();
  ctx.effect(() => () => notifier.dispose(), 'dsh-notify: desktop helper');

  if (resolved.notifyQuestions !== false || resolved.notifyPlanReview !== false) {
    const watcher = createQuestionWatcher(ctx, notifier, resolved);
    ctx.effect(() => () => watcher.dispose(), 'dsh-notify: question watcher');
  }

  const turnWatcher = createTurnWatcher(ctx, notifier, resolved);
  ctx.effect(() => () => turnWatcher.dispose(), 'dsh-notify: turn watcher');

  if (resolved.tool !== false) {
    ctx.tools.register(defineTool(buildNotifyTool(ctx, resolved, notifier)));
  }

  ctx.logger?.info?.(
    `dsh-notify: questions=${resolved.notifyQuestions !== false}, `
    + `planReview=${resolved.notifyPlanReview !== false}, `
    + `tool=${resolved.tool !== false}, list=bottom-left`,
  );
}
