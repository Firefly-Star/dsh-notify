/**
 * Dependency-free unit tests for the parts that do not need a desktop.
 * Run: node test/unit.mjs
 */

import assert from 'node:assert/strict';
import { resolveConfig, clampInt, dictionaryFor } from '../lib/config.js';
import { cleanText, normalizeLevel, SlidingWindowLimiter } from '../lib/rate-limit.js';
import { buildShowLine, findCsc, helperPaths } from '../lib/notifier.js';
import { parseAskArguments, extractPlanTitle, createQuestionWatcher } from '../lib/questions.js';
import { sessionLabel } from '../lib/session-label.js';
import { preferenceFromDescriptors, readThemePreference, resolveThemePreference, startThemeSync } from '../lib/theme.js';
import { buildNotifyTool } from '../lib/tool.js';
import { createTurnWatcher, isSubagentSession, shouldNotifyTurn, turnTagFor } from '../lib/turns.js';
import { SettingsStore, pickSettings, registerSettingsRoute } from '../lib/settings-store.js';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

await test('resolveConfig keeps defaults and clamps numbers', () => {
  const config = resolveConfig({ rateLimitPerMinute: 999 });
  assert.equal(config.rateLimitPerMinute, 60);
  assert.equal(config.locale, 'zh');
  assert.equal(config.tool, true);
  assert.equal(config.notifyQuestions, true);
  assert.equal(config.notifyPlanReview, true);
  assert.equal(config.notifyTurnError, true);
  assert.equal(config.notifyTurnComplete, false);
  assert.equal(config.notifyTurnAborted, false);
  assert.equal(config.includeSubagents, false);
});

await test('resolveConfig has no browser URL seam any more', () => {
  const config = resolveConfig({});
  assert.equal('dshUrl' in config, false);
  assert.equal(config.theme, 'auto');
  assert.equal(resolveConfig({ theme: 'dark' }).theme, 'dark');
  assert.equal(resolveConfig({ theme: 'sepia' }).theme, 'auto');
});

await test('theme preference comes from the ui-theme settings row', () => {
  const rows = [
    { ns: 'llm-deepseek', value: { apiKey: 'x' } },
    { ns: 'ui-theme', value: { preference: 'dark', fontSize: 14 } },
  ];
  assert.equal(preferenceFromDescriptors(rows), 'dark');
  assert.equal(preferenceFromDescriptors([{ ns: 'other', value: { preference: 'dark', fontSize: 14 } }]), 'dark');
  assert.equal(preferenceFromDescriptors([{ ns: 'ui-theme', value: { preference: 'sepia' } }]), undefined);
  assert.equal(readThemePreference({ describe: () => rows }), 'dark');
  assert.equal(readThemePreference({ describe: () => { throw new Error('not ready'); } }), undefined);
  assert.equal(resolveThemePreference({ theme: 'auto' }, { describe: () => rows }), 'dark');
  assert.equal(resolveThemePreference({ theme: 'light' }, { describe: () => rows }), 'light');
  assert.equal(resolveThemePreference({ theme: 'auto' }, undefined), 'system');
});

await test('theme sync pushes the current preference and disposes cleanly', () => {
  const calls = [];
  let handler;
  const ctx = {
    get: (name) => name === 'settings'
      ? { describe: () => [{ ns: 'ui-theme', value: { preference: 'dark', fontSize: 14 } }] }
      : undefined,
    on: (_name, fn) => { handler = fn; return () => {}; },
  };
  const notifier = { setTheme: (preference) => calls.push(preference) };
  const sync = startThemeSync(ctx, notifier, resolveConfig({}));
  assert.deepEqual(calls, ['dark']);
  handler('ui-theme');
  assert.deepEqual(calls, ['dark', 'dark']);
  sync.dispose();
});

await test('clampInt rejects non-finite values', () => {
  assert.equal(clampInt('abc', 1, 10, 3), 3);
  assert.equal(clampInt(Number.NaN, 1, 10, 3), 3);
  assert.equal(clampInt(4.6, 1, 10, 3), 5);
});

await test('dictionary switches with locale', () => {
  assert.equal(dictionaryFor('en').questionTitle, 'Your answer is needed');
  assert.equal(dictionaryFor('zh').questionTitle, '需要你回答');
});

await test('cleanText strips controls and truncates', () => {
  assert.equal(cleanText('  a\u0000b\n c  ', 20), 'ab c');
  assert.equal(cleanText('abcdef', 4), 'abc…');
  assert.equal(normalizeLevel('urgent'), 'urgent');
  assert.equal(normalizeLevel('nope'), 'info');
});

await test('sliding window limiter allows then denies', () => {
  const limiter = new SlidingWindowLimiter(2, 1000);
  assert.equal(limiter.allow(1000), true);
  assert.equal(limiter.allow(1100), true);
  assert.equal(limiter.allow(1200), false);
  assert.equal(limiter.allow(2200), true);
});

await test('parseAskArguments reads questions and options', () => {
  const raw = JSON.stringify({
    questions: [
      {
        id: 'q1',
        question: 'Choose a mode',
        header: 'Mode',
        options: [{ label: 'Fast' }, { label: 'Safe', description: 'slower' }],
        multi_select: true,
      },
      { id: 'q2', question: 'Anything else?' },
    ],
  });
  const questions = parseAskArguments(raw);
  assert.equal(questions.length, 2);
  assert.equal(questions[0].question, 'Choose a mode');
  assert.equal(questions[0].options.length, 2);
  assert.equal(questions[0].multiSelect, true);
  assert.equal(parseAskArguments('not json'), null);
  assert.equal(parseAskArguments(JSON.stringify({ questions: [] })), null);
});

await test('extractPlanTitle takes the first heading line', () => {
  const raw = JSON.stringify({ plan: '\n# Fix the notification layer\n\nDetails...' });
  assert.equal(extractPlanTitle(raw), 'Fix the notification layer');
  assert.equal(extractPlanTitle('nope', 'fallback'), 'fallback');
});

await test('buildShowLine encodes every field and keeps tabs out', () => {
  const line = buildShowLine({
    id: 'id-1',
    kind: 'question',
    level: 'warning',
    durationMs: 12_000,
    title: '标题\t带制表符',
    body: 'line1\nline2',
    footer: 'footer',
    url: 'http://127.0.0.1:3080',
    sound: true,
  });
  const parts = line.split('\t');
  assert.equal(parts.length, 10);
  assert.equal(parts[0], 'show');
  assert.equal(parts[1], 'id-1');
  assert.equal(parts[3], 'warning');
  assert.equal(parts[4], '12000');
  assert.equal(Buffer.from(parts[5], 'base64').toString('utf8'), '标题\t带制表符');
  assert.equal(Buffer.from(parts[6], 'base64').toString('utf8'), 'line1\nline2');
  assert.equal(parts[9], '1');
});

await test('findCsc finds a Windows compiler when present', () => {
  const csc = findCsc();
  if (process.platform === 'win32') assert.ok(csc === null || csc.endsWith('csc.exe'));
  else assert.equal(csc, null);
});

await test('helperPaths stays under the per-user cache', () => {
  const paths = helperPaths({ LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local' }, 'win32');
  assert.ok(paths.exe.startsWith(paths.root));
  assert.ok(paths.exe.endsWith('dsh-notify-helper.exe'));
});

await test('sessionLabel uses title, then cwd, then id', () => {
  const ctx = { get: () => ({ get: () => ({ title: '我的会话' }) }) };
  assert.equal(sessionLabel(ctx, { id: 's1' }), '我的会话');
  assert.equal(sessionLabel({ get: () => undefined }, { id: 's2', meta: { cwd: 'C:\\work\\demo' } }), 'demo');
  assert.equal(sessionLabel({ get: () => undefined }, { id: 'abcdef123456' }), 'abcdef12');
  assert.equal(sessionLabel({ get: () => undefined }, undefined), 'DSH');
});

await test('notify_user tool pins the session and rate-limits', async () => {
  const shown = [];
  const notifier = {
    async show(spec) {
      shown.push(spec);
      return { delivered: true, id: spec.id, channel: 'desktop' };
    },
  };
  const ctx = { get: () => ({ get: () => ({ title: 'dsh-plugins' }) }) };
  const config = resolveConfig({ rateLimitPerMinute: 2 });
  const tool = buildNotifyTool(ctx, config, notifier);
  const exec = { agent: { session: { id: 's1' } } };

  const first = await tool.execute({}, exec);
  assert.equal(first.delivered, true);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].kind, 'notify');
  assert.equal(shown[0].title, 'dsh-plugins');
  assert.equal(shown[0].body, '');

  const second = await tool.execute({}, exec);
  assert.equal(second.delivered, true);

  const limited = await tool.execute({}, exec);
  assert.equal(limited.delivered, false);
  assert.equal(limited.reason, 'rate-limited');
});

await test('notify_user respects its tag setting', async () => {
  const ctx = { get: () => undefined };
  const notifier = { async show(spec) { return { delivered: true, id: spec.id }; } };
  const tool = buildNotifyTool(ctx, resolveConfig({ notifyAgentPing: false }), notifier);
  const result = await tool.execute({}, {});
  assert.equal(result.delivered, false);
  assert.equal(result.reason, 'disabled');
});

await test('turn tags map reasons and default switches', () => {
  const config = resolveConfig({});
  assert.equal(turnTagFor('error').kind, 'error');
  assert.equal(turnTagFor('max-tokens').kind, 'max-tokens');
  assert.equal(turnTagFor('forked'), undefined);
  assert.equal(shouldNotifyTurn(config, turnTagFor('error')), true);
  assert.equal(shouldNotifyTurn(config, turnTagFor('completed')), false);
  assert.equal(shouldNotifyTurn(config, turnTagFor('aborted')), false);
  assert.equal(isSubagentSession({ meta: { origin: 'subagent' } }), true);
  assert.equal(isSubagentSession({ meta: { delegationDepth: 2 } }), true);
  assert.equal(isSubagentSession({ meta: {} }), false);
});

await test('turn watcher notifies errors, skips disabled reasons, and dedupes', async () => {
  let handler;
  const ctx = {
    get: () => undefined,
    on: (_name, fn) => { handler = fn; return () => {}; },
    logger: { warn: () => {} },
  };
  const shown = [];
  const notifier = {
    async show(spec) { shown.push(spec); return { delivered: true, id: spec.id }; },
  };
  const watcher = createTurnWatcher(ctx, notifier, resolveConfig({}));
  const session = { id: 's1', meta: { cwd: 'C:\\work\\demo' } };

  handler(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  handler(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'TIMEOUT' } } } });
  handler(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'TIMEOUT' } } } });
  handler(session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'aborted' } } });
  await delay(20);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].kind, 'error');
  assert.equal(shown[0].level, 'urgent');
  assert.equal(shown[0].title, 'demo');

  handler({ id: 'sub', meta: { origin: 'subagent' } }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } });
  await delay(20);
  assert.equal(shown.length, 1);
  watcher.dispose();
});

await test('turn watcher includes subagents when enabled', async () => {
  let handler;
  const ctx = { get: () => undefined, on: (_name, fn) => { handler = fn; return () => {}; } };
  const shown = [];
  const watcher = createTurnWatcher(ctx, {
    async show(spec) { shown.push(spec); return { delivered: true, id: spec.id }; },
  }, resolveConfig({ includeSubagents: true, notifyTurnComplete: true }));
  handler({ id: 'sub', meta: { origin: 'subagent' } }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  await delay(20);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].kind, 'completed');
  watcher.dispose();
});

await test('question watcher shows one card and dismisses on answer', async () => {
  const events = [];
  let handler;
  const ctx = {
    get(name) {
      if (name === 'sessionTitle') return { get: () => ({ title: '测试会话' }) };
      return undefined;
    },
    on(name, fn) {
      events.push(name);
      handler = fn;
      return () => {};
    },
  };
  const shown = [];
  const dismissed = [];
  const notifier = {
    async show(spec) {
      shown.push(spec);
      return { delivered: true, id: spec.id };
    },
    dismiss(id) {
      dismissed.push(id);
    },
  };
  const config = resolveConfig({});
  const watcher = createQuestionWatcher(ctx, notifier, config);
  assert.deepEqual(events, ['session/event']);

  const session = { id: 's1', meta: { cwd: 'C:\\work\\demo' } };
  const call = {
    type: 'tool/call',
    data: {
      callId: 'call-1',
      name: 'ask_user_question',
      arguments: JSON.stringify({ questions: [{ id: 'q', question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }] }),
    },
  };
  handler(session, call);
  handler(session, call);
  await delay(400);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].kind, 'question');
  assert.equal(shown[0].title, '测试会话');
  assert.equal(shown[0].body, '');
  assert.equal(shown[0].footer, '');

  handler(session, {
    type: 'tool/result',
    data: { message: { toolCallId: 'call-1', content: [{ type: 'text', text: JSON.stringify({ answers: [] }) }] } },
  });
  assert.deepEqual(dismissed, ['q:call-1']);

  handler(session, {
    type: 'tool/call',
    data: {
      callId: 'plan-1',
      name: 'exit_plan_mode',
      arguments: JSON.stringify({ plan: '# Plan title\nrest' }),
    },
  });
  await delay(400);
  assert.equal(shown.length, 2);
  assert.equal(shown[1].kind, 'question');
  assert.equal(shown[1].title, '测试会话');
  assert.equal(shown[1].body, '');

  handler(session, {
    type: 'user/message',
    data: { source: { kind: 'user-question-reply', callId: 'plan-1' } },
  });
  assert.deepEqual(dismissed, ['q:call-1', 'p:plan-1']);
  watcher.dispose();
});

await test('question watcher keeps the card when a timed ask only went pending', async () => {
  let handler;
  const ctx = { get: () => undefined, on: (_name, fn) => { handler = fn; return () => {}; } };
  const dismissed = [];
  const notifier = { async show(spec) { return { delivered: true, id: spec.id }; }, dismiss(id) { dismissed.push(id); } };
  const watcher = createQuestionWatcher(ctx, notifier, resolveConfig({}));
  const session = { id: 's2', meta: {} };
  handler(session, {
    type: 'tool/call',
    data: { callId: 'call-2', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'q', question: 'Still there?' }] }) },
  });
  await delay(400);
  handler(session, {
    type: 'tool/result',
    data: { message: { toolCallId: 'call-2', content: [{ type: 'text', text: JSON.stringify({ pending: true, callId: 'call-2' }) }] } },
  });
  assert.deepEqual(dismissed, []);
  watcher.dispose();
});

await test('settings store persists overrides and resets to profile defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-notify-settings-'));
  const file = path.join(dir, 'settings.json');
  try {
    const config = resolveConfig({ notifyTurnComplete: true });
    const store = new SettingsStore(config, file);
    assert.equal(config.notifyTurnComplete, true);
    assert.equal(config.notifyTurnError, true);
    assert.equal(fs.existsSync(file), false);

    store.update({ notifyTurnComplete: false, notifyTurnError: false });
    assert.equal(config.notifyTurnComplete, false);
    assert.equal(config.notifyTurnError, false);
    const saved = pickSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.equal(saved.notifyTurnComplete, false);
    assert.equal(saved.notifyTurnError, false);
    assert.equal(saved.notifyQuestions, true);

    const reloaded = new SettingsStore(resolveConfig({ notifyTurnComplete: true }), file);
    assert.equal(reloaded.get().notifyTurnComplete, false);
    reloaded.update({ reset: true });
    assert.equal(reloaded.get().notifyTurnComplete, true);
    assert.equal(reloaded.get().notifyTurnError, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('settings route serves GET and merges POST', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-notify-route-'));
  const file = path.join(dir, 'settings.json');
  try {
    const store = new SettingsStore(resolveConfig({}), file);
    let handler;
    const ctx = {
      get: (name) => name === 'webServer' ? { register: (route) => { handler = route.handler; return () => {}; } } : undefined,
    };
    const route = registerSettingsRoute(ctx, store);
    assert.equal(typeof handler, 'function');

    let deferredHandler;
    const deferredCtx = {
      get: () => undefined,
      inject: (_names, callback) => {
        callback({
          webServer: { register: (entry) => { deferredHandler = entry.handler; return () => {}; } },
          effect: (fn) => fn(),
        });
      },
    };
    registerSettingsRoute(deferredCtx, store);
    assert.equal(typeof deferredHandler, 'function');

    const call = (method, body) => new Promise((resolve) => {
      const req = new PassThrough();
      req.method = method;
      const res = {
        headers: {},
        statusCode: 200,
        setHeader(key, value) { this.headers[key] = value; },
        end(value) { this.body = value; resolve(this); },
      };
      handler(req, res);
      if (body !== undefined) req.write(body);
      req.end();
    });

    const get = await call('GET');
    assert.equal(JSON.parse(get.body).settings.notifyTurnError, true);
    const post = await call('POST', JSON.stringify({ notifyTurnError: false }));
    assert.equal(JSON.parse(post.body).settings.notifyTurnError, false);
    assert.equal(store.get().notifyTurnError, false);
    route.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
