/**
 * One conversation label for every row, from the same source the sidebar uses.
 * The title service is optional; a session with no title yet falls back to its
 * working-directory name, then to a short id.
 */

import path from 'node:path';
import { cleanText } from './rate-limit.js';

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object|undefined} session
 * @param {string} [fallback]
 * @returns {string}
 */
export function sessionLabel(ctx, session, fallback = 'DSH') {
  try {
    const service = ctx?.get?.('sessionTitle');
    const snapshot = service?.get?.(session);
    const title = typeof snapshot === 'string' ? snapshot : snapshot?.title;
    if (typeof title === 'string' && title.trim() !== '') return cleanText(title, 60);
  } catch {
    // sessionTitle is optional and may not be composed in every profile.
  }

  const cwd = session?.meta?.cwd;
  if (typeof cwd === 'string' && cwd.length > 0) {
    const base = path.basename(cwd);
    if (base.length > 0) return cleanText(base, 60);
  }

  const id = String(session?.id ?? '');
  return id === '' ? fallback : id.slice(0, 8);
}
