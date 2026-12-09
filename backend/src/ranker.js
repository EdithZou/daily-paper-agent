// Keyword scoring: title hit +3, abstract hit +1.
// A keyword may combine terms with "&" ("ultrasound & imu"): every term must
// appear — all in the title scores +3, otherwise all in title+abstract +1.
// Short terms (<= 4 chars, e.g. "imu", "ct") match whole words only, so "imu"
// doesn't fire on "simulation".
export function parseKeywords(keywords) {
  return (keywords || '')
    .split(/[,\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((k) => ({ label: k, terms: k.split('&').map((t) => t.trim()).filter(Boolean).map(termMatcher) }))
    .filter((k) => k.terms.length);
}

function termMatcher(t) {
  if (t.length <= 4 && /^[a-z0-9-]+$/.test(t)) {
    const re = new RegExp(`(^|[^a-z0-9])${t.replace(/-/g, '\\-')}s?($|[^a-z0-9])`);
    return (s) => re.test(s);
  }
  return (s) => s.includes(t);
}

export function rankPapers(papers, keywords, topN) {
  const kw = parseKeywords(keywords);

  const scored = papers.map((p) => {
    const title = (p.title || '').toLowerCase();
    const abs = (p.summary || '').toLowerCase();
    const both = `${title} ${abs}`;
    let score = 0;
    const matches = [];
    for (const k of kw) {
      if (k.terms.length === 1) {
        if (k.terms[0](title)) {
          score += 3;
          matches.push({ keyword: k.label, where: 'title' });
        }
        if (k.terms[0](abs)) {
          score += 1;
          matches.push({ keyword: k.label, where: 'abstract' });
        }
      } else if (k.terms.every((m) => m(title))) {
        score += 3;
        matches.push({ keyword: k.label, where: 'title' });
      } else if (k.terms.every((m) => m(both))) {
        score += 1;
        matches.push({ keyword: k.label, where: 'abstract' });
      }
    }
    return { ...p, score, matches };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.published || '').localeCompare(a.published || '');
  });

  return scored.slice(0, topN);
}
