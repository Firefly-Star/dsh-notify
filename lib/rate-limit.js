/**
 * Small pure helpers shared by the notify_user tool and its tests.
 */

/** Sliding-window rate limiter. Kept dependency-free so it can be unit tested. */
export class SlidingWindowLimiter {
  /**
   * @param {number} limit - allowed calls per window.
   * @param {number} windowMs - window length in milliseconds.
   */
  constructor(limit, windowMs) {
    this.limit = Math.max(1, Math.floor(limit));
    this.windowMs = Math.max(1, Math.floor(windowMs));
    /** @type {number[]} */
    this.hits = [];
  }

  /**
   * Record one call if the window has room.
   * @param {number} [now] - injectable clock for tests.
   * @returns {boolean} true when allowed.
   */
  allow(now = Date.now()) {
    const cutoff = now - this.windowMs;
    while (this.hits.length > 0 && this.hits[0] <= cutoff) this.hits.shift();
    if (this.hits.length >= this.limit) return false;
    this.hits.push(now);
    return true;
  }
}

/** Remove control characters and collapse whitespace; cards are single-paragraph. */
export function cleanText(value, maxLength) {
  const raw = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  const flat = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** Normalize a level to one of the four card colors. */
export function normalizeLevel(value) {
  return value === 'success' || value === 'warning' || value === 'urgent' || value === 'info'
    ? value
    : 'info';
}
