// LLM relevance judging against the subscriber's research profile.
//   screenTitles: one call over every fresh title -> shortlist worth reading
//   scorePapers:  one call over title + abstract -> 0-10 score + reason (zh)
// Both are memoized per invocation (subscribers due in the same minute share
// the work; the free Workers plan allows 50 subrequests per invocation).
// Raw fetch, like summarizer.js: the Worker has no npm dependencies.
import { once } from './memo.js';

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-opus-5-5';
const ABSTRACT_CHARS = 1500;

export const MIN_RELEVANCE = 5;

const RUBRIC = `Score each paper 0-10 for how useful it is to THIS researcher, judging from the title and abstract:
10 = directly about their core problem (they would read it today)
7-9 = same problem area, or a method they could adopt directly
5-6 = clearly related; worth a skim
2-4 = only shares a keyword or a broad field
0-1 = unrelated
Be strict: a paper that merely mentions a keyword in passing scores <= 3.
Give "reason" in Chinese, one short sentence (<= 40 characters), saying what connects the paper to their work (or why it doesn't).`;

function model(env) {
  return env?.RERANK_MODEL || DEFAULT_MODEL;
}

async function callClaude(env, { system, user, schema, maxTokens, effort }) {
  const r = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model(env),
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    }),
  });
  if (!r.ok) {
    const body = (await r.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ');
    throw new Error(`Anthropic ${r.status}: ${body}`);
  }
  const data = await r.json();
  if (data.stop_reason === 'refusal') throw new Error('Anthropic refusal');
  if (data.stop_reason === 'max_tokens') throw new Error('Anthropic hit max_tokens');
  const text = (data.content || []).find((b) => b.type === 'text')?.text;
  if (!text) throw new Error('Anthropic: no text block');
  return JSON.parse(text);
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Titles only, all fresh papers -> up to `keep` ids worth reading in full.
export function screenTitles(papers, profile, env, keep = 40) {
  if (!papers.length) return Promise.resolve(new Set());
  const key = `screen:${model(env)}:${hash(profile)}:${hash(papers.map((p) => p.id).join(','))}`;
  return once(key, async () => {
    const list = papers.map((p, i) => `${i}\t${p.title}`).join('\n');
    const out = await callClaude(env, {
      system: `You screen arXiv titles for one researcher.\n\nTheir research profile:\n${profile}`,
      user: `Below are today's paper titles (index<TAB>title). Return the indices of up to ${keep} papers that could plausibly score 5+ on this rubric once the abstract is read — when in doubt, include it.\n\n${RUBRIC}\n\n${list}`,
      schema: {
        type: 'object',
        properties: { indices: { type: 'array', items: { type: 'integer' } } },
        required: ['indices'],
        additionalProperties: false,
      },
      maxTokens: 4000,
      effort: 'low',
    });
    return new Set(out.indices.filter((i) => papers[i]).slice(0, keep).map((i) => papers[i].id));
  });
}

// Title + abstract -> attaches p.relevance (0-10) and p.reason. Scores are
// cached per paper, so a second subscriber only pays for papers not seen yet.
const scoreCache = new Map();

export async function scorePapers(papers, profile, env) {
  const prefix = `${model(env)}:${hash(profile)}:`;
  const todo = papers.filter((p) => !scoreCache.has(prefix + p.id));
  if (todo.length) {
    const list = todo.map((p, i) => `[${i}] ${p.title}\n${(p.summary || '').slice(0, ABSTRACT_CHARS)}`).join('\n\n');
    const out = await callClaude(env, {
      system: `You judge papers for one researcher.\n\nTheir research profile:\n${profile}`,
      user: `${RUBRIC}\n\nScore every paper below; return one item per index.\n\n${list}`,
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                i: { type: 'integer' },
                score: { type: 'integer' },
                reason: { type: 'string' },
              },
              required: ['i', 'score', 'reason'],
              additionalProperties: false,
            },
          },
        },
        required: ['items'],
        additionalProperties: false,
      },
      maxTokens: 16000,
      effort: 'medium',
    });
    for (const it of out.items) {
      const p = todo[it.i];
      if (p) scoreCache.set(prefix + p.id, { relevance: Math.max(0, Math.min(10, it.score)), reason: it.reason });
    }
  }
  for (const p of papers) Object.assign(p, scoreCache.get(prefix + p.id) || { relevance: 0, reason: '' });
  return papers;
}

// The subscriber's profile, or their keyword list when none is set.
export function profileOf(sub) {
  if (sub.profile && sub.profile.trim()) return sub.profile.trim();
  const kw = (sub.keywords || '').split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
  return kw.length ? `Research interests (keywords): ${kw.join('; ')}` : '';
}
