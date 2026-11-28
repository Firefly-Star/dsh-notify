/**
 * End-to-end smoke test for the compiled helper: compile, spawn, show one row,
 * dismiss it, and shut the child down. Run: node test/notifier-smoke.mjs
 *
 * It does not assert pixels; test/run-demo.ps1 is the human visual check.
 */

import assert from 'node:assert/strict';
import { DesktopNotifier } from '../lib/notifier.js';
import { resolveConfig } from '../lib/config.js';

const logs = [];
const ctx = {
  logger: {
    info: (line) => logs.push(line),
    warn: (line) => logs.push(line),
    error: (line) => logs.push(line),
  },
};

const notifier = new DesktopNotifier(ctx, resolveConfig({ sound: false }));

try {
  notifier.warmup();
  notifier.setTheme('dark');
  const result = await notifier.show({
    id: 'smoke-1',
    kind: 'question',
    title: 'dsh-plugins',
    body: '',
    footer: '',
    url: 'http://127.0.0.1:3080',
    sound: false,
  });
  assert.equal(result.delivered, true, JSON.stringify(result));
  assert.equal(result.channel, 'desktop');
  assert.ok(notifier.child !== null, 'helper child should be running');
  const pid = notifier.child.pid;
  assert.ok(Number.isInteger(pid) && pid > 0);
  console.log(`delivered ${result.id} via pid ${pid}`);

  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(notifier.child !== null && notifier.child.exitCode === null, true, 'helper should stay alive');
  notifier.dismiss(result.id);
  await new Promise((resolve) => setTimeout(resolve, 250));
  console.log('dismiss sent');
} finally {
  notifier.dispose();
  await new Promise((resolve) => setTimeout(resolve, 900));
  console.log(logs.join('\n'));
}
