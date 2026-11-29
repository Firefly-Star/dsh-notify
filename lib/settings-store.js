/**
 * Small persisted preference store for the settings page.
 *
 * The DSH settings document only exposes namespaces for the shipped profile
 * rows; a third-party bundle's Config schema is not guaranteed to reach the
 * Settings UI. This store owns the tag switches directly instead:
 *
 *   GET  /dsh-notify/settings   → { settings: {...} }
 *   POST /dsh-notify/settings   → merge { key: boolean } / { reset: true }
 *
 * The file lives under `$DSH_HOME/storages` and is written atomically. The
 * watchers read the same object, so a toggle takes effect on the next event.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SETTING_KEYS = Object.freeze([
  'notifyQuestions',
  'notifyPlanReview',
  'notifyAgentPing',
  'notifyTurnComplete',
  'notifyTurnError',
  'notifyTurnAborted',
  'notifyTurnBlocked',
  'notifyTurnMaxTokens',
  'notifyTurnInterrupted',
  'includeSubagents',
]);

export const SETTING_DEFAULTS = Object.freeze({
  notifyQuestions: true,
  notifyPlanReview: true,
  notifyAgentPing: true,
  notifyTurnComplete: false,
  notifyTurnError: true,
  notifyTurnAborted: false,
  notifyTurnBlocked: false,
  notifyTurnMaxTokens: false,
  notifyTurnInterrupted: false,
  includeSubagents: false,
});

/** @param {string} [home] */
export function settingsPath(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'storages', 'dsh-notify-settings.json');
}

/** Pick only known boolean settings out of an arbitrary object. */
export function pickSettings(value) {
  const out = {};
  if (value === null || typeof value !== 'object') return out;
  for (const key of SETTING_KEYS) {
    if (typeof value[key] === 'boolean') out[key] = value[key];
  }
  return out;
}

export class SettingsStore {
  /**
   * @param {object} config - resolved plugin config; its fields are updated in place
   * @param {string} [file]
   */
  constructor(config, file = settingsPath()) {
    this.config = config;
    this.file = file;
    // Profile config is the base; the persisted file only carries overrides.
    this.defaults = { ...SETTING_DEFAULTS, ...pickSettings(config) };
    this.values = { ...this.defaults };
    this.load();
    this.apply();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.values = { ...this.defaults, ...pickSettings(parsed) };
    } catch {
      this.values = { ...this.defaults };
    }
  }

  /** Push values into the live resolved config object the watchers close over. */
  apply() {
    for (const key of SETTING_KEYS) this.config[key] = this.values[key];
  }

  get() {
    return { ...this.values };
  }

  /**
   * Merge a patch and persist. `{ reset: true }` restores defaults.
   * @param {object} patch
   * @returns {object} the new settings
   */
  update(patch) {
    const next = patch?.reset === true
      ? { ...this.defaults }
      : { ...this.values, ...pickSettings(patch) };
    this.values = next;
    this.apply();
    this.save();
    return this.get();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(this.values, null, 2)}\n`, 'utf8');
      fs.renameSync(temp, this.file);
    } catch {
      // A read-only deployment keeps the in-memory values for this process.
    }
  }
}

/**
 * Register the settings route on the Web server when one is composed.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {SettingsStore} store
 * @returns {{dispose:() => void}}
 */
export function registerSettingsRoute(ctx, store) {
  const route = {
    kind: 'exact',
    path: '/dsh-notify/settings',
    handler: (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      if (req.method === 'GET') {
        res.end(JSON.stringify({ settings: store.get(), defaults: store.defaults }));
        return;
      }
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end(JSON.stringify({ error: 'method not allowed' }));
        return;
      }

      let body = '';
      let tooLarge = false;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 65_536) {
          tooLarge = true;
          req.destroy();
        }
      });
      req.on('end', () => {
        if (tooLarge) return;
        let patch = {};
        try {
          patch = body === '' ? {} : JSON.parse(body);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'invalid json' }));
          return;
        }
        const settings = store.update(patch);
        res.end(JSON.stringify({ settings }));
      });
    },
  };

  const registerOn = (server) => {
    if (server === undefined || typeof server.register !== 'function') return () => {};
    return server.register(route);
  };

  // At plugin apply time the Web carrier may not be composed yet. `ctx.inject`
  // waits for it; a plain `ctx.get` at that instant returns undefined and the
  // route would silently never exist.
  const current = ctx.get?.('webServer');
  if (current !== undefined) {
    const dispose = registerOn(current);
    return { dispose };
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (child) => {
      child.effect(() => registerOn(child.webServer), 'dsh-notify: settings route');
    });
  }
  return { dispose() {} };
}
