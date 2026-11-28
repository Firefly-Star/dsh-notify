/**
 * Host-side owner of the desktop helper process.
 *
 * One long-lived WinForms helper draws every card. The host talks to it over
 * stdin with one base64/tab line per command, so no port, pipe server, admin
 * right, package identity, or browser tab is involved. The helper exits when
 * its stdin closes; `--owner <pid>` additionally covers a host crash.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clampInt } from './config.js';
import { normalizeLevel } from './rate-limit.js';

const IS_WINDOWS = process.platform === 'win32';
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER_SOURCE = path.join(PACKAGE_ROOT, 'helper', 'Program.cs');
const COMPILE_TIMEOUT_MS = 30_000;

/**
 * Encode one show command. Exported so protocol tests do not spawn anything.
 * @param {object} spec
 * @returns {string}
 */
export function buildShowLine(spec) {
  const b64 = (value) => Buffer.from(String(value ?? ''), 'utf8').toString('base64');
  return [
    'show',
    spec.id,
    spec.kind ?? 'notify',
    normalizeLevel(spec.level),
    String(clampInt(spec.durationMs, 2_500, 600_000, 8_000)),
    b64(spec.title),
    b64(spec.body),
    b64(spec.footer),
    b64(spec.url),
    spec.sound === false ? '0' : '1',
  ].join('\t');
}

/** Locate the in-box .NET Framework C# compiler. */
export function findCsc(env = process.env) {
  const root = env.WINDIR || env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(root, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // try the next flavor
    }
  }
  return null;
}

/** Where the compiled helper lives; a per-user cache, never the package dir. */
export function helperPaths(env = process.env, platform = process.platform) {
  const home = os.homedir();
  const base = platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'dsh-notify')
    : path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'dsh-notify');
  return {
    root: base,
    exe: path.join(base, 'bin', platform === 'win32' ? 'dsh-notify-helper.exe' : 'dsh-notify-helper'),
  };
}

export class DesktopNotifier {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {object} config - resolved config from config.js
   */
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
    this.paths = helperPaths();
    this.child = null;
    this.ready = false;
    this.disposed = false;
    this.starting = null;
    this.compiling = null;
    this.lastError = null;
    /** Set when the target executable is locked and a freshly compiled copy is used instead. */
    this.exeOverride = null;
    /** light | dark | system; resolved by the helper against the Windows app theme. */
    this.themePreference = 'system';
  }

  /** The executable to spawn; normally the cache path, or a fresh .new fallback. */
  get exePath() {
    return this.exeOverride ?? this.paths.exe;
  }

  /**
   * Ask the helper to repaint in a palette. Safe before the helper is running:
   * the value is sent as soon as it spawns.
   * @param {'light'|'dark'|'system'} preference
   */
  setTheme(preference) {
    const next = preference === 'light' || preference === 'dark' ? preference : 'system';
    if (this.themePreference === next) return;
    this.themePreference = next;
    this.write(`theme\t${next}\n`);
  }

  log(level, message) {
    const logger = this.ctx?.logger;
    const fn = logger?.[level];
    if (typeof fn === 'function') fn.call(logger, `dsh-notify: ${message}`);
  }

  /** Compile and start in the background so the first real card is fast. */
  warmup() {
    if (!IS_WINDOWS) {
      this.log('warn', 'desktop helper is Windows-only for now; notifications are disabled on this platform');
      return;
    }
    this.ensureReady().catch((error) => {
      this.lastError = error;
      this.log('warn', `helper warmup failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Ensure the helper is compiled and alive. Safe to call concurrently. */
  async ensureReady() {
    if (this.disposed) throw new Error('notifier is disposed');
    if (!IS_WINDOWS) throw new Error('desktop helper is Windows-only');
    if (this.child !== null && this.ready) return;
    if (this.starting !== null) return this.starting;

    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async start() {
    await this.ensureCompiled();
    await new Promise((resolve, reject) => {
      const child = spawn(this.exePath, ['--owner', String(process.pid)], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
      this.child = child;

      const fail = (error) => {
        this.ready = false;
        this.child = null;
        try { child.kill(); } catch { /* already gone */ }
        reject(error);
      };

      const timer = setTimeout(() => {
        fail(new Error(`helper did not start within 5s (${this.exePath})`));
      }, 5000);
      timer.unref?.();

      child.once('spawn', () => {
        clearTimeout(timer);
        this.ready = true;
        this.lastError = null;
        this.write(`theme\t${this.themePreference}\n`);
        resolve();
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.on('exit', (code, signal) => {
        this.ready = false;
        if (this.child === child) this.child = null;
        if (!this.disposed) {
          this.log('warn', `helper exited (code=${String(code)}, signal=${String(signal)})`);
        }
      });
      child.stdin?.on('error', () => {
        this.ready = false;
        if (this.child === child) this.child = null;
      });
    });
  }

  /** Compile helper/Program.cs into the per-user cache when missing or stale. */
  async ensureCompiled() {
    if (this.compiling !== null) return this.compiling;
    this.compiling = this.compileIfNeeded().finally(() => {
      this.compiling = null;
    });
    return this.compiling;
  }

  async compileIfNeeded() {
    let sourceStat;
    try {
      sourceStat = await fs.promises.stat(HELPER_SOURCE);
    } catch (error) {
      throw new Error(`helper source missing: ${HELPER_SOURCE}`, { cause: error });
    }

    try {
      const exeStat = await fs.promises.stat(this.paths.exe);
      if (exeStat.mtimeMs >= sourceStat.mtimeMs) return;
    } catch {
      // not compiled yet
    }

    const csc = findCsc();
    if (csc === null) {
      throw new Error('csc.exe (.NET Framework 4.x) not found; cannot compile the desktop helper');
    }

    await fs.promises.mkdir(path.dirname(this.paths.exe), { recursive: true });

    // A running helper locks its own exe. Compile beside it, then swap: Windows
    // allows renaming a running image, so the old process keeps running while
    // the next spawn picks up the new build.
    const staged = `${this.paths.exe}.new`;
    try { await fs.promises.rm(staged, { force: true }); } catch { /* no stale staging */ }

    await new Promise((resolve, reject) => {
      const args = [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        `/out:${staged}`,
        '/reference:System.dll',
        '/reference:System.Core.dll',
        '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll',
        HELPER_SOURCE,
      ];
      const child = spawn(csc, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let output = '';
      const collect = (chunk) => {
        output += chunk.toString('utf8');
        if (output.length > 16_384) output = output.slice(-16_384);
      };
      // csc writes compiler errors to stdout, so both streams matter.
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* already gone */ }
        reject(new Error('helper compilation timed out'));
      }, COMPILE_TIMEOUT_MS);
      timer.unref?.();
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          try {
            this.swapExecutable(staged);
            this.exeOverride = null;
            this.log('info', `compiled desktop helper -> ${this.paths.exe}`);
            resolve();
          } catch (error) {
            this.exeOverride = staged;
            this.log('warn', `could not replace ${this.paths.exe}; using ${staged}: ${error instanceof Error ? error.message : String(error)}`);
            resolve();
          }
        } else {
          try { fs.rmSync(staged, { force: true }); } catch { /* ignore */ }
          reject(new Error(`helper compilation failed (exit ${String(code)}): ${output.trim()}`));
        }
      });
    });
  }

  /** Swap a freshly compiled exe into place, tolerating a helper that still runs it. */
  swapExecutable(staged) {
    const target = this.paths.exe;
    const old = `${target}.old`;
    try { fs.rmSync(old, { force: true }); } catch { /* old copy still running */ }
    if (fs.existsSync(target)) {
      fs.renameSync(target, old);
    }
    fs.renameSync(staged, target);
    try { fs.rmSync(old, { force: true }); } catch { /* next update retries */ }
  }

  /**
   * Show one card. Returns a delivery result instead of throwing so the tool
   * can tell the model whether the user was actually notified.
   * @param {object} spec
   * @returns {Promise<{delivered:boolean,id:string,channel?:string,reason?:string,message?:string}>}
   */
  async show(spec) {
    const id = spec.id || randomUUID();
    const card = {
      ...spec,
      id,
      level: normalizeLevel(spec.level),
      durationMs: clampInt(spec.durationMs, 2_500, 600_000, this.config.notifyDurationMs),
      sound: spec.sound !== false,
      url: '',
    };

    if (this.disposed) return { delivered: false, id, reason: 'disposed' };

    try {
      await this.ensureReady();
    } catch (error) {
      this.lastError = error;
      return {
        delivered: false,
        id,
        reason: 'helper-unavailable',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    if (!this.write(`${buildShowLine(card)}\n`)) {
      return { delivered: false, id, reason: 'helper-unavailable' };
    }
    return { delivered: true, id, channel: 'desktop' };
  }

  /** Close a card that is no longer relevant (the question was answered). */
  dismiss(id) {
    if (!id) return;
    this.write(`dismiss\t${id}\n`);
  }

  write(line) {
    const child = this.child;
    if (child === null || child.stdin === null || child.stdin.destroyed || !this.ready) return false;
    try {
      child.stdin.write(line);
      return true;
    } catch {
      this.ready = false;
      return false;
    }
  }

  /** Stop the helper. The card list disappears with it. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (child === null) return;
    try {
      child.stdin?.write('quit\n');
      child.stdin?.end();
    } catch {
      // fall through to the kill timer
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
    }, 750);
    timer.unref?.();
  }
}
