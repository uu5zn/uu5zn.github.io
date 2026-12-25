#!/usr/bin/env node
/**
 * 风向日报 静态站构建脚本
 * 读取仓库内已有的 Markdown / JSON / SVG 产物，生成：
 *  - 所有导航路由的静态 HTML（index.html 与 <route>/index.html）
 *  - /data/manifest.json（数据清单：URL、sha256、数据日期、新鲜度、字段概要）
 *  - /llms.txt 与 /llms-full.txt（AI agent 可读索引与全文合并）
 *  - /sitemap.xml（只包含真实 200 的页面）
 * 所有数字均来自 output/市场分析结果.json 或各报告原文，不在模板中硬编码。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const markedPkg = require('marked');
const marked = markedPkg.marked || markedPkg;

const ROOT = path.join(__dirname, '..');
const SITE = 'https://uu5zn.github.io';
// 不可在生成物里写入墙钟时间：否则每次定时构建都会产生 diff，触发无意义的提交与 Pages 部署。
// 所有“生成时间”均从数据集的 generated_at 推导（数据不变 → 输出逐字节不变 → 工作流跳过提交）。
const BUILD_DATE = '1970-01-01';
const LATEST_ROUTE = '/market-analysis/';

const abs = (p) => path.join(ROOT, p);
const exists = (p) => fs.existsSync(abs(p));
const read = (p) => { try { return fs.readFileSync(abs(p), 'utf8'); } catch (e) { return null; } };
const readBuf = (p) => { try { return fs.readFileSync(abs(p)); } catch (e) { return null; } };
const write = (p, content) => {
  const f = abs(p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content, 'utf8');
  return f;
};
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const urlPath = (rel) => '/' + String(rel).split('/').map(encodeURIComponent).join('/');
const siteUrl = (rel) => SITE + urlPath(rel);
const pad2 = (n) => String(n).padStart(2, '0');
const normDate = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

/* ---------------- 读取输入数据 ---------------- */
const market = (() => { try { return JSON.parse(read('output/市场分析结果.json') || 'null'); } catch (e) { return null; } })();
const execReport = (() => { try { return JSON.parse(read('output/执行报告.json') || 'null'); } catch (e) { return null; } })();
const D = (market && market.detailed_output) || {};
const ai = (market && market.ai_insights) || {};
const comp = ai.comprehensive_score || {};
const scores = comp.scores || {};
const alloc = comp.recommended_allocation || {};
const div = (market && market.divergence_analysis) || {};
const signals = Array.isArray(div.signals) ? div.signals : [];

const insightMap = {};
for (const item of (market && Array.isArray(market.insights) ? market.insights : [])) {
  if (Array.isArray(item) && item.length >= 2 && !(item[0] in insightMap)) insightMap[item[0]] = item[1];
}

/* ---------------- Markdown 渲染与日期解析 ---------------- */
function renderMarkdown(md) {
  if (!md) return '';
  let s = String(md).replace(/\r\n/g, '\n');
  // 报告内图片均为相对 output/ 的文件名，统一改成绝对且 URL 编码的 /output/ 路径
  s = s.replace(/!\[([^\]]*)\]\((?:\.\/)?([^/)]+\.(?:svg|png|jpe?g|gif|webp))\)/gi,
    (m, alt, file) => `![${alt}](/output/${encodeURIComponent(file)})`);
  let html = marked.parse(s, { gfm: true, breaks: true });
  html = html.replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g, '<pre class="mermaid">$1</pre>');
  return html;
}

function datesInHead(text, chars = 1000) {
  const re = /(20\d{2})[-年\/](\d{1,2})[-月\/](\d{1,2})/g;
  const out = [];
  let m;
  while ((m = re.exec(String(text || '').slice(0, chars)))) out.push(normDate(m[1], m[2], m[3]));
  return out;
}
function extractDataDate(text) {
  if (!text) return null;
  for (const label of ['数据日期', '报告日期', '数据时段', '数据期间']) {
    const re = new RegExp(label + '[^\\n]{0,80}');
    const line = re.exec(text.slice(0, 1500));
    if (line) { const ds = datesInHead(line[0], 200).sort(); if (ds.length) return ds[ds.length - 1]; }
  }
  const ds = datesInHead(text, 900).sort();
  return ds.length ? ds[ds.length - 1] : null;
}
function extractGeneratedAt(text) {
  const m = /(?:生成时间|报告生成时间|更新时间)[：:]\s*\**\s*([0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ]?[0-9]{2}:[0-9]{2}(?::[0-9]{2})?)?)/.exec(String(text || '').slice(0, 2500));
  return m ? m[1] : null;
}

/* ---------------- 报告与数据集定义 ---------------- */
const depthDefs = [
  { route: 'depth-zf', file: 'output/1-涨幅分布报.md', heading: '📊 涨幅分布分析', title: '市场观察日报（涨幅分布）',
    desc: '个股数量分布矩阵、60日涨幅分布、价格分位数分布、成交额集中度与价格指数。' },
  { route: 'depth-zs', file: 'output/2-主升概念报.md', heading: '🚀 主升概念分析', title: '主升概念分析报告',
    desc: '当前热门行业与概念、概念热度分布、概念轮动甘特图与市场情绪。' },
  { route: 'depth-tdx', file: 'output/5-TDX综合分析报.md', heading: '📋 TDX 综合分析', title: 'TDX 综合分析报告',
    desc: '通达信板块与个股聚类、行业热度综合分析。' },
  { route: 'depth-ai', file: 'output/3-ai_analysis_summary.md', heading: '🤖 AI 分析摘要', title: 'AI 分析摘要',
    desc: 'AI 对全市场指标与板块数据的综合摘要。' },
  { route: 'depth-zsai', file: 'output/3-走势AI分析报.md', heading: '📈 指标 AI 分析', title: '走势 AI 分析报告',
    desc: '带市场指标图表的 AI 走势分析。' },
  { route: 'depth-hb', file: 'output/4-合并解读.md', heading: '🔗 合并解读', title: '合并解读报告',
    desc: '多源趋势与指标的合并解读。' },
  { route: 'depth-etf', file: 'output/etf_report.md', heading: '💹 ETF 申赎分析', title: 'ETF 申赎分析报告',
    desc: 'ETF 份额申赎、规模结构、净申购率与份额-指数对照（数据期为一段区间）。' },
];

const reportDefs = [
  { id: 'today-report', group: '日报', file: 'today_report.md', title: '今日 A 股新闻分类摘要', route: '',
    desc: '当日 A 股新闻按政策、行业、地缘、流动性等分类汇总。' },
  { id: '5day-report', group: '日报', file: '5day_report.md', title: 'A 股市场情绪分析报告（最近 5 日）', route: '',
    desc: '近 5 日宏观叙事焦点、行业映射、交易警示与宏观叙事演化。' },
  ...depthDefs.map((d) => ({ id: d.route, group: '深度报告', file: d.file, title: d.title, route: d.route, desc: d.desc })),
  { id: 'market-report-md', group: '市场分析', file: 'output/市场分析报告.md', title: '每日市场分析报告（Markdown 版）', route: 'market-analysis',
    desc: '每日市场分析的文字/Markdown 版本，内容与 市场分析结果.json 对应。' },
  { id: 'readme', group: '说明文档', file: 'README.md', title: '站点与数据说明', route: '', desc: '项目说明与数据来源说明。', docsOnly: true },
  { id: 'index-md', group: '说明文档', file: 'index.md', title: '站点简介', route: '', desc: '站点简介。', docsOnly: true },
];
const jsonDefs = [
  { id: 'market-analysis-json', group: '结构化数据', file: 'output/市场分析结果.json', title: '市场分析结果（结构化 JSON）', route: 'market-analysis',
    desc: 'insights（核心洞察）、detailed_output（7 个指标文字解读）、ai_insights（评分与配置建议）、divergence_analysis（偏离信号）。数据日期取自 ai_insights.timestamp。' },
  { id: 'execution-report-json', group: '执行日志', file: 'output/执行报告.json', title: '执行报告（管线日志 JSON）', route: '',
    desc: '数据管线任务执行日志（tasks/errors/warnings/charts/market_signals），洞察字段与 市场分析结果.json 部分重复。数据日期取自 start_time。' },
];

function extractDataDateFromJson(def, obj) {
  if (!obj) return null;
  if (def.file.endsWith('市场分析结果.json')) {
    const ts = (obj.ai_insights && obj.ai_insights.timestamp) || null;
    return ts ? normDate(.../(\d{4})-(\d{1,2})-(\d{1,2})/.exec(ts).slice(1)) : null;
  }
  if (def.file.endsWith('执行报告.json')) {
    const ts = obj.start_time || null;
    return ts ? normDate(.../(\d{4})-(\d{1,2})-(\d{1,2})/.exec(ts).slice(1)) : null;
  }
  return null;
}
function extractGeneratedAtFromJson(def, obj) {
  if (!obj) return null;
  if (def.file.endsWith('市场分析结果.json')) return (obj.ai_insights && obj.ai_insights.timestamp) || null;
  if (def.file.endsWith('执行报告.json')) return obj.start_time || null;
  return null;
}

function jsonOutline(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) {
      out[k] = { type: 'array', length: v.length, item: v.length ? (Array.isArray(v[0]) ? `tuple(${v[0].length})` : (v[0] && typeof v[0] === 'object' ? Object.keys(v[0]) : typeof v[0])) : null };
    } else if (v && typeof v === 'object') {
      out[k] = { type: 'object', keys: Object.keys(v) };
    } else {
      out[k] = { type: typeof v };
    }
  }
  return out;
}

/* ---------------- 构建数据集清单 ---------------- */
const datasets = [];
for (const def of reportDefs) {
  const buf = readBuf(def.file);
  if (!buf) { console.warn('[build] 缺少文件，跳过:', def.file); continue; }
  const text = buf.toString('utf8');
  datasets.push({
    id: def.id, kind: 'markdown', group: def.group, title: def.title, description: def.desc,
    url: siteUrl(def.file), path: '/' + def.file, format: 'text/markdown; charset=utf-8',
    bytes: buf.length, sha256: sha256(buf),
    data_date: def.docsOnly ? null : extractDataDate(text),
    generated_at: def.docsOnly ? null : extractGeneratedAt(text),
    page_url: SITE + '/' + (def.route ? def.route + '/' : ''),
    route: '/' + (def.route ? def.route + '/' : ''),
  });
}
for (const def of jsonDefs) {
  const buf = readBuf(def.file);
  if (!buf) { console.warn('[build] 缺少文件，跳过:', def.file); continue; }
  const obj = JSON.parse(buf.toString('utf8'));
  datasets.push({
    id: def.id, kind: 'json', group: def.group, title: def.title, description: def.desc,
    url: siteUrl(def.file), path: '/' + def.file, format: 'application/json; charset=utf-8',
    bytes: buf.length, sha256: sha256(buf),
    data_date: extractDataDateFromJson(def, obj),
    generated_at: extractGeneratedAtFromJson(def, obj),
    page_url: SITE + '/' + (def.route ? def.route + '/' : ''),
    route: '/' + (def.route ? def.route + '/' : ''),
    json_outline: jsonOutline(obj),
  });
}
// 图表文件
const outputFiles = (() => { try { return fs.readdirSync(abs('output')).sort(); } catch (e) { return []; } })();
for (const f of outputFiles) {
  const lower = f.toLowerCase();
  const isSvg = lower.endsWith('.svg');
  const isPng = lower.endsWith('.png');
  if (!isSvg && !isPng) continue;
  const rel = 'output/' + f;
  const buf = readBuf(rel);
  if (!buf) continue;
  let dataDate = null;
  if (isSvg) {
    const head = buf.toString('utf8', 0, Math.min(buf.length, 12000));
    const m = /<dc:date>([^<]+)<\/dc:date>/i.exec(head);
    if (m) dataDate = normDate(.../(\d{4})-(\d{1,2})-(\d{1,2})/.exec(m[1]).slice(1));
  }
  datasets.push({
    id: 'chart-' + f.replace(/\.[^.]+$/, ''), kind: isSvg ? 'chart-svg' : 'chart-png', group: '图表',
    title: f, description: isSvg
      ? 'SVG 渲染图表。图中文字通常是 <path> 轮廓而非 <text>，数值不可从 SVG 解析；请使用对应 JSON/Markdown 报告中的数值。'
      : 'PNG 渲染图表（位图，数值不可直接解析）；请使用对应 JSON/Markdown 报告中的数值。',
    url: siteUrl(rel), path: '/' + rel,
    format: isSvg ? 'image/svg+xml' : 'image/png',
    bytes: buf.length, sha256: sha256(buf),
    data_date: dataDate, generated_at: dataDate,
    page_url: SITE + '/',
    route: '/',
  });
}

const datedAll = datasets.filter((d) => d.kind === 'json' || d.kind === 'markdown').map((d) => d.data_date).filter(Boolean).sort();
const latestDataDate = datedAll.length ? datedAll[datedAll.length - 1] : BUILD_DATE;
const daysBetween = (a, b) => (a && b) ? Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) : null;
for (const d of datasets) {
  d.age_days = d.data_date ? daysBetween(d.data_date, latestDataDate) : null;
  d.is_stale = !!(d.data_date && d.data_date < latestDataDate);
  d.page_url = d.page_url || SITE + '/';
  d.route = d.route || '/';
}
const datasetByFile = Object.fromEntries(datasets.map((d) => [d.path.replace(/^\//, ''), d]));

// 数据驱动的生成时间（取所有数据集 generated_at 的最大值，统一为 UTC ISO），保证构建可复现。
const DATA_ISO = (() => {
  let best = '';
  for (const d of datasets) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(d.generated_at || ''));
    if (!m) continue;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}.000Z`;
    if (iso > best) best = iso;
  }
  return best || `${latestDataDate || BUILD_DATE}T00:00:00.000Z`;
})();

/* ---------------- 从 insights 解析页面用的动态数值 ---------------- */
const stripLeading = (s, label) => String(s || '').replace(new RegExp('^' + label), '').trim();
const rot = insightMap['行业轮动'] || '';
const rotStrength = (rot.match(/强度\s*([\d.]+%)/) || [])[1] || '—';
const rotLeaders = stripLeading(rot, '行业轮动').replace(/强度\s*[\d.]+%/, '').trim() || '—';

const idxText = insightMap['指数差异'] || '';
const idxTokens = idxText.split(/\s+/).filter(Boolean);
const idxMain = idxTokens[0] || '—';
const idxSub = idxTokens.slice(1).join(' ') || '—';

const riskText = insightMap['风险环境'] || '';
const riskVixIns = (riskText.match(/VIX\s*([\d.]+)/) || [])[1] || '';
const riskBondIns = (riskText.match(/([\d.]+)%/) || [])[1] || '';
const riskLabelIns = stripLeading(stripLeading(stripLeading(riskText, '风险环境'), 'VIX\\s*[\\d.]+'), '美国债\\s*[\\d.]+%').trim();

const cuText = insightMap['中美联动'] || '';
const cuHsi = (cuText.match(/恒指\s*(-?[\d.]+%)/) || [])[1] || '';
const cuFx = (cuText.match(/汇率\s*(-?[\d.]+%)/) || [])[1] || '';
const cuCorr = (cuText.match(/HSI-RS2000\(([^)]*)\)/) || [])[1] || '';
const cuStatus = stripLeading(cuText, '中美联动')
  .replace(/恒指\s*-?[\d.]+%/, '').replace(/汇率\s*-?[\d.]+%/, '')
  .replace(/HSI-RS2000\([^)]*\)/, '').replace(/[🤝⚡↔️↕️🔀]/gu, '').trim() || '—';

const liqText = insightMap['流动性'] || '';
const liqFin = (liqText.match(/融资\s*([\d.]+亿)/) || [])[1]
  || ((D.liquidity_conditions || '').match(/融资余额:\s*([\d.]+亿)/) || [])[1] || '—';
const liqShibor = (liqText.match(/Shibor\s*([\d.]+%)/) || [])[1]
  || ((D.liquidity_conditions || '').match(/Shibor 1M:\s*([\d.]+%)/) || [])[1] || '—';
const liqStateEmoji = (liqText.match(/([🟢🟡🔴])/u) || [])[1] || '';
const liqState = stripLeading(stripLeading(stripLeading(liqText, '流动性'), '融资\\s*[\\d.]+亿'), 'Shibor\\s*[\\d.]+%')
  .replace(/[🟢🟡🔴]/gu, '').trim() || '—';

const spText = insightMap['股债利差'] || '';
const spVal = (spText.match(/利差\s*(-?[\d.]+)/) || [])[1] || '—';
const spPct = (spText.match(/\((\d+)分位\)/) || [])[1] || '';
const spQuality = spPct ? (Number(spPct) >= 50 ? '性价比高' : '性价比低') : '—';

const oilText = insightMap['油金比'] || '';
const oilVal = (oilText.match(/当前值\s*(-?[\d.]+)/) || [])[1] || '—';
const oilPct = (oilText.match(/\((\d+)分位\)/) || [])[1] || '';
const oilDay = (oilText.match(/当日\s*(-?[\d.]+%)/) || [])[1] || '';
const oilDev = (oilText.match(/偏离度\s*([^\s]+)/) || [])[1] || '';

const riskDetail = D.risk_regime || '';
const vixM = /VIX:\s*([\d.]+)\s*\((\d+)分位\)/.exec(riskDetail);
const bondM = /10Y国债:\s*([\d.]+)%\s*\((\d+)分位\)/.exec(riskDetail);
const riskLevelM = /风险等级:\s*([^\n]+)/.exec(riskDetail);
const riskScoreM = /综合风险评分:\s*([^\n]+)/.exec(riskDetail);
const vixVal = (vixM && vixM[1]) || riskVixIns || '—';
const vixPct = (vixM && vixM[2]) || '';
const bondVal = (bondM && bondM[1]) || riskBondIns || '—';
const bondPct = (bondM && bondM[2]) || '';
const riskLevel = (riskLevelM && riskLevelM[1].trim()) || riskLabelIns || '—';
const riskScoreRaw = (riskScoreM && riskScoreM[1].trim()) || '';
const totalSignals = div.total_signals ?? signals.length;
const highSeverity = div.high_severity ?? signals.filter((s) => Number(s.severity) >= 0.8).length;
const compScore = comp.comprehensive_score ?? '—';
const marketState = comp.market_state || '—';

/* ---------------- HTML 片段助手 ---------------- */
const imgTag = (rel, alt) => exists(rel)
  ? `<img src="${esc(urlPath(rel))}" alt="${esc(alt)}" loading="lazy">` : '';
const preBlock = (text) => `<pre>${esc(text || '暂无数据')}</pre>`;
const panel = (titleHtml, inner) => `<div class="panel"><h4>${titleHtml}</h4>${inner}</div>`;
const statCard = (label, value, sub) => `<div class="stat-card"><p class="stat-label">${esc(label)}</p>`
  + `<p class="stat-value">${esc(value)}</p>${sub ? `<p class="stat-sub">${esc(sub)}</p>` : ''}</div>`;
const fmtPctAlloc = (v) => {
  if (v === undefined || v === null) return '—';
  const n = Number(v);
  return Number.isFinite(n) ? `${(n <= 1 ? n * 100 : n).toFixed(0)}%` : String(v);
};
const allocText = () => {
  const names = { stock: '股票', bond: '债券', gold: '黄金', cash: '现金', a_share: 'A股', us_stock: '美股' };
  const parts = Object.entries(alloc).map(([k, v]) => `${names[k] || k} ${fmtPctAlloc(v)}`);
  return parts.length ? parts.join(' · ') : '—';
};

function pageMeta(rawRel) {
  const ds = rawRel ? datasetByFile[rawRel] : null;
  const dd = ds && ds.data_date;
  let out = `<p class="page-meta">站点最新数据日期：${esc(latestDataDate)}`
    + (dd ? ` · 本页数据日期：${esc(dd)}` : '')
    + (rawRel ? ` · 原始数据：<a href="${esc(urlPath(rawRel))}">${esc(rawRel)}</a>` : '')
    + ' · 机器索引：<a href="/llms.txt">llms.txt</a> · <a href="/data/manifest.json">data/manifest.json</a></p>';
  if (ds && ds.is_stale) {
    out += `<div class="stale-banner">⚠️ 本页数据日期为 ${esc(dd)}，早于站点最新数据日期 ${esc(latestDataDate)}（落后 ${esc(String(ds.age_days))} 天），可能不是最新数据；最新数据见 <a style="color:#f5b041;text-decoration:underline" href="${LATEST_ROUTE}">市场分析</a> 与 <a style="color:#f5b041;text-decoration:underline" href="/data/manifest.json">manifest.json</a>。</div>`;
  }
  return out;
}

function dataLinksHtml(rawRel) {
  const items = [];
  if (rawRel) items.push(`<li>本页原始数据：<a href="${esc(urlPath(rawRel))}">${esc(rawRel)}</a></li>`);
  items.push('<li><a href="/llms.txt">/llms.txt</a> — 全站数据索引（给 AI agent）</li>');
  items.push('<li><a href="/llms-full.txt">/llms-full.txt</a> — 全部文本报告合并版</li>');
  items.push('<li><a href="/data/manifest.json">/data/manifest.json</a> — 数据清单（URL、类型、数据日期、大小、sha256、JSON 字段概要）</li>');
  items.push('<li><a href="/output/市场分析结果.json">/output/市场分析结果.json</a> — 当日结构化市场分析结果</li>');
  return `<div class="data-links"><h4>🤖 机器可读数据 / Raw data</h4><ul>${items.join('')}</ul></div>`;
}

function insightsHtml() {
  const list = (market && Array.isArray(market.insights) ? market.insights : [])
    .map(([c, t]) => `<li><strong>${esc(c)}:</strong> ${esc(t)}</li>`).join('');
  return list ? `<ul>${list}</ul>` : '<p>暂无数据</p>';
}

/* ---------------- 各页面正文 ---------------- */
function homeContent() {
  const todayMd = read('today_report.md') || '';
  const fiveMd = read('5day_report.md') || '';
  return `
<p class="page-meta">最新数据日期：${esc(latestDataDate)} · 数据生成时间：${esc(DATA_ISO)} · <a href="/llms.txt">llms.txt</a> · <a href="/llms-full.txt">llms-full.txt</a> · <a href="/data/manifest.json">data/manifest.json</a></p>
<div class="report-section">
  <h2 class="section-title">📅 今日报告</h2>
  <div class="markdown-content">${renderMarkdown(todayMd)}</div>
</div>
<hr class="sep">
<div class="report-section">
  <h2 class="section-title">📊 5天报告</h2>
  <div class="markdown-content">${renderMarkdown(fiveMd)}</div>
</div>
<section class="panel" style="margin-top:35px">
  <h4>🔍 核心市场洞察（来自 output/市场分析结果.json → insights）</h4>
  ${insightsHtml()}
</section>
${dataLinksHtml('output/市场分析结果.json')}`;
}

function depthContent(def) {
  const ds = datasetByFile[def.file];
  const md = read(def.file) || '（暂无报告内容）';
  return `
<h2 class="section-title">${def.heading}</h2>
${pageMeta(def.file)}
<div class="depth-report-container">
  <div class="markdown-content">${renderMarkdown(md)}</div>
</div>
${dataLinksHtml(def.file)}`;
}

function financingBalanceContent() {
  return `
<h2 class="section-title">💰 融资余额</h2>
<p class="panel" style="padding:14px 18px">分析融资余额变化与股汇变化、大盘指数的同步趋势，识别市场杠杆水平和资金流向。</p>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('融资余额', liqFin, `状态：${liqStateEmoji} ${liqState}`)}
  ${statCard('Shibor 1M', liqShibor, '银行间流动性指标')}
  ${statCard('AI 流动性评分', String(scores.liquidity ?? '—'), '0-100，越高越宽松')}
</div>
<div class="grid-2">
  <div class="panel"><h4>🔻 融资余额变化与股汇变化同步趋势</h4><p>展示融资余额与 A 股、汇率变化的联动关系。</p>${imgTag('output/rongziyue_1.svg', '融资余额与股汇变化趋势')}</div>
  <div class="panel"><h4>🔻 融资余额与大小盘指数同步趋势</h4><p>对比融资余额与大盘、小盘指数的同步走势。</p>${imgTag('output/rongziyue_2.svg', '融资余额与大小盘指数走势')}</div>
</div>
${panel('📊 融资余额均线', imgTag('output/rongziyue_ma.svg', '融资余额均线'))}
${panel('📋 指标明细（detailed_output.liquidity_conditions）', preBlock(D.liquidity_conditions))}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function chinaUsLinkageContent() {
  return `
<h2 class="section-title">🌍 中美联动</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('中美联动状态', cuStatus, cuCorr ? `HSI-RS2000 相关性：${cuCorr}` : '')}
  ${statCard('恒生指数', cuHsi || '—', '近期涨跌幅')}
  ${statCard('美元/人民币', cuFx || '—', '汇率变动')}
  ${statCard('AI 综合评分', String(compScore), `市场状态：${marketState}`)}
</div>
<div class="panel"><h4>📈 恒指与罗素 2000 走势对比</h4>${imgTag('output/hsi_rut_comparison.svg', '恒指与罗素2000对比')}</div>
${panel('📋 中美联动解读（detailed_output.china_us_linkage）', preBlock(D.china_us_linkage))}
${panel('🔍 洞察原文（insights → 中美联动）', `<p>${esc(cuText || '暂无数据')}</p>`)}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function stockBondSpreadContent() {
  return `
<h2 class="section-title">📉 股债利差</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('股债利差', spVal, spPct ? `${spPct}分位` : '')}
  ${statCard('历史分位', spPct ? `${spPct}%` : '—', spQuality)}
  ${statCard('AI 估值评分', String(scores.valuation ?? '—'), '0-100，越高越便宜')}
</div>
<div class="panel"><h4>📈 股债利差走势</h4>${imgTag('output/guzhaixicha.svg', '股债利差走势')}</div>
${panel('📋 股债利差解读（detailed_output.pe_bond_spread）', preBlock(D.pe_bond_spread))}
${panel('🔍 洞察原文（insights → 股债利差）', `<p>${esc(spText || '暂无数据')}</p>`)}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function liquidityContent() {
  return `
<h2 class="section-title">💧 流动性</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('流动性状态', `${liqStateEmoji} ${liqState}`, '来自 insights')}
  ${statCard('融资余额', liqFin, '杠杆资金')}
  ${statCard('Shibor 1M', liqShibor, '银行间利率')}
  ${statCard('AI 流动性评分', String(scores.liquidity ?? '—'), '0-100，越高越宽松')}
</div>
<div class="panel"><h4>📈 流动性走势</h4>${imgTag('output/liudongxing.svg', '流动性走势')}</div>
${panel('📋 流动性指标明细（detailed_output.liquidity_conditions）', preBlock(D.liquidity_conditions))}
${panel('🔍 洞察原文（insights → 流动性）', `<p>${esc(liqText || '暂无数据')}</p>`)}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function oilGoldRatioContent() {
  return `
<h2 class="section-title">🛢️💱 油金比与国债</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('油金比', oilVal, oilPct ? `${oilPct}分位` : '')}
  ${statCard('当日变动', oilDay || '—', '')}
  ${statCard('偏离度', oilDev || '—', '偏离历史中枢程度')}
  ${statCard('美国10Y国债', `${bondVal}%`, bondPct ? `${bondPct}分位` : '')}
</div>
<div class="panel"><h4>📈 油金比与国债走势</h4>${imgTag('output/jyb_gz.svg', '油金比与国债走势')}</div>
${panel('📋 油金比解读（detailed_output.oil_gold_ratio）', preBlock(D.oil_gold_ratio))}
${panel('🔍 洞察原文（insights → 油金比）', `<p>${esc(oilText || '暂无数据')}</p>`)}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function riskEnvironmentContent() {
  return `
<h2 class="section-title">⚠️ 风险环境</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('VIX 波动率', vixVal, vixPct ? `${vixPct}分位` : '')}
  ${statCard('美国10Y国债', bondVal !== '—' ? `${bondVal}%` : '—', bondPct ? `${bondPct}分位` : '')}
  ${statCard('AI 风险环境评分', String(scores.risk ?? '—'), '0-100，越高越安全')}
  ${statCard('风险等级', riskLevel, riskScoreRaw ? `综合风险评分：${riskScoreRaw}` : '')}
</div>
<div class="grid-2">
  <div class="panel"><h4>📈 VIX 波动率走势</h4>${imgTag('output/vix.svg', 'VIX 波动率走势')}</div>
  <div class="panel"><h4>📈 美国10年期国债收益率</h4>${imgTag('output/tenbond.svg', '十年期美债收益率走势')}</div>
</div>
${panel('📋 风险环境解读（detailed_output.risk_regime）', preBlock(D.risk_regime))}
${panel('🔍 洞察原文（insights → 风险环境）', `<p>${esc(riskText || '暂无数据')}</p>`)}
${dataLinksHtml('output/市场分析结果.json')}`;
}

function marketAnalysisContent() {
  const sorted = signals.slice().sort((a, b) => Number(b.severity ?? 0) - Number(a.severity ?? 0));
  const cards = sorted.slice(0, 10).map((s) => {
    const icon = String(s.direction || '').toLowerCase() === 'negative' ? '📉' : '📈';
    const values = (s.current_value !== undefined && s.current_value !== null)
      ? `（当前值 ${s.current_value}，基准值 ${s.expected_value ?? ''}）` : '';
    return `<div class="signal-item"><div class="sig-title">${icon} ${esc(s.indicator)} ↔ ${esc(s.benchmark)} · ${esc(s.method || '')} · 严重度 ${esc(String(s.severity ?? ''))}</div>`
      + `<div class="sig-detail">${esc(s.description || '')}${esc(values)}</div></div>`;
  }).join('');
  const rows = sorted.map((s) => `<tr><td>${esc(s.group || '')}</td><td>${esc(s.indicator || '')}</td><td>${esc(s.benchmark || '')}</td>`
    + `<td>${esc(s.method || '')}</td><td>${esc(String(s.severity ?? ''))}</td><td>${esc(s.direction || '')}</td>`
    + `<td>${esc(String(s.current_value ?? ''))}</td><td>${esc(String(s.expected_value ?? ''))}</td>`
    + `<td>${esc(s.description || '')}</td><td>${esc(s.detail || '')}</td></tr>`).join('');
  const detailTitles = {
    sector_rotation: '行业轮动', index_divergence: '指数差异', risk_regime: '风险环境',
    china_us_linkage: '中美联动', liquidity_conditions: '流动性', pe_bond_spread: '股债利差', oil_gold_ratio: '油金比',
  };
  const detailBlocks = Object.entries(D).map(([k, v]) =>
    `<details class="panel"><summary style="cursor:pointer;color:var(--primary-color);font-weight:600;">📋 ${esc(detailTitles[k] || k)}（detailed_output.${esc(k)}）</summary>${preBlock(v)}</details>`).join('');
  return `
<h2 class="section-title">📈 市场分析</h2>
${pageMeta('output/市场分析结果.json')}
<div class="cards-grid">
  ${statCard('行业轮动', `强度 ${rotStrength}`, rotLeaders)}
  ${statCard('指数差异', idxMain, idxSub)}
  ${statCard('风险环境', riskLabelIns || riskLevel, `VIX ${riskVixIns} · 美国债 ${riskBondIns}%`)}
  ${statCard('中美联动', cuStatus, `恒指 ${cuHsi} · 汇率 ${cuFx}${cuCorr ? ` · 相关性 ${cuCorr}` : ''}`)}
  ${statCard('流动性', `${liqStateEmoji} ${liqState}`, `融资 ${liqFin} · Shibor ${liqShibor}`)}
  ${statCard('股债利差', spVal, `${spPct}分位 · ${spQuality}`)}
  ${statCard('油金比', oilVal, `${oilPct}分位 · 当日 ${oilDay} · 偏离度 ${oilDev}`)}
  ${statCard('偏离信号', `${totalSignals} 个`, `高严重性 ${highSeverity} 个`)}
</div>

<section class="panel">
  <h4>🤖 AI 综合评分（ai_insights.comprehensive_score，时间戳 ${esc(ai.timestamp || '—')}）</h4>
  <div class="cards-grid" style="margin-bottom:0">
    ${statCard('综合评分', String(compScore), `市场状态：${marketState}`)}
    ${statCard('风险环境分', String(scores.risk ?? '—'), '越高越安全')}
    ${statCard('流动性分', String(scores.liquidity ?? '—'), '越高越宽松')}
    ${statCard('估值分', String(scores.valuation ?? '—'), '越高越便宜')}
    ${statCard('趋势分', String(scores.trend ?? '—'), '越高越强')}
    ${statCard('资产配置建议', allocText(), comp.confidence ? `置信度：${comp.confidence}` : '')}
  </div>
  <p style="margin-top:14px">${esc(comp.summary || '')}</p>
  ${comp.score_semantics ? `<p class="page-meta">口径：${esc(comp.score_semantics)}${comp.data_coverage != null ? ` · 子指标覆盖率 ${Math.round(Number(comp.data_coverage) * 100)}%` : ''}${comp.confidence ? ` · 置信度 ${esc(String(comp.confidence))}` : ''}</p>` : ''}
</section>

<section class="panel">
  <h4>🚨 偏离预警信号（divergence_analysis，共 ${esc(String(totalSignals))} 条，高严重性 ${esc(String(highSeverity))} 条）</h4>
  <div class="signal-list">${cards || '<p>暂无信号</p>'}</div>
  <details style="margin-top:16px"><summary style="cursor:pointer;color:var(--primary-color);font-weight:600;">查看全部 ${sorted.length} 条信号明细表</summary>
    <table class="signals-table"><thead><tr><th>分组</th><th>指标</th><th>基准</th><th>方法</th><th>严重度</th><th>方向</th><th>当前值</th><th>基准值</th><th>描述</th><th>明细</th></tr></thead>
    <tbody>${rows}</tbody></table>
  </details>
</section>

<div class="panel"><h4>🌐 全球板块与热点行业</h4>${imgTag('output/global_sectors.svg', '全球板块')}</div>
<section style="margin-top:25px">
  <h2 class="section-title">📚 详细指标解读（detailed_output）</h2>
  ${detailBlocks}
</section>
${dataLinksHtml('output/市场分析结果.json')}`;
}

/* ---------------- 路由表（与 index.html 原 PAGE_META/导航一致） ---------------- */
const depthRouteMeta = {
  'depth-zf': { title: '涨幅分布 | 风向日报', desc: 'A股个股涨幅分布：60日涨幅区间分布、价格分位数、成交额集中度与数量分布矩阵。', keywords: '涨幅分布,A股,60日涨幅,价格分位' },
  'depth-zs': { title: '主升概念 | 风向日报', desc: 'A股主升概念与热门行业分析：概念热度、市场情绪、轮动甘特图。', keywords: '主升概念,热门行业,概念轮动,A股' },
  'depth-tdx': { title: 'TDX综合分析 | 风向日报', desc: 'TDX 通达信板块与个股聚类综合分析。', keywords: 'TDX,通达信,A股,行业聚类' },
  'depth-ai': { title: 'AI分析摘要 | 风向日报', desc: 'AI 对全市场指标与板块数据的综合分析摘要。', keywords: 'AI分析,A股,市场摘要' },
  'depth-zsai': { title: '指标AI分析 | 风向日报', desc: '带市场指标图表的 AI 走势分析报告。', keywords: '走势AI分析,市场指标,A股' },
  'depth-hb': { title: '合并解读 | 风向日报', desc: '多源趋势与指标的合并解读报告。', keywords: '合并解读,趋势分析,A股' },
  'depth-etf': { title: 'ETF申赎分析 | 风向日报', desc: 'ETF 申赎分析：份额变化、规模结构、净申购率与份额-指数对照。', keywords: 'ETF,申赎,份额,净申购' },
};
const depthNav = {
  'depth-zf': '📊 涨幅分布', 'depth-zs': '🚀 主升概念', 'depth-tdx': '📋 TDX综合分析',
  'depth-ai': '🤖 AI分析摘要', 'depth-zsai': '📈 指标AI分析', 'depth-hb': '🔗 合并解读', 'depth-etf': '💹 ETF申赎分析',
};
const ROUTES = [
  { path: '', key: 'home', nav: '🏠 资讯热点', title: '风向日报 - A股市场情绪分析 | 融资余额、两融轮动与宏观风向标',
    desc: '风向日报为国内A股投资者提供每日动态市场分析。聚合融资余额走势、两融轮动、中美市场联动、股债利差及风险环境解读，助您精准捕捉A股行业轮动与宏观趋势。',
    keywords: '风向日报, A股看板, 融资余额查询, 两融轮动, 股债利差, 市场风险环境, 中美股市联动', content: homeContent, raw: 'output/市场分析结果.json' },
  { path: 'financing-balance/', key: 'financing-balance', nav: '💰 融资余额', title: '融资余额 | 风向日报',
    desc: 'A股融资余额走势分析：融资余额变化与股汇变化、大盘/小盘指数同步趋势，两融杠杆资金与流动性状态。', keywords: '融资余额, 两融, 杠杆资金, A股',
    content: financingBalanceContent, raw: 'output/市场分析结果.json' },
  { path: 'china-us-linkage/', key: 'china-us-linkage', nav: '🌍 中美联动', title: '中美联动 | 风向日报',
    desc: '中美股市联动分析：恒生指数、罗素2000、美元兑人民币汇率、HSI-RS2000 相关性及中美联动状态。', keywords: '中美联动, 恒生指数, 罗素2000, 汇率, 美股',
    content: chinaUsLinkageContent, raw: 'output/市场分析结果.json' },
  { path: 'stock-bond-spread/', key: 'stock-bond-spread', nav: '📉 股债利差', title: '股债利差 | 风向日报',
    desc: '股债利差与估值分位分析：股债利差走势、历史分位与股票性价比。', keywords: '股债利差, 股权风险溢价, 估值, A股',
    content: stockBondSpreadContent, raw: 'output/市场分析结果.json' },
  { path: 'liquidity/', key: 'liquidity', nav: '💧 流动性', title: '流动性 | 风向日报',
    desc: '市场流动性分析：融资余额、Shibor 1M 利率、流动性状态与 AI 流动性评分。', keywords: '流动性, 融资余额, Shibor, 资金面',
    content: liquidityContent, raw: 'output/市场分析结果.json' },
  { path: 'oil-gold-ratio/', key: 'oil-gold-ratio', nav: '🛢️💱 油金比与国债', title: '油金比与国债 | 风向日报',
    desc: '油金比（原油/黄金）历史分位与偏离度，以及美国10年期国债收益率走势。', keywords: '油金比, 原油, 黄金, 美债收益率',
    content: oilGoldRatioContent, raw: 'output/市场分析结果.json' },
  { path: 'market-analysis/', key: 'market-analysis', nav: '📈 市场分析', title: '市场分析 | 风向日报',
    desc: '每日市场分析：行业轮动、指数差异、风险环境、中美联动、流动性、股债利差、油金比、偏离信号与 AI 综合评分。', keywords: '市场分析, A股, 行业轮动, AI评分, 偏离信号',
    content: marketAnalysisContent, raw: 'output/市场分析结果.json' },
  ...depthDefs.map((d) => ({
    path: d.route + '/', key: d.route, nav: depthNav[d.route] || d.heading,
    title: (depthRouteMeta[d.route] || {}).title || `${d.title} | 风向日报`,
    desc: (depthRouteMeta[d.route] || {}).desc || d.desc,
    keywords: (depthRouteMeta[d.route] || {}).keywords || d.title,
    content: () => depthContent(d), raw: d.file,
  })),
  { path: 'risk-environment/', key: 'risk-environment', nav: '⚠️ 风险环境', title: '风险环境 | 风向日报',
    desc: '市场风险环境分析：VIX 波动率、美国10年期国债收益率、风险评分与风险等级。', keywords: '风险环境, VIX, 美债收益率, 风险等级',
    content: riskEnvironmentContent, raw: 'output/市场分析结果.json' },
];

/* ---------------- 侧边栏与页面外壳 ---------------- */
const SIDEBAR_ITEMS = [
  ['十年期债券', 'output/tenbond.svg', '十年期债券走势'],
  ['波动率指数', 'output/vix.svg', '波动率指数走势'],
  ['标普500指数', 'output/sp500.svg', '标普500指数走势'],
  ['纳斯达克指数', 'output/nasdaq.svg', '纳斯达克指数走势'],
  ['恒生指数', 'output/hsi.svg', '恒生指数走势'],
  ['罗素2000指数', 'output/rs2000.svg', '罗素2000指数走势'],
  ['房地产信托', 'output/vnq.svg', '房地产信托走势'],
  ['日经225指数', 'output/nikkei225.svg', '日经225指数走势'],
  ['人民币', 'output/rmb.svg', '人民币走势'],
];
function sidebarHtml() {
  const items = SIDEBAR_ITEMS.filter(([, rel]) => exists(rel)).map(([title, rel, alt]) =>
    `<div class="sidebar-item"><h3>${esc(title)}</h3><img src="${esc(urlPath(rel))}" loading="lazy" alt="${esc(alt)}"></div>`).join('');
  return `<aside class="sidebar"><h2>📈 市场数据</h2>${items}
<div class="data-links" style="margin-top:8px"><h4>🤖 数据接口</h4><ul>
<li><a href="/llms.txt">/llms.txt</a></li><li><a href="/llms-full.txt">/llms-full.txt</a></li><li><a href="/data/manifest.json">/data/manifest.json</a></li>
</ul></div></aside>`;
}

function renderShell(route) {
  const canonical = SITE + '/' + route.path;
  const pageType = route.path ? 'WebPage' : 'WebSite';
  const graph = [{
    '@type': pageType, '@id': canonical + '#page', url: canonical, name: route.title, description: route.desc,
    inLanguage: 'zh-CN', dateModified: latestDataDate, isPartOf: { '@type': 'WebSite', name: '风向日报', url: SITE + '/' },
  }];
  if (route.path) {
    graph.push({
      '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: SITE + '/' },
        { '@type': 'ListItem', position: 2, name: route.title.split('|')[0].trim(), item: canonical },
      ],
    });
  } else {
    graph.push({
      '@type': 'Dataset', name: '风向日报市场分析数据', description: 'A股市场分析文本与 JSON 数据集（Markdown/JSON），每日更新。',
      url: SITE + '/', keywords: ['A股', '市场分析', '融资余额', '股债利差', '市场情绪'],
      distribution: [
        { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: siteUrl('output/市场分析结果.json') },
        { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: SITE + '/data/manifest.json' },
        { '@type': 'DataDownload', encodingFormat: 'text/markdown', contentUrl: siteUrl('today_report.md') },
        { '@type': 'DataDownload', encodingFormat: 'text/markdown', contentUrl: siteUrl('5day_report.md') },
      ],
    });
  }
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
  const navLinks = ROUTES.map((r) => `<a href="/${r.path}" class="nav-item${r.key === route.key ? ' active' : ''}" data-route="${esc(r.key)}">${r.nav}</a>`).join('\n                        ');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(route.title)}</title>
    <meta name="description" content="${esc(route.desc)}">
    <meta name="keywords" content="${esc(route.keywords)}">
    <link rel="canonical" href="${esc(canonical)}">
    <meta name="data-manifest" content="/data/manifest.json">
    <meta name="theme-color" content="#3498db">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="风向日报">
    <meta property="og:locale" content="zh_CN">
    <meta property="og:title" content="${esc(route.title)}">
    <meta property="og:description" content="${esc(route.desc)}">
    <meta property="og:url" content="${esc(canonical)}">
    <meta name="twitter:card" content="summary">
    <meta name="twitter:title" content="${esc(route.title)}">
    <meta name="twitter:description" content="${esc(route.desc)}">
    <link rel="icon" href="/logo/s-192.jpg">
    <link rel="manifest" href="/manifest.json">
    <link rel="stylesheet" href="/assets/site.css">
    <script type="application/ld+json">${ld}</script>
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-3FY82H0FVC"></script>
    <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-3FY82H0FVC');</script>
    <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7522766513341235" crossorigin="anonymous"></script>
</head>
<body>
    <header class="header">
        <div class="header-content">
            <div class="header-left">
                <h1>风向日报 - 动态市场分析</h1>
                <span class="refresh-info"><span>数据日期：${esc(latestDataDate)}</span></span>
            </div>
            <div class="header-right">
                <div class="nav-container" id="nav-container">
                    <div class="nav-items">
                        ${navLinks}
                    </div>
                </div>
                <button class="menu-toggle" id="menu-toggle" onclick="toggleMobileMenu()" aria-label="菜单">☰</button>
            </div>
        </div>
    </header>
    <div class="main-content">
        ${sidebarHtml()}
        <main class="content">
${route.content()}
        </main>
    </div>
    <footer style="background-color: var(--dark-sidebar); color: var(--text-secondary); text-align: center; padding: 20px; margin-top: auto;">
        <a href="/about/" style="color: var(--primary-color); text-decoration: none; margin: 0 15px;">关于我们</a>
        <a href="/privacy/" style="color: var(--primary-color); text-decoration: none; margin: 0 15px;">隐私政策</a>
        <a href="/contact/" style="color: var(--primary-color); text-decoration: none; margin: 0 15px;">联系我们</a>
        <a href="/llms.txt" style="color: var(--primary-color); text-decoration: none; margin: 0 15px;">llms.txt</a>
        <a href="/data/manifest.json" style="color: var(--primary-color); text-decoration: none; margin: 0 15px;">数据清单</a>
        <p style="margin-top: 15px;">© 2024 风向日报 · 最近数据日期：${esc(latestDataDate)}</p>
    </footer>
    <script>
        function toggleMobileMenu() {
            var nav = document.getElementById('nav-container');
            if (nav) nav.classList.toggle('mobile-open');
        }
    </script>
    <script type="module">
        import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.esm.min.mjs';
        mermaid.initialize({ startOnLoad: false, theme: 'dark' });
        if (document.querySelector('.mermaid')) {
            mermaid.run({ querySelector: '.mermaid' }).catch(function (e) { console.warn('mermaid render failed', e); });
        }
    </script>
</body>
</html>
`;
}

// 写入 HTML 页面
for (const route of ROUTES) {
  const file = route.path ? `${route.path}index.html` : 'index.html';
  write(file, renderShell(route));
  console.log('[build] wrote', file);
}

/* ---------------- stdout 摘要 ---------------- */
const pages = ROUTES.map((r) => {
  const ds = r.raw ? datasetByFile[r.raw] : null;
  return {
    route: '/' + r.path, url: SITE + '/' + r.path,
    source_file: r.path ? `${r.path}index.html` : 'index.html',
    title: r.title, description: r.desc,
    data_date: (ds && ds.data_date) || null,
    is_stale: !!(ds && ds.is_stale),
    source_datasets: r.raw ? [siteUrl(r.raw)] : [],
  };
});

/* ---------------- data/manifest.json ---------------- */
const manifest = {
  schema_version: '1.0',
  generated_at: DATA_ISO,
  site: {
    name: '风向日报',
    url: SITE + '/',
    language: 'zh-CN',
    description: '国际市场视角下的 A 股市场全景看板：每日 A 股新闻摘要、5 日宏观叙事、融资余额、中美联动、股债利差、流动性、油金比、风险环境、深度报告与 ETF 申赎分析。',
    llms_txt: SITE + '/llms.txt',
    llms_full_txt: SITE + '/llms-full.txt',
    manifest: SITE + '/data/manifest.json',
    sitemap: SITE + '/sitemap.xml',
  },
  latest_data_date: latestDataDate,
  stale_policy: '数据集自身日期（data_date）早于 latest_data_date 时 is_stale=true；age_days 为落后天数。深度报告与部分图表目前由独立流程生成，可能落后于日报。',
  usage: {
    no_js_required: '所有 URL 均为静态文件，直接 HTTP GET 即可；中文路径需按 URL 百分号编码（本清单中的 URL 已编码）。',
    recommended_order: [
      'GET /data/manifest.json 或 /llms.txt 了解全部数据与新鲜度',
      'GET /output/市场分析结果.json 获取当日结构化数值与 AI 评分',
      'GET today_report.md / 5day_report.md / output/市场分析报告.md 获取文字报告',
      '图表 SVG 中文字为路径轮廓、数值不可机读，请用 JSON/Markdown 中的数值；不要从 SVG 解析数据',
    ],
    stale_warning: 'is_stale=true 的数据日期早于 latest_data_date，不应表述为“最新/当日”数据。',
  },
  json_field_notes: {
    'output/市场分析结果.json': {
      insights: '数组，元素为 [分类, 文本]；分类含 行业轮动/指数差异/风险环境/中美联动/流动性/股债利差/油金比 及偏离预警条目。',
      detailed_output: '对象，键为 sector_rotation / index_divergence / risk_regime / china_us_linkage / liquidity_conditions / pe_bond_spread / oil_gold_ratio，值为该指标的文字解读。',
      ai_insights: '含 timestamp、cross_indicator_analysis、historical_patterns 与 comprehensive_score（scores: {risk, liquidity, valuation, trend}、comprehensive_score、market_state、recommended_allocation、summary，以及 score_semantics/effective_weights/data_coverage/confidence/dimension_details/methodology）。评分口径：四个维度均为 0-100 且越高越利好风险资产（risk 为风险环境可控度，越高越安全）；缺失指标时权重按可用维度重新归一化。',
      divergence_analysis: '含 total_signals、high_severity、medium_severity、low_severity、by_group、top_divergences、signals（元素字段：indicator、benchmark、method、severity、direction、description、group、current_value、expected_value、detail）。',
    },
    'output/执行报告.json': '管线执行日志：start_time、end_time、tasks[]、errors、warnings、charts、market_signals（洞察字段与 市场分析结果.json 部分重复）。',
  },
  chart_readability_note: 'output/*.svg 为 matplotlib 渲染图：新版图表已注入 <title>/<desc>（图名与说明），但坐标轴标签仍被转成 <path>，数值系列不可从 SVG 机读；旧图可能无 <title>/<desc>。数值请以 JSON/Markdown 报告为准。',
  datasets,
  pages,
};

/* ---------------- llms.txt ---------------- */
function staleSuffix(d) {
  return d && d.is_stale ? `（数据日期 ${d.data_date}，早于最新数据日期 ${latestDataDate}，落后 ${d.age_days} 天）` : (d && d.data_date ? `（数据日期 ${d.data_date}）` : '');
}
function buildLlmsTxt() {
  const lines = [];
  lines.push('# 风向日报');
  lines.push('');
  lines.push('> 国际市场视角下的 A 股市场全景看板：每日 A 股新闻分类摘要、5 日宏观叙事、融资余额与两融、中美联动、股债利差、流动性、油金比、风险环境、涨幅分布、主升概念、TDX 综合分析、AI 分析与 ETF 申赎分析。全站为静态文件，所有内容可直接 HTTP GET，无需 JavaScript。');
  lines.push('');
  lines.push(`- 站点根地址: ${SITE}/`);
  lines.push(`- 最新数据日期: ${latestDataDate}`);
  lines.push(`- 数据清单（JSON）: ${SITE}/data/manifest.json`);
  lines.push(`- 全文合并（所有文本报告 + JSON）: ${SITE}/llms-full.txt`);
  lines.push(`- 数据生成时间: ${DATA_ISO}`);
  lines.push('');
  lines.push('## 结构化数据（优先读取）');
  lines.push('');
  for (const d of datasets.filter((x) => x.kind === 'json')) {
    lines.push(`- [${d.title}](${d.url}): ${d.description}${staleSuffix(d)}。字段: ${d.json_outline ? Object.keys(d.json_outline).join(', ') : ''}`);
  }
  lines.push('');
  const groups = ['日报', '市场分析', '深度报告', '说明文档'];
  for (const g of groups) {
    const items = datasets.filter((x) => x.kind === 'markdown' && x.group === g);
    if (!items.length) continue;
    lines.push(`## ${g}`);
    lines.push('');
    for (const d of items) lines.push(`- [${d.title}](${d.url}): ${d.description}${staleSuffix(d)}`);
    lines.push('');
  }
  lines.push('## HTML 页面（静态渲染）');
  lines.push('');
  for (const p of pages) {
    lines.push(`- [${p.title}](${p.url})${p.is_stale ? ` ⚠️ 数据日期 ${p.data_date}，非最新` : (p.data_date ? `（数据日期 ${p.data_date}）` : '')}`);
  }
  lines.push('');
  lines.push('## 图表文件（仅供人眼查看）');
  lines.push('');
  const charts = datasets.filter((x) => x.kind === 'chart-svg' || x.kind === 'chart-png');
  lines.push(`- 共 ${charts.length} 个图表，位于 ${SITE}/output/ 。SVG 内文字已被转为路径轮廓（无 <text>/<title>/<desc>），数值不可从图表机读；请以 JSON/Markdown 报告为准。`);
  lines.push('');
  lines.push('## 使用提示');
  lines.push('');
  lines.push('- 直接 GET 上述 URL 即可；中文路径需百分号编码，本文件与 manifest 中的 URL 已编码。');
  lines.push('- 先读 /output/市场分析结果.json 取得数值与 AI 评分，再按需读 Markdown 报告补充上下文。');
  lines.push('- 标注“落后 N 天/非最新”的报告（深度报告、ETF 报告、部分图表）数据日期为旧日期，不要当作当日数据引用。');
  lines.push('- 具体日期、大小、sha256、字段概要与每页源文件映射见 /data/manifest.json。');
  lines.push('');
  return lines.join('\n');
}

/* ---------------- llms-full.txt ---------------- */
function buildLlmsFullTxt() {
  const out = [];
  out.push('# 风向日报 - 全量文本数据');
  out.push('');
  out.push(`> 数据生成时间: ${DATA_ISO}；最新数据日期: ${latestDataDate}；索引: ${SITE}/llms.txt；清单: ${SITE}/data/manifest.json`);
  out.push('> 本文件合并了站点全部可机读的 Markdown / JSON 文本。图表 SVG/PNG 未包含（数值不可机读）。');
  out.push('');
  const textFiles = [
    'today_report.md', '5day_report.md',
    'output/1-涨幅分布报.md', 'output/2-主升概念报.md', 'output/3-ai_analysis_summary.md',
    'output/3-走势AI分析报.md', 'output/4-合并解读.md', 'output/5-TDX综合分析报.md',
    'output/etf_report.md', 'output/市场分析报告.md', 'README.md', 'index.md',
  ];
  for (const rel of textFiles) {
    if (!exists(rel)) continue;
    const ds = datasetByFile[rel];
    out.push('\n' + '='.repeat(78));
    out.push(`文件: ${rel}`);
    out.push(`原始 URL: ${siteUrl(rel)}`);
    if (ds && ds.data_date) out.push(`数据日期: ${ds.data_date}${ds.is_stale ? `（落后 ${ds.age_days} 天，非最新）` : ''}`);
    out.push('='.repeat(78) + '\n');
    out.push((read(rel) || '').trimEnd());
  }
  for (const rel of ['output/市场分析结果.json', 'output/执行报告.json']) {
    if (!exists(rel)) continue;
    const ds = datasetByFile[rel];
    let content = read(rel) || '';
    try { content = JSON.stringify(JSON.parse(content), null, 2); } catch (e) { /* keep raw */ }
    out.push('\n' + '='.repeat(78));
    out.push(`文件: ${rel} (JSON pretty-printed)`);
    out.push(`原始 URL: ${siteUrl(rel)}`);
    if (ds && ds.data_date) out.push(`数据日期: ${ds.data_date}${ds.is_stale ? '（非最新）' : ''}`);
    out.push('='.repeat(78) + '\n');
    out.push(content.trimEnd());
  }
  out.push('');
  return out.join('\n');
}

/* ---------------- sitemap.xml ---------------- */
function buildSitemap() {
  const urls = [];
  for (const r of ROUTES) {
    urls.push({ loc: SITE + '/' + r.path, lastmod: latestDataDate, changefreq: r.key === 'home' ? 'daily' : 'daily', priority: r.key === 'home' ? '1.0' : (r.key === 'market-analysis' ? '0.8' : '0.7') });
  }
  for (const p of ['about/', 'privacy/', 'contact/']) {
    urls.push({ loc: SITE + '/' + p, lastmod: '2026-07-02', changefreq: 'monthly', priority: '0.3' });
  }
  const body = urls.map((u) => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

/* ---------------- 404.html ---------------- */
function build404() {
  const links = ROUTES.map((r) => `<li><a href="/${r.path}">${esc(r.nav)}</a> — ${esc(r.title.split('|')[0].trim())}</li>`).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>页面不存在 (404) | 风向日报</title>
<meta name="robots" content="noindex">
<link rel="stylesheet" href="/assets/site.css">
</head>
<body>
<main class="content" style="max-width:900px;margin:40px auto;">
<h1>404 - 页面不存在</h1>
<p>你访问的页面不存在。本站已改为纯静态页面，可从以下入口访问：</p>
<ul>
<li><a href="/">🏠 首页（资讯热点）</a></li>
${links}
<li><a href="/llms.txt">/llms.txt</a> — 数据索引（给 AI agent）</li>
<li><a href="/llms-full.txt">/llms-full.txt</a> — 全部文本报告合并版</li>
<li><a href="/data/manifest.json">/data/manifest.json</a> — 数据清单</li>
<li><a href="/sitemap.xml">/sitemap.xml</a> — 站点地图</li>
</ul>
<p><a href="/">返回首页</a></p>
</main>
</body>
</html>
`;
}

/* ---------------- 写文件 ---------------- */
write('data/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
write('llms.txt', buildLlmsTxt());
write('llms-full.txt', buildLlmsFullTxt());
write('sitemap.xml', buildSitemap());
write('404.html', build404());

console.log(`[build] latest_data_date=${latestDataDate} datasets=${datasets.length} pages=${pages.length}`);
console.log('[build] stale datasets:', datasets.filter((d) => d.is_stale).map((d) => `${d.path}(${d.data_date})`).join(', ') || 'none');
console.log(`[build] bytes: manifest=${Buffer.byteLength(JSON.stringify(manifest))} llms=${Buffer.byteLength(buildLlmsTxt())} llms-full=${Buffer.byteLength(buildLlmsFullTxt())}`);

// 源数据质量告警：U+FFFD（替换字符）说明上游文本存在编码损坏，需在生成端修复。
const corrupt = datasets.filter((d) => (d.kind === 'markdown' || d.kind === 'json') && /\uFFFD/.test(read(d.path.replace(/^\//, '')) || ''));
if (corrupt.length) console.warn('[build] WARN 源数据含 U+FFFD 替换字符（请在上游修复）:', corrupt.map((d) => d.path).join(', '));
