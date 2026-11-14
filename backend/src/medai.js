// "医学智能" feed: top-journal papers (PubMed) + medical-AI arXiv papers
// accepted at top venues, scored by venue tier + the subscriber's keywords.
import { fetchArxivQuery } from './arxiv.js';
import { fetchPubmedPapers } from './pubmed.js';
import { MEDAI_CONF, MEDAI_JOURNALS, buildArxivMedQuery, detectVenue, isMedical } from './sources.js';
import { rankPapers } from './ranker.js';

export function wantsMedai(categories) {
  return categories.includes(MEDAI_JOURNALS) || categories.includes(MEDAI_CONF);
}

// arXiv doesn't announce on weekends and venue-tagged papers are sparse, so look
// back further than the main feed; the `sends` table prevents repeats.
const MEDAI_ARXIV_WINDOW_HOURS = 96;

export function medaiSlots(topN) {
  return Math.min(10, Math.max(5, Math.ceil(topN / 2)));
}

// Returns candidate papers (unranked) for the selected medai sources.
export async function fetchMedaiCandidates(categories, env, now = new Date()) {
  const freshCutoff = new Date(now.getTime() - MEDAI_ARXIV_WINDOW_HOURS * 3600 * 1000);
  const tasks = [];
  if (categories.includes(MEDAI_JOURNALS)) {
    tasks.push(fetchPubmedPapers(env).catch((e) => {
      console.error('PubMed fetch failed:', e?.message || e);
      return [];
    }));
  }
  if (categories.includes(MEDAI_CONF)) {
    tasks.push(fetchArxivQuery(buildArxivMedQuery(), 150)
      .then((papers) => papers
        .filter((p) => p.published && new Date(p.published) >= freshCutoff && isMedical(p))
        .map((p) => ({ ...p, venue: detectVenue(p.comment, p.journalRef), source: 'arxiv-med' })))
      .catch((e) => {
        console.error('arXiv medical fetch failed:', e?.message || e);
        return [];
      }));
  }
  return (await Promise.all(tasks)).flat();
}

// Venue-tagged papers first, split evenly between journals (PubMed) and
// conferences (arXiv) so neither crowds the other out; arXiv preprints
// without a top venue only fill remaining slots when they match keywords.
export function selectMedai(candidates, keywords, slots) {
  const scored = rankPapers(candidates, keywords, candidates.length)
    .map((p) => ({ ...p, kwScore: p.score, score: p.score + (p.venue?.score || 0) }));
  const byScore = (a, b) => b.score - a.score || (b.published || '').localeCompare(a.published || '');
  // Accepted / published venues score >= 3; "submitted to X", workshops and challenges score lower.
  const isTopVenue = (p) => p.venue && p.venue.score >= 3;

  const journals = scored.filter((p) => isTopVenue(p) && p.source === 'pubmed').sort(byScore);
  const confs = scored.filter((p) => isTopVenue(p) && p.source !== 'pubmed').sort(byScore);
  const half = Math.ceil(slots / 2);
  const picked = [...journals.slice(0, half), ...confs.slice(0, slots - Math.min(half, journals.length))];
  if (picked.length < slots) {
    const rest = [...journals.slice(half), ...confs.slice(slots - Math.min(half, journals.length))].sort(byScore);
    picked.push(...rest.slice(0, slots - picked.length));
  }
  if (picked.length < slots) {
    const fill = scored.filter((p) => !isTopVenue(p) && p.kwScore > 0).sort(byScore);
    picked.push(...fill.slice(0, slots - picked.length));
  }
  return picked.sort(byScore);
}
