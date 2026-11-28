/**
 * dsh-notify host half.
 *
 * Two sources feed one desktop card layer:
 *   1. `ask_user_question` / `exit_plan_mode` tool calls in the Session log,
 *      caught for every Session, not only the one the browser shows;
 *   2. the `notify_user` tool, registered for every agent.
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
import { resolveConfig } from './lib/config.js';
import { DesktopNotifier } from './lib/notifier.js';
import { createQuestionWatcher } from './lib/questions.js';
import { startThemeSync } from './lib/theme.js';
import { buildNotifyTool } from './lib/tool.js';

export const name = 'dsh-notify';

/** `tools` is required; `sessionTitle` is an optional lookup. */
export const inject = ['tools'];

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);

  const notifier = new DesktopNotifier(ctx, resolved);
  const themeSync = startThemeSync(ctx, notifier, resolved);
  ctx.effect(() => () => themeSync.dispose(), 'dsh-notify: theme sync');
  notifier.warmup();
  ctx.effect(() => () => notifier.dispose(), 'dsh-notify: desktop helper');

  if (resolved.notifyQuestions !== false || resolved.notifyPlanReview !== false) {
    const watcher = createQuestionWatcher(ctx, notifier, resolved);
    ctx.effect(() => () => watcher.dispose(), 'dsh-notify: question watcher');
  }

  if (resolved.tool !== false) {
    ctx.tools.register(defineTool(buildNotifyTool(ctx, resolved, notifier)));
  }

  ctx.logger?.info?.(
    `dsh-notify: questions=${resolved.notifyQuestions !== false}, `
    + `planReview=${resolved.notifyPlanReview !== false}, `
    + `tool=${resolved.tool !== false}, list=bottom-left`,
  );
}
