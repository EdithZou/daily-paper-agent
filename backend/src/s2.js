// Look up venues on Semantic Scholar for arXiv papers whose comment doesn't
// mention one (authors often post the camera-ready without updating it).
// One batch request per run; best effort — failures leave papers unchanged.
import { detectVenue } from './sources.js';

const BATCH = 'https://api.semanticscholar.org/graph/v1/paper/batch?fields=venue,journal,publicationVenue';

export function arxivIdOf(url) {
  return (url || '').match(/arxiv\.org\/abs\/([^v\s]+)/)?.[1] || null;
}

export async function enrichVenuesFromS2(papers, env) {
  const targets = papers.filter((p) => !(p.venue && p.venue.score >= 3) && arxivIdOf(p.id)).slice(0, 500);
  if (targets.length === 0) return 0;
  const headers = { 'Content-Type': 'application/json' };
  if (env?.SEMANTIC_SCHOLAR_API_KEY) headers['x-api-key'] = env.SEMANTIC_SCHOLAR_API_KEY;

  let rows;
  try {
    const r = await fetch(BATCH, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ids: targets.map((p) => `ARXIV:${arxivIdOf(p.id)}`) }),
    });
    if (!r.ok) {
      console.warn(`Semantic Scholar batch ${r.status}; skipping venue enrichment`);
      return 0;
    }
    rows = await r.json();
  } catch (e) {
    console.warn('Semantic Scholar batch failed:', e?.message || e);
    return 0;
  }

  let n = 0;
  targets.forEach((p, i) => {
    const row = rows?.[i];
    if (!row) return;
    const names = [row.venue, row.journal?.name, row.publicationVenue?.name]
      .filter((v) => v && !/^arxiv(\.org)?$/i.test(v.trim()));
    if (names.length === 0) return;
    // Published venue → pass as journalRef so it's not treated as "submitted".
    const v = detectVenue('', names.join(' | '));
    if (v && v.score > (p.venue?.score || 0)) {
      p.venue = { ...v, via: 'Semantic Scholar' };
      n++;
    }
  });
  return n;
}
