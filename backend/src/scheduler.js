import { fetchArxivRss } from './arxiv.js';
import { ARXIV_MED_CATS } from './sources.js';
import { rankPapers } from './ranker.js';
import { summarize } from './summarizer.js';
import { pushEmail, pushTelegram, pushServerChan } from './push.js';
import { renderEmailHtml, renderMarkdown } from './render.js';
import { fetchMedaiCandidates, medaiSlots, selectMedai, wantsMedai } from './medai.js';
import { SentIndex } from './dedup.js';
import { once } from './memo.js';
import { MIN_RELEVANCE, profileOf, scorePapers, screenTitles } from './rerank.js';

const FRESH_WINDOW_HOURS = 36;
const CATCHUP_MINUTES = 120;
const MEDAI_MIN_RELEVANCE = 4;

export async function runDailyPush(env) {
  const { results: subs } = await env.DB
    .prepare('SELECT * FROM subscriptions WHERE active = 1')
    .all();
  const now = new Date();

  for (const sub of subs) {
    try {
      const late = minutesSinceDelivery(now, sub.delivery_time, sub.timezone);
      // On time, plus catch-up retries every 15 min for 2 h if nothing went out.
      if (late === null || late > CATCHUP_MINUTES || late % 15 !== 0) continue;
      if (late > 0) {
        const since = new Date(now.getTime() - late * 60000).toISOString().slice(0, 19).replace('T', ' ');
        const done = await env.DB.prepare('SELECT 1 FROM sends WHERE subscription_id = ? AND sent_at >= ? LIMIT 1')
          .bind(sub.id, since).first();
        if (done) continue;
        console.log(`subscription ${sub.id}: catch-up attempt (+${late} min)`);
      }
      await processOne(sub, now, env);
    } catch (err) {
      console.error(`subscription ${sub.id} failed:`, err?.stack || err);
    }
  }
}

async function processOne(sub, now, env) {
  const allCats = JSON.parse(sub.categories);
  // "medai:*" entries are pseudo-categories that enable the medical-AI feed.
  const arxivCats = allCats.filter((c) => !c.startsWith('medai:'));
  const cutoff = new Date(now.getTime() - FRESH_WINDOW_HOURS * 3600 * 1000);

  const sentRows = await env.DB
    .prepare('SELECT paper_id, title FROM sends WHERE subscription_id = ?')
    .bind(sub.id)
    .all();
  // Matches by version-less arXiv id and by fuzzy title (preprint vs journal version).
  const sent = new SentIndex(sentRows.results);

  // One RSS request covers the main feed and the medical-AI arXiv candidates.
  const rssCats = [...arxivCats, ...(wantsMedai(allCats) ? ARXIV_MED_CATS : [])];

  const profile = profileOf(sub);
  let top = [];
  let papers = [];
  if (arxivCats.length) {
    try {
      papers = await fetchArxivRss(rssCats);
    } catch (e) {
      // Don't let one source sink the whole email (journals may still have papers).
      console.error(`subscription ${sub.id}: arXiv feed failed:`, e?.message || e);
    }
    const wanted = new Set(arxivCats);
    const fresh = papers.filter((p) => {
      const t = p.published ? new Date(p.published) : null;
      return t && t >= cutoff && p.categories.some((c) => wanted.has(c));
    });
    const ranked = rankPapers(fresh.filter((p) => !sent.has(p)), sub.keywords || '', fresh.length);
    let picks = ranked;
    if (profile && env.ANTHROPIC_API_KEY && ranked.length) {
      try {
        // Claude screens every title, then reads the shortlist's abstracts.
        const short = await screenTitles(ranked, profile, env);
        const cands = [
          ...ranked.filter((p) => short.has(p.id)),
          ...ranked.filter((p) => !short.has(p.id) && p.score >= 3).slice(0, 10),
        ];
        await scorePapers(cands, profile, env);
        picks = cands.filter((p) => p.relevance >= MIN_RELEVANCE)
          .sort((a, b) => b.relevance - a.relevance || b.score - a.score);
      } catch (e) {
        console.error(`subscription ${sub.id}: LLM rerank failed, using keywords:`, e?.message || e);
      }
    }
    for (const p of picks) {
      if (top.length >= sub.top_n) break;
      if (sent.has(p)) continue; // near-duplicate of a paper picked above
      top.push(p);
      sent.add(p.id, p.title);
    }
  }

  let medai = [];
  if (wantsMedai(allCats)) {
    // Higher venue first, so a journal version wins over its arXiv preprint.
    const fetched = (await fetchMedaiCandidates(allCats, env, now, rssCats))
      .sort((a, b) => (b.venue?.score || 0) - (a.venue?.score || 0));
    const batch = new SentIndex();
    const candidates = [];
    for (const p of fetched) {
      if (sent.has(p) || batch.has(p)) continue;
      batch.add(p.id, p.title);
      candidates.push(p);
    }
    let pool = candidates;
    if (profile && env.ANTHROPIC_API_KEY && candidates.length) {
      try {
        await scorePapers(candidates, profile, env);
        // Broad medical-AI papers score ~4-6 by the profile; drop the unrelated.
        pool = candidates.filter((p) => p.relevance >= MEDAI_MIN_RELEVANCE);
      } catch (e) {
        console.error(`subscription ${sub.id}: LLM scoring of medai failed, using keywords:`, e?.message || e);
      }
    }
    medai = selectMedai(pool, sub.keywords || '', medaiSlots());
  }

  if (top.length === 0 && medai.length === 0) return;

  if (sub.summary_lang !== 'none') {
    for (const p of [...top, ...medai]) {
      // Shared across subscribers in this invocation (subrequest budget).
      const res = await once(`sum:${sub.summary_lang}:${p.id}`, () => summarize(p, sub.summary_lang, env.ANTHROPIC_API_KEY));
      if (res?.ok) p.aiSummary = res.text;
      else if (res?.error) p.aiError = res.error;
    }
  }

  const dateStr = formatDateInTz(now, sub.timezone);
  const dispatch = await sendAll(sub, top, medai, dateStr, env);

  const stmts = [];
  for (const p of [...top, ...medai]) {
    for (const [channel, result] of Object.entries(dispatch)) {
      stmts.push(env.DB.prepare(`
        INSERT OR IGNORE INTO sends (subscription_id, paper_id, channel, status, error, title)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(sub.id, p.id, channel, result.ok ? 'ok' : 'fail', result.error || null, p.title || null));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
}

async function sendAll(sub, papers, medai, dateStr, env) {
  const out = {};
  const total = papers.length + medai.length;
  const subject = medai.length
    ? `每日论文 · ${dateStr} · ${total} 篇（医学智能 ${medai.length}）`
    : `每日 arXiv · ${dateStr} · ${total} 篇`;
  if (sub.email) {
    out.email = await pushEmail(sub.email, subject, renderEmailHtml(papers, dateStr, medai), env);
  }
  if (sub.telegram_chat_id) {
    out.telegram = await pushTelegram(sub.telegram_chat_id, renderMarkdown(papers, dateStr, medai), env);
  }
  if (sub.serverchan_key) {
    out.serverchan = await pushServerChan(sub.serverchan_key, subject, renderMarkdown(papers, dateStr, medai));
  }
  return out;
}


// Minutes elapsed since today's delivery time in the subscriber's timezone,
// or null if it hasn't come yet.
export function minutesSinceDelivery(now, deliveryTime, tz) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit',
  });
  const parts = fmt.formatToParts(now);
  const cur = Number(parts.find((p) => p.type === 'hour')?.value) % 24 * 60 + Number(parts.find((p) => p.type === 'minute')?.value);
  const [h, m] = (deliveryTime || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const diff = cur - (h * 60 + m);
  return diff >= 0 ? diff : null;
}

function formatDateInTz(now, tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return fmt.format(now);
}
