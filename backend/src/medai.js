// "医学智能" feed: top-journal papers (PubMed) + medical-AI arXiv papers
// accepted at top venues, scored by venue tier + the subscriber's keywords.
import { fetchArxivRss, fillArxivMeta } from './arxiv.js';
import { fetchPubmedPapers } from './pubmed.js';
import { ARXIV_MED_CATS, MEDAI_CONF, MEDAI_JOURNALS, detectVenue, isMedical, isMedicalJournalPaper, medicalRelevance } from './sources.js';
import { rankPapers } from './ranker.js';
import { once } from './memo.js';
import { enrichVenuesFromS2 } from './s2.js';

export function wantsMedai(categories) {
  return categories.includes(MEDAI_JOURNALS) || categories.includes(MEDAI_CONF);
}

// arXiv doesn't announce on weekends and venue-tagged papers are sparse, so look
// back further than the main feed; the `sends` table prevents repeats.
const MEDAI_ARXIV_WINDOW_HOURS = 96;

// Free Workers plan: 50 subrequests per invocation, shared by every subscriber
// due in that minute — so only the most relevant preprints get an OAI lookup.
const META_LOOKUPS = 16;

// Fixed number of medical-AI papers per email, independent of top_n.
export const MEDAI_SLOTS = 8;

export function medaiSlots() {
  return MEDAI_SLOTS;
}

// Returns candidate papers (unranked) for the selected medai sources.
export async function fetchMedaiCandidates(categories, env, now = new Date(), rssCats = ARXIV_MED_CATS) {
  const freshCutoff = new Date(now.getTime() - MEDAI_ARXIV_WINDOW_HOURS * 3600 * 1000);
  const tasks = [];
  if (categories.includes(MEDAI_JOURNALS)) {
    // PubMed's [tiab] filter is loose for broad journals (Science, TPAMI …), so
    // re-check that those papers are actually medical.
    tasks.push(once('pubmed', () => fetchPubmedPapers(env))
      .then((papers) => papers.filter((p) => !p.broadJournal || isMedicalJournalPaper(p)))
      .catch((e) => {
      console.error('PubMed fetch failed:', e?.message || e);
      return [];
    }));
  }
  if (categories.includes(MEDAI_CONF)) {
    // Venues: OAI comments / journal-ref for the most medical preprints, then
    // Semantic Scholar. Shared by all subscribers in this invocation.
    const med = new Set(ARXIV_MED_CATS);
    tasks.push(once(`arxiv-med:${[...new Set(rssCats)].sort()}`, () => fetchArxivRss(rssCats)
      .then((papers) => papers
        .filter((p) => p.published && new Date(p.published) >= freshCutoff
          && p.categories.some((c) => med.has(c)) && isMedical(p))
        .map((p) => ({ ...p, source: 'arxiv-med' })))
      .then(async (papers) => {
        const top = [...papers].sort((a, b) => medicalRelevance(b) - medicalRelevance(a)).slice(0, META_LOOKUPS);
        const withMeta = await fillArxivMeta(top);
        for (const p of papers) p.venue = detectVenue(p.comment, p.journalRef);
        const n = await enrichVenuesFromS2(papers, env);
        console.log(`arXiv medical: ${papers.length} papers, ${withMeta} with comments, S2 venues ${n}`);
        return papers;
      }))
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
  // kwScore = Claude's 0-10 relevance when available, else keyword hits.
  const scored = rankPapers(candidates, keywords, candidates.length)
    .map((p) => {
      const kw = typeof p.relevance === 'number' ? p.relevance : p.score;
      return { ...p, kwScore: kw, score: kw + (p.venue?.score || 0) + medicalRelevance(p) };
    });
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
    // Keyword-matching preprints first, then the most clearly medical ones,
    // so the section is always full.
    const fill = scored.filter((p) => !isTopVenue(p))
      .sort((a, b) => (b.kwScore > 0) - (a.kwScore > 0) || byScore(a, b));
    picked.push(...fill.slice(0, slots - picked.length));
  }
  return ensureHealthcareShare(picked, scored, slots, isTopVenue, byScore);
}

// Imaging papers dominate venue scores, so reserve ~1/3 of the slots for
// AI-for-healthcare papers (EHR, clinical LLMs, prediction, wearables …).
const IMAGING_TITLE = /\b(imag(e|es|ing)|segment\w*|MRI|CT|PET|ultrasound|sonograph\w*|echocardiograph\w*|radiograph\w*|radiolog\w*|patholog\w*|histolog\w*|whole[- ]slide|WSI|endoscop\w*|colonoscop\w*|X-ray|fundus|retinal|OCT|mammograph\w*|tomograph\w*|scans?|reconstruction|registration|SAM)\b/i;

const IMAGING_ABS = new RegExp(IMAGING_TITLE.source.replace('|scans?|reconstruction|registration|SAM', '|video'), 'gi');

// Imaging if the title says so, or the abstract mentions imaging terms >= 3 times.
export function isImaging(p) {
  if (IMAGING_TITLE.test(p.title || '')) return true;
  return ((p.summary || '').match(IMAGING_ABS) || []).length >= 3;
}

function ensureHealthcareShare(picked, scored, slots, isTopVenue, byScore) {
  const want = Math.floor(slots / 3);
  const have = picked.filter((p) => !isImaging(p)).length;
  if (have >= want) return picked.sort(byScore);
  const ids = new Set(picked.map((p) => p.id));
  const extra = scored
    .filter((p) => !ids.has(p.id) && !isImaging(p) && (isTopVenue(p) || p.kwScore > 0 || medicalRelevance(p) >= 2))
    .sort(byScore)
    .slice(0, want - have);
  // Drop the lowest-scoring imaging picks to make room.
  const imaging = picked.filter(isImaging).sort(byScore);
  const keepImaging = imaging.slice(0, Math.max(0, slots - (picked.length - imaging.length) - extra.length));
  return [...picked.filter((p) => !isImaging(p)), ...keepImaging, ...extra].sort(byScore);
}
