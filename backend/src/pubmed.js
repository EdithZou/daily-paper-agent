// Fetch recent medical-AI journal papers from PubMed E-utilities (free, no key).
import { buildPubmedQuery, journalInfo } from './sources.js';

const ESEARCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const EFETCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Without an API key NCBI rate-limits per IP, and Cloudflare egress IPs are
// shared, so 429s are common: retry with backoff (honouring Retry-After).
async function ncbiFetch(url, label) {
  const waits = [1500, 4000, 8000, 15000];
  for (let i = 0; ; i++) {
    // No edge cache: a cached 429 would poison every retry for the same URL.
    const r = await fetch(url);
    if (r.ok) return r;
    if ((r.status !== 429 && r.status < 500) || i >= waits.length) {
      throw new Error(`PubMed ${label} ${r.status}`);
    }
    const ra = Number(r.headers.get('Retry-After'));
    await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20000) : waits[i] + Math.random() * 500);
  }
}

function commonParams(env) {
  const p = new URLSearchParams({ db: 'pubmed', tool: 'daily-paper-agent' });
  if (env?.NCBI_EMAIL) p.set('email', env.NCBI_EMAIL);
  if (env?.NCBI_API_KEY) p.set('api_key', env.NCBI_API_KEY);
  return p;
}

export async function fetchPubmedPapers(env, { days = 7, max = 80 } = {}) {
  const sp = commonParams(env);
  sp.set('term', buildPubmedQuery());
  sp.set('reldate', String(days));
  sp.set('datetype', 'edat');
  sp.set('retmax', String(max));
  sp.set('sort', 'pub_date');
  sp.set('retmode', 'json');

  const r = await ncbiFetch(`${ESEARCH}?${sp}`, 'esearch');
  const ids = (await r.json())?.esearchresult?.idlist || [];
  if (ids.length === 0) return [];

  const fp = commonParams(env);
  fp.set('id', ids.join(','));
  fp.set('retmode', 'xml');
  await sleep(400);
  const r2 = await ncbiFetch(`${EFETCH}?${fp}`, 'efetch');
  return parsePubmedXml(await r2.text());
}

export function parsePubmedXml(xml) {
  const out = [];
  const re = /<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const pmid = text(take(block, 'PMID'));
    const title = text(take(block, 'ArticleTitle'));
    const absBlock = take(block, 'Abstract');
    const abstract = [...absBlock.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)]
      .map(([, attrs, body]) => {
        const label = attrs.match(/Label="([^"]+)"/)?.[1];
        const t = text(body);
        return label && t ? `${label}: ${t}` : t;
      })
      .filter(Boolean)
      .join(' ');
    if (!pmid || !title || !abstract) continue;

    const authors = [...block.matchAll(/<Author\b[^>]*>([\s\S]*?)<\/Author>/g)]
      .map(([, a]) => {
        const last = text(take(a, 'LastName'));
        const fore = text(take(a, 'ForeName'));
        return (fore ? `${fore} ${last}` : last || text(take(a, 'CollectiveName'))).trim();
      })
      .filter(Boolean);

    const iso = text(take(block, 'ISOAbbreviation'));
    const jtitle = text(take(block, 'Title'));
    const doi = block.match(/<ArticleId IdType="doi">([^<]+)<\/ArticleId>/)?.[1]?.trim();
    const j = journalInfo(iso, jtitle);

    out.push({
      id: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      url: doi ? `https://doi.org/${decode(doi)}` : `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      title,
      summary: abstract,
      published: pubDate(block),
      authors,
      categories: [j.name],
      venue: { name: j.name, score: j.score },
      broadJournal: j.filter !== false,
      source: 'pubmed',
    });
  }
  return out;
}

function pubDate(block) {
  const d = take(block, 'ArticleDate') || take(block, 'PubDate');
  const y = text(take(d, 'Year'));
  if (!y) return '';
  const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  let mo = text(take(d, 'Month')) || '01';
  mo = months[mo.slice(0, 3).toLowerCase()] || mo.padStart(2, '0');
  const day = (text(take(d, 'Day')) || '01').padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

function take(block, tag) {
  const m = (block || '').match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1] : '';
}

function text(s) {
  return decode((s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
