// Per-isolate memo for work shared by subscribers due in the same minute
// (saves subrequests: the free Workers plan allows 50 per invocation).
const memo = new Map();
const TTL_MS = 10 * 60 * 1000;

export function once(key, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.p;
  const p = Promise.resolve().then(fn).catch((e) => { memo.delete(key); throw e; });
  memo.set(key, { p, at: Date.now() });
  return p;
}
