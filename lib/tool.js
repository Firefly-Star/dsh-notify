/**
 * The `notify_user` tool: an explicit, rate-limited ping that adds one row to
 * the desktop notification list.
 *
 * The row shows only the conversation and "agent notification". It carries no
 * title or message on purpose: the card is a pointer to the session, not a
 * second transcript. Details belong in the conversation the agent is already
 * writing.
 */

import { randomUUID } from 'node:crypto';
import { SlidingWindowLimiter } from './rate-limit.js';
import { sessionLabel } from './session-label.js';

const DESCRIPTION = [
  'Ping the user on their desktop notification list.',
  'The row shows only this conversation and the fact that an agent notification arrived;',
  'it does not carry your message. Use it when the user explicitly asked to be notified',
  'or when a long-running task finishes and they should come back to this conversation.',
  'Do not use it for routine progress; write the detail in the conversation instead.',
  'Delivery is rate-limited.',
].join(' ');

/**
 * Build the defineTool options object.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config - resolved config
 * @param {import('./notifier.js').DesktopNotifier} notifier
 * @returns {object}
 */
export function buildNotifyTool(ctx, config, notifier) {
  const limiter = new SlidingWindowLimiter(config.rateLimitPerMinute, 60_000);

  return {
    name: 'notify_user',
    description: DESCRIPTION,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          delivered: {
            type: 'boolean',
            required: true,
            description: 'Whether the row was handed to the desktop notification list.',
          },
          id: { type: 'string', description: 'Row id, for diagnostics.' },
          channel: { type: 'string', description: 'Delivery channel, currently "desktop".' },
          reason: { type: 'string', description: 'Why delivery failed, when delivered is false.' },
          message: { type: 'string', description: 'Human-readable failure detail.' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.delivered
          ? `Desktop notification delivered (${value.id}).`
          : `Desktop notification not delivered: ${value.reason ?? 'unknown'}${value.message ? ` — ${value.message}` : ''}`,
      }],
    },
    async execute(_args, exec) {
      if (config.notifyAgentPing === false) {
        return { delivered: false, id: '', reason: 'disabled' };
      }
      if (!limiter.allow()) {
        return { delivered: false, id: '', reason: 'rate-limited' };
      }

      const session = exec?.agent?.session;
      const label = sessionLabel(ctx, session);
      const id = randomUUID();
      const result = await notifier.show({
        id,
        kind: 'notify',
        level: 'info',
        title: label,
        body: '',
        footer: '',
        durationMs: 8000,
        sound: config.sound !== false,
      });

      if (result.delivered) return { delivered: true, id, channel: 'desktop' };
      return {
        delivered: false,
        id,
        reason: result.reason ?? 'helper-unavailable',
        ...(result.message !== undefined ? { message: result.message } : {}),
      };
    },
  };
}
