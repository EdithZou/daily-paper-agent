const ENDPOINT = 'https://export.arxiv.org/api/query';
const RSS = 'https://rss.arxiv.org/rss/';
const UA = 'daily-paper-agent/0.2';
const BACKOFFS_MS = [5000, 12000, 25000];
const MAX_RETRY_AFTER_MS = 30000;

export async function fetchArxivPapers(categories, maxResults = 100) {
  const query = categories.map((c) => `cat:${c}`).join('+OR+');
  return fetchArxivQuery(query, maxResults);
}

// `searchQuery` may be a raw arXiv query string (e.g. "(cat:cs.CV) AND (abs:medical)");
// spaces are encoded as '+', other reserved characters are percent-encoded.
export async function fetchArxivQuery(searchQuery, maxResults = 100) {
  const query = encodeURIComponent(searchQuery).replace(/%20/g, '+').replace(/%2B/g, '+');
  const url = `${ENDPOINT}?search_query=${query}&sortBy=submittedDate&sortOrder=descending&max_results=${maxResults}`;
  const totalAttempts = BACKOFFS_MS.length + 1;

  let lastStatus = null;
  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept': 'application/atom+xml' },
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 600, '300-599': 0 } },
    });
    if (r.ok) return parseAtom(await r.text());
    lastStatus = r.status;
    if (r.status !== 429 && r.status < 500) {
      throw new Error(`arXiv ${r.status} (non-retryable) for ${url}`);
    }
    if (attempt === totalAttempts - 1) break;
    const wait = resolveBackoff(r, attempt);
    console.warn(`arXiv ${r.status}, retry in ${wait}ms (attempt ${attempt + 1}/${totalAttempts})`);
    await new Promise((res) => setTimeout(res, wait));
  }
  throw new Error(`arXiv ${lastStatus} after ${totalAttempts} attempts for ${url}`);
}

// The export API began returning 403 to all clients (2026-12-02), so the daily
// feeds come from the official RSS: one request returns every paper announced
// today in the given categories (empty on weekends). Fetched once per
// invocation and shared by all subscribers.
const rssMemo = new Map();

export function fetchArxivRss(categories) {
  const key = [...new Set(categories)].sort().join('+');
  const hit = rssMemo.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.p;
  const p = fetchRss(key).catch((e) => { rssMemo.delete(key); throw e; });
  rssMemo.set(key, { p, at: Date.now() });
  return p;
}

async function fetchRss(key) {
  const url = RSS + key;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept': 'application/rss+xml' },
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 600, '300-599': 0 } },
    });
    if (r.ok) return parseRss(await r.text());
    if ((r.status !== 429 && r.status < 500) || attempt >= 2) throw new Error(`arXiv RSS ${r.status} for ${url}`);
    await new Promise((res) => setTimeout(res, resolveBackoff(r, attempt)));
  }
}

export function parseRss(xml) {
  const out = [];
  let i = 0;
  for (;;) {
    const start = xml.indexOf('<item>', i);
    if (start < 0) break;
    const end = xml.indexOf('</item>', start);
    if (end < 0) break;
    const block = xml.slice(start + 6, end);
    i = end + 7;
    // "replace" = a revised old paper; keep only today's new / cross-listed ones.
    if (tag(block, 'arxiv:announce_type').startsWith('replace')) continue;
    const guid = tag(block, 'guid').match(/oai:arXiv\.org:(\S+)/)?.[1];
    if (!guid) continue;
    const desc = unescapeXml(tag(block, 'description'));
    const date = new Date(tag(block, 'pubDate'));
    out.push({
      id: `http://arxiv.org/abs/${guid}`,
      title: clean(unescapeXml(tag(block, 'title'))),
      summary: clean(desc.replace(/^[\s\S]*?Abstract:\s*/, '')),
      published: Number.isNaN(date.getTime()) ? '' : date.toISOString(),
      authors: unescapeXml(tag(block, 'dc:creator')).split(/,\s*|\s+and\s+/).map((a) => a.trim()).filter(Boolean),
      categories: block.split('<category>').slice(1).map((c) => c.slice(0, c.indexOf('<')).trim()),
      comment: '',
      journalRef: '',
    });
  }
  return out;
}

// RSS lacks comments / journal_ref (where "Accepted at MICCAI" lives), so look
// them up via OAI-PMH, one GetRecord per paper. Memoized across subscribers.
const OAI = 'https://oaipmh.arxiv.org/oai?verb=GetRecord&metadataPrefix=arXiv&identifier=oai:arXiv.org:';
const metaMemo = new Map();

export async function fillArxivMeta(papers, concurrency = 4) {
  let n = 0;
  const queue = [...papers];
  const worker = async () => {
    for (let p; (p = queue.shift());) {
      const id = p.id.match(/arxiv\.org\/abs\/([^\s?#]+?)(v\d+)?$/)?.[1];
      if (!id) continue;
      if (!metaMemo.has(id)) {
        metaMemo.set(id, fetch(OAI + id, { headers: { 'User-Agent': UA } })
          .then((r) => (r.ok ? r.text() : ''))
          .then((xml) => ({
            comment: clean(unescapeXml(tag(xml, 'comments'))),
            journalRef: clean(unescapeXml(tag(xml, 'journal-ref'))),
          }))
          .catch(() => ({ comment: '', journalRef: '' })));
      }
      const m = await metaMemo.get(id);
      p.comment = m.comment;
      p.journalRef = m.journalRef;
      if (m.comment || m.journalRef) n++;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return n;
}

// indexOf-based tag lookup: much cheaper than a fresh RegExp per field on a
// multi-MB feed (Workers CPU time is limited).
function tag(block, name) {
  const open = block.indexOf(`<${name}`);
  if (open < 0) return '';
  const gt = block.indexOf('>', open);
  const close = block.indexOf(`</${name}>`, gt);
  return gt < 0 || close < 0 ? '' : block.slice(gt + 1, close).trim();
}

function unescapeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
}

function resolveBackoff(response, attempt) {
  const retryAfter = response.headers.get('Retry-After');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
    }
  }
  const base = BACKOFFS_MS[attempt];
  const jitter = Math.floor(Math.random() * (base * 0.2));
  return base + jitter;
}

function parseAtom(xml) {
  const entries = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const idRaw = take(block, 'id');
    if (!idRaw) continue;
    entries.push({
      id: idRaw,
      title: clean(take(block, 'title')),
      summary: clean(take(block, 'summary')),
      published: take(block, 'published'),
      updated: take(block, 'updated'),
      authors: [...block.matchAll(/<author>\s*<name>([^<]+)<\/name>\s*<\/author>/g)].map((x) => x[1].trim()),
      categories: [...block.matchAll(/<category\s+term="([^"]+)"/g)].map((x) => x[1]),
      comment: clean(take(block, 'arxiv:comment')),
      journalRef: clean(take(block, 'arxiv:journal_ref')),
    });
  }
  return entries;
}

function take(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const m = block.match(re);
  return m ? m[1].trim() : '';
}

function clean(s) {
  return s.replace(/\s+/g, ' ').trim();
}
