/**
 * Keep the desktop list on the same light/dark palette as DSH.
 *
 * The DSH theme preference is a Host-backed user setting (namespace
 * `ui-theme`, field `preference`). The helper cannot read that document, so
 * this watcher reads it through the optional `settings` service and forwards
 * `light` / `dark` / `system` over the helper's stdin. `system` is resolved by
 * the helper from the Windows app theme, which is also what the browser's
 * `prefers-color-scheme` follows.
 */

export const THEME_NAMESPACE = 'ui-theme';
const THEME_PREFERENCES = new Set(['light', 'dark', 'system']);

/**
 * Pick the theme preference out of `settings.describe()` rows.
 * @param {Array<{ns?: string, value?: {preference?: unknown}}>} rows
 * @returns {'light'|'dark'|'system'|undefined}
 */
export function preferenceFromDescriptors(rows) {
  if (!Array.isArray(rows)) return undefined;
  const direct = rows.find((row) => row?.ns === THEME_NAMESPACE);
  const fallback = rows.find((row) => row?.value !== null && typeof row?.value === 'object'
    && 'preference' in row.value && 'fontSize' in row.value);
  const value = (direct ?? fallback)?.value?.preference;
  return typeof value === 'string' && THEME_PREFERENCES.has(value) ? value : undefined;
}

/**
 * Read the theme preference, tolerating a missing or not-yet-ready service.
 * @param {object|undefined} settings
 * @returns {'light'|'dark'|'system'|undefined}
 */
export function readThemePreference(settings) {
  try {
    return preferenceFromDescriptors(settings?.describe?.());
  } catch {
    return undefined;
  }
}

/**
 * Resolve the preference to send to the helper. Explicit plugin config wins;
 * otherwise follow DSH, then fall back to the OS theme.
 * @param {object} config
 * @param {object|undefined} settings
 * @returns {'light'|'dark'|'system'}
 */
export function resolveThemePreference(config, settings) {
  if (config.theme === 'light' || config.theme === 'dark') return config.theme;
  return readThemePreference(settings) ?? 'system';
}

/**
 * Push the current preference now, then on settings changes and on a slow
 * fallback poll (`settings/document-updated` is the fast path).
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./notifier.js').DesktopNotifier} notifier
 * @param {object} config
 * @returns {{dispose:() => void}}
 */
export function startThemeSync(ctx, notifier, config) {
  const settings = ctx.get?.('settings');
  const apply = () => notifier.setTheme(resolveThemePreference(config, settings));
  apply();

  let off;
  if (settings !== undefined && typeof ctx.on === 'function') {
    off = ctx.on('settings/document-updated', (ns) => {
      if (String(ns) === THEME_NAMESPACE) apply();
    }, { global: true });
  }

  const timer = setInterval(apply, 5000);
  timer.unref?.();

  return {
    dispose() {
      clearInterval(timer);
      if (typeof off === 'function') off();
    },
  };
}
