function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function escapeMd(s) {
  return String(s).replace(/[*_`\[\]()]/g, '\\$&');
}

function authorsLine(authors) {
  const head = authors.slice(0, 4).join(', ');
  return authors.length > 4 ? `${head} 等` : head;
}

function formatMatches(matches) {
  if (!matches || matches.length === 0) return null;
  const titleKws = [...new Set(matches.filter((m) => m.where === 'title').map((m) => m.keyword))];
  const absKws = [...new Set(matches.filter((m) => m.where === 'abstract').map((m) => m.keyword))];
  const parts = [];
  if (titleKws.length) parts.push(`标题命中：${titleKws.join('、')}`);
  if (absKws.length) parts.push(`摘要命中：${absKws.join('、')}`);
  return parts.join(' · ');
}

function venueBadge(p) {
  if (!p.venue?.name) return '';
  return `<span style="display:inline-block;font-size:11px;font-weight:600;color:#7c2d12;background:#ffedd5;border-radius:3px;padding:1px 6px;margin-right:6px;vertical-align:middle">${escapeHtml(p.venue.name)}</span>`;
}

function renderItemHtml(p, n) {
  const matchLine = formatMatches(p.matches);
  const hasRelevance = matchLine || (typeof p.score === 'number' && p.score > 0);
  const relevanceHtml = p.reason ? `
      <div style="font-size:12px;color:#0369a1;background:#f0f9ff;border-left:3px solid #38bdf8;padding:4px 8px;margin:6px 0;border-radius:3px">
        推荐理由：${escapeHtml(p.reason)} · 相关性 ${p.relevance}/10
      </div>` : hasRelevance ? `
      <div style="font-size:12px;color:#0369a1;background:#f0f9ff;border-left:3px solid #38bdf8;padding:4px 8px;margin:6px 0;border-radius:3px">
        ${escapeHtml(matchLine || '')}${matchLine && typeof p.score === 'number' ? ' · ' : ''}${typeof p.score === 'number' ? `相关性分 ${p.score}` : ''}
      </div>` : '';
  const summaryHtml = p.aiSummary
    ? `<div style="font-size:14px;line-height:1.55;color:#1e293b;margin:6px 0">${escapeHtml(p.aiSummary)}</div>`
    : p.aiError
      ? `<div style="font-size:12px;line-height:1.5;color:#b45309;background:#fffbeb;border-left:3px solid #f59e0b;padding:4px 8px;margin:6px 0;border-radius:3px">AI 摘要生成失败：${escapeHtml(p.aiError)}</div>`
      : '';
  return `
    <li style="margin-bottom:18px;list-style:none;padding-left:0">
      <div style="font-weight:600;font-size:15px;line-height:1.4">
        ${n}. ${venueBadge(p)}<a href="${escapeHtml(p.url || p.id)}" style="color:#0f172a;text-decoration:none">${escapeHtml(p.title)}</a>
      </div>
      <div style="color:#64748b;font-size:13px;margin:4px 0">${escapeHtml(authorsLine(p.authors))}</div>
      ${relevanceHtml}
      ${summaryHtml}
      <div style="font-size:12px;color:#94a3b8;margin-top:4px">${escapeHtml(p.categories.join(' · '))}</div>
    </li>`;
}

function sectionTitleHtml(text) {
  return `<h2 style="font-size:16px;margin:24px 0 12px;padding-top:16px;border-top:1px solid #e2e8f0">${escapeHtml(text)}</h2>`;
}

export function renderEmailHtml(papers, dateStr, medai = []) {
  const total = papers.length + medai.length;
  const arxivHtml = papers.length
    ? `${medai.length ? sectionTitleHtml('arXiv 新论文') : ''}<ul style="padding:0;margin:0">${papers.map((p, i) => renderItemHtml(p, i + 1)).join('')}</ul>`
    : '';
  const medaiHtml = medai.length
    ? `${sectionTitleHtml('医学智能精选 · 医学影像 & AI for Healthcare')}<ul style="padding:0;margin:0">${medai.map((p, i) => renderItemHtml(p, papers.length + i + 1)).join('')}</ul>`
    : '';
  const heading = medai.length ? '每日论文' : '每日 arXiv 论文';
  return `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:680px;margin:0 auto;padding:24px;color:#0f172a;background:#f8fafc">
    <div style="background:white;padding:24px;border-radius:8px">
      <h1 style="font-size:20px;margin:0 0 4px">${heading}</h1>
      <div style="color:#64748b;font-size:13px;margin-bottom:20px">${escapeHtml(dateStr)} · 共 ${total} 篇</div>
      ${arxivHtml}
      ${medaiHtml}
    </div>
    <div style="text-align:center;color:#94a3b8;font-size:12px;margin-top:16px">daily-paper-agent</div>
  </body></html>`;
}

function renderItemMd(p, n) {
  const venue = p.venue?.name ? `【${escapeMd(p.venue.name)}】` : '';
  const title = escapeMd(p.title);
  const authors = escapeMd(authorsLine(p.authors));
  const matchLine = formatMatches(p.matches);
  const hasRelevance = matchLine || (typeof p.score === 'number' && p.score > 0);
  const relevance = p.reason
    ? `\n_${escapeMd(`推荐理由：${p.reason} · 相关性 ${p.relevance}/10`)}_`
    : hasRelevance
    ? `\n_${escapeMd([matchLine, typeof p.score === 'number' ? `分数 ${p.score}` : ''].filter(Boolean).join(' · '))}_`
    : '';
  const summary = p.aiSummary
    ? `\n${escapeMd(p.aiSummary)}`
    : p.aiError
      ? `\n_AI 摘要失败：${escapeMd(p.aiError)}_`
      : '';
  return `*${n}. ${venue}${title}*\n${authors}${relevance}${summary}\n${p.url || p.id}`;
}

export function renderMarkdown(papers, dateStr, medai = []) {
  const total = papers.length + medai.length;
  const head = medai.length
    ? `*每日论文 · ${escapeMd(dateStr)} · ${total} 篇*\n\n`
    : `*每日 arXiv · ${escapeMd(dateStr)} · ${total} 篇*\n\n`;
  const parts = papers.map((p, i) => renderItemMd(p, i + 1));
  if (medai.length) {
    parts.push('*— 医学智能精选 —*');
    parts.push(...medai.map((p, i) => renderItemMd(p, papers.length + i + 1)));
  }
  return head + parts.join('\n\n');
}
