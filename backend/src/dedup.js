// Dedup against everything already sent to a subscriber:
//  - arXiv ids compare without the version suffix (2611.22189v1 == v2)
//  - titles compare fuzzily, so an arXiv preprint and its later journal
//    version (PubMed) — or a lightly retitled revision — count as the same.

const STOP = new Set(['a', 'an', 'the', 'of', 'for', 'and', 'in', 'on', 'with', 'via', 'to', 'by', 'from', 'using', 'based', 'towards', 'toward', 'its', 'at', 'as', 'is', 'are']);
const JACCARD_MIN = 0.75;

export function canonicalId(id) {
  const m = (id || '').match(/arxiv\.org\/abs\/([^\s?#]+?)(v\d+)?$/);
  return m ? `arxiv:${m[1]}` : id;
}

export function titleTokens(title) {
  return new Set(
    (title || '').toLowerCase().normalize('NFKD')
      .replace(/\b(multi|self|semi|pre|non|cross|co|inter|intra)[- ]/g, '$1')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ').filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

export class SentIndex {
  constructor(rows = []) {
    this.ids = new Set();
    this.titles = [];          // token sets
    this.postings = new Map(); // token -> indices into this.titles
    for (const r of rows) this.add(r.paper_id, r.title);
  }

  add(id, title) {
    if (id) this.ids.add(canonicalId(id));
    const toks = titleTokens(title);
    if (toks.size < 3) return;
    const idx = this.titles.push(toks) - 1;
    for (const t of toks) {
      let list = this.postings.get(t);
      if (!list) this.postings.set(t, (list = []));
      list.push(idx);
    }
  }

  has(paper) {
    if (this.ids.has(canonicalId(paper.id))) return true;
    const toks = titleTokens(paper.title);
    if (toks.size < 3) return false;
    const overlap = new Map();
    for (const t of toks) {
      for (const i of this.postings.get(t) || []) overlap.set(i, (overlap.get(i) || 0) + 1);
    }
    for (const [i, inter] of overlap) {
      const union = toks.size + this.titles[i].size - inter;
      if (inter / union >= JACCARD_MIN) return true;
    }
    return false;
  }
}
