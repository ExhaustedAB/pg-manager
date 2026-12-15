// Small in-memory rate limiter (one app instance; resets on restart — enough to stop password guessing).
const hits = new Map();   // key -> { n, reset }

/** Counts one hit for `key`; returns true while the key is within `max` hits per `windowMs`. */
function allow(key, max, windowMs) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
  h.n += 1;
  if (hits.size > 50000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  return h.n <= max;
}
/** Is `key` already over `max` (without counting a new hit)? */
const blocked = (key, max) => { const h = hits.get(key); return !!h && h.reset > Date.now() && h.n >= max; };
const clear = (key) => hits.delete(key);
const reset = () => hits.clear();   // tests

module.exports = { allow, blocked, clear, reset };
