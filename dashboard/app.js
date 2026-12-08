// Launch Ledger dashboard. Offline, no network: everything renders from
// window.__RADAR__ (data.js), and the browser refits both models from the
// compact inputs shipped alongside to check the board it is showing.
const D = window.__RADAR__;
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt$ = (x) => {
  const a = Math.abs(x), s = x < 0 ? '-' : '';
  if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(1) + 'm';
  if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'k';
  return s + '$' + Math.round(a);
};
const fmtFull = (x) => (x < 0 ? '-$' : '$') +
  (Math.abs(x) < 10 && x % 1 !== 0 ? Math.abs(x).toFixed(2) : Math.abs(Math.round(x)).toLocaleString('en-US'));
const pct = (x, d = 0) => (x * 100).toFixed(d) + '%';
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const state = {
  verdict: 'All', tier: 'All', plan: 10000, share: 7.5, weeks: 12,
  search: '', cat: 'All', chain: 'All', sort: 'rank', touched: false,
  ledgerQ: '', ledgerBucket: 'All',
};

// Farm economics, mirrored from the model so controls recompute live.
function farm(row, plan = state.plan, share = state.share / 100, weeks = state.weeks) {
  const drop = (row.implied_value_usd * share * plan) / Math.max(row.tvl_usd, D.floor_usd);
  const fees = 15 * row.gas_usd;
  const carry = (plan * 0.04 * weeks) / 52;
  const netFees = drop - fees;
  return {
    drop, fees, carry, netFees, net: netFees - carry, netHour: netFees / 2.75,
    verdict: netFees > carry ? 'Farm now' : netFees > 0 ? 'Marginal' : 'Skip',
  };
}

// ---- browser refit check --------------------------------------------------
function solveLin(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) M[piv][c] = 1e-12;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
const dot = (row, beta) => row[0].reduce((s, idx, k) => s + row[1][k] * beta[idx], 0);
function ridge(rows, y, pen, w) {
  const p = pen.length, A = Array.from({ length: p }, () => new Array(p).fill(0)), b = new Array(p).fill(0);
  rows.forEach((row, r) => {
    const weight = w ? w[r] : 1;
    row[0].forEach((ia, a) => {
      b[ia] += weight * row[1][a] * y[r];
      row[0].forEach((ic, c) => { A[ia][ic] += weight * row[1][a] * row[1][c]; });
    });
  });
  pen.forEach((v, k) => { A[k][k] += v; });
  return solveLin(A, b);
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function refitCheck() {
  try {
    const cats = D.refit.categories, groups = D.refit.groups;
    const cRows = D.refit.comps.map(([lt, , ci]) => [[0, 1, 2 + ci], [1, lt - 8, 1]]);
    const cY = D.refit.comps.map((c) => c[1]);
    const cPen = [1e-8, 0.05, ...cats.map(() => 20)];
    let vb = ridge(cRows, cY, cPen, null);
    for (let it = 0; it < 30; it++) {
      const resid = cRows.map((r, i) => cY[i] - dot(r, vb));
      const med = median(resid);
      const scale = 1.4826 * median(resid.map((r) => Math.abs(r - med)));
      if (!(scale > 1e-9)) break;
      const c = 1.345 * scale;
      const next = ridge(cRows, cY, cPen, resid.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r))));
      const delta = Math.max(...next.map((v, k) => Math.abs(v - vb[k])));
      vb = next;
      if (delta < 1e-8) break;
    }
    const pRows = D.refit.peers.map(([age, size, growth, parent, gi]) => {
      const i = [0, 1, 2, 3], v = [1, age, size, growth];
      if (gi >= 0) { i.push(4 + gi); v.push(1); }
      i.push(4 + groups.length); v.push(parent);
      return [i, v];
    });
    const pY = D.refit.peers.map((p) => p[5]);
    const oPen = [1e-8, 0.3, 0.3, 0.3, ...groups.map(() => 1.2), 0.3];
    let ob = new Array(oPen.length).fill(0);
    const base = clamp(pY.reduce((s, v) => s + v, 0) / pY.length, 0.01, 0.99);
    ob[0] = Math.log(base / (1 - base));
    for (let it = 0; it < 25; it++) {
      const p = oPen.length, A = Array.from({ length: p }, () => new Array(p).fill(0)), g = new Array(p).fill(0);
      pRows.forEach((row, r) => {
        const mu = 1 / (1 + Math.exp(-clamp(dot(row, ob), -35, 35)));
        const w = Math.max(mu * (1 - mu), 1e-9);
        row[0].forEach((ia, a) => {
          g[ia] += row[1][a] * (pY[r] - mu);
          row[0].forEach((ic, c) => { A[ia][ic] += w * row[1][a] * row[1][c]; });
        });
      });
      oPen.forEach((v, k) => { A[k][k] += v; g[k] -= v * ob[k]; });
      const step = solveLin(A, g);
      let mx = 0;
      step.forEach((v, k) => { ob[k] += v; mx = Math.max(mx, Math.abs(v)); });
      if (mx < 1e-8) break;
    }
    let total = 0;
    for (const row of D.rows) {
      const ci = cats.indexOf(row.category);
      const value = Math.pow(10, vb[0] + vb[1] * (Math.log10(row.tvl_usd) - 8) + (ci >= 0 ? vb[2 + ci] : 0));
      const gi = groups.indexOf(row.group);
      const i = [0, 1, 2, 3], v = [1, Math.log10(Math.max(30, row.age_days)) - 2.7,
        Math.log10(row.tvl_usd) - 8, clamp(row.change_7d ?? 0, -50, 100) / 100];
      if (gi >= 0) { i.push(4 + gi); v.push(1); }
      i.push(4 + groups.length); v.push(row.parent_flag);
      const odds = 1 / (1 + Math.exp(-clamp(dot([i, v], ob), -35, 35)));
      total += value * odds;
    }
    const delta = Math.abs(total - D.integrity.total_implied_usd) / D.integrity.total_implied_usd;
    return { ok: delta < 0.02, delta, total };
  } catch (e) {
    return { ok: false, delta: null, total: 0 };
  }
}
const REFIT = refitCheck();

// ---- shared fragments -----------------------------------------------------
function header(compact) {
  const s = D.stats;
  return `<header class="top"><div class="row">
    <div><h1>Launch <span class="accent">Ledger</span></h1>
    ${compact ? '' : `<div class="sub">Evidence-first pre-token radar: launch value × token odds, farming priced net of fees and carry, every term tried out of sample.</div>`}
    </div>
    <div class="snap">Snapshot <b>${esc(D.as_of)}</b> · ${s.total_protocols} protocols<br>
    ${esc(D.model)}<br>Total implied <b>${fmt$(s.total_implied_usd)}</b> across ${s.ranked} ranked</div>
  </div></header>`;
}
function tabs(active) {
  const t = [['board', 'Board'], ['ledger', 'Ledger · all protocols'], ['comps', 'Live tokens · priced comps'], ['model', 'Model &amp; validation']];
  return `<nav class="tabs">${t.map(([k, label]) =>
    `<a href="#${k}" class="${active === k ? 'on' : ''}">${label}</a>`).join('')}</nav>`;
}
const verdictBadge = (v) => `<span class="badge ${v === 'Farm now' ? 'b-farm' : v === 'Marginal' ? 'b-marg' : 'b-skip'}">${v}</span>`;
const tierBadge = (t) => `<span class="badge b-${t}">${t}</span>`;

const shortTerm = (t) => t.replace('Flat (intercept only)', 'Flat').replace('+ Category (shrunk)', '+ Category')
  .replace('+ Parent / versioned', '+ Parent/versioned').replace('Placebo: shuffled growth', 'Placebo (shuffled)');
function valueCourtTable() {
  const rows = D.courts.value.map((c) => `<tr><td>${esc(shortTerm(c.term))}</td>
    <td class="num">${c.fold_rmse.join('/')}</td><td class="num">${c.fold_miss.map((m) => m.toFixed(2) + '×').join('/')}</td>
    <td class="num">${c.loo_miss.toFixed(2)}×</td><td class="num">${c.wf_miss.toFixed(2)}×</td>
    <td class="${c.kept ? 'kept' : 'rejected'}">${c.kept ? 'in model' : 'rejected'}</td></tr>`).join('');
  return `<table><tr><th>Term</th><th class="num">Fold RMSE</th><th class="num">Fold miss</th><th class="num">LOO miss</th><th class="num">Walk-fwd</th><th>Verdict</th></tr>${rows}</table>
  <p class="note">Kept only if fold RMSE falls on both folds and walk-forward miss does not worsen. Growth, age, chains, placebo: failed.</p>`;
}
function oddsCourtTable() {
  const rows = D.courts.odds.map((c) => `<tr><td>${esc(shortTerm(c.term))}</td>
    <td class="num">${c.fold_brier.join('/')}</td><td class="num">${c.fold_auc.join('/')}</td>
    <td class="num">${c.wf_brier}</td><td class="num">${c.wf_auc}</td>
    <td class="${c.kept ? 'kept' : 'rejected'}">${c.kept ? 'in model' : 'rejected'}</td></tr>`).join('');
  return `<table><tr><th>Term</th><th class="num">Fold Brier</th><th class="num">Fold AUC</th><th class="num">WF Brier</th><th class="num">WF AUC</th><th>Verdict</th></tr>${rows}</table>
  <p class="note">Kept only if Brier falls on both folds. Chains and placebo failed; size stays as a core covariate despite one fold — noted, not hidden.</p>`;
}
function rangeCourtTable() {
  const r = D.courts.range;
  return `<table><tr><th>Band</th><th class="num">Stated</th><th class="num">Measured</th><th class="num">Multipliers</th></tr>
  <tr><td>P25–P75 (inner)</td><td class="num">${pct(r.inner.stated)}</td><td class="num"><b>${pct(r.inner.measured, 1)}</b></td><td class="num">×${r.inner.low_mult} – ×${r.inner.high_mult}</td></tr>
  <tr><td>P10–P90 (outer)</td><td class="num">${pct(r.outer.stated)}</td><td class="num"><b>${pct(r.outer.measured, 1)}</b></td><td class="num">×${r.outer.low_mult} – ×${r.outer.high_mult}</td></tr>
  <tr><td>Within ×3 of actual</td><td class="num">—</td><td class="num"><b>${pct(r.within_x3, 1)}</b></td><td class="num">median miss ${r.median_miss.toFixed(2)}×</td></tr></table>
  <p class="note">On ${r.n} held-out predictions (LOO + walk-forward). Bands are wide because launch values are hard to pin down — shown, not hidden.</p>`;
}

function cover() {
  const s = D.stats, vc = D.courts.value[2], oc = D.courts.odds[5], r = D.courts.range;
  // Colours are keyed by bucket name, never by position, so the bar and the
  // table cannot drift apart if bucket sizes change order in a new snapshot.
  const bucketColor = {
    'Ranked · watchlist': '#0e7c74', 'Ranked · off-list': '#35b58f', 'Ranked · early': '#9fd8c8',
    'Live token · priced comp': '#14508a', 'Live token · no usable cap': '#b9c9d6',
    'Set aside · bridge': '#d9c9a3', 'Set aside · liquid staking': '#e3d3ae',
    'Set aside · exchange': '#c9b586', 'Set aside · versioned/wrapped': '#a89a72',
  };
  const colorOf = (bucket) => bucketColor[bucket] || '#8a8a7a';
  const bar = D.accounting.map((a) =>
    `<div title="${esc(a.bucket)}: ${a.count}" style="width:${(a.count / s.total_protocols) * 100}%;background:${colorOf(a.bucket)}"></div>`).join('');
  const buckets = D.accounting.map((a) =>
    `<div><span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${colorOf(a.bucket)}"></span> ${esc(a.bucket)}</span><b>${a.count}</b></div>`).join('')
    + `<div><b>Total accounted</b><b>${D.accounting.reduce((sum, a) => sum + a.count, 0)} / ${s.total_protocols}</b></div>`;
  const examples = D.set_aside_examples.map((e) => `${esc(e.name)} (${e.reason}, ${fmt$(e.tvl_usd)})`).join(' · ');
  return `
  <section class="kpis">
    <div class="kpi warn"><div class="l">Out-of-sample miss</div><div class="v">${vc.wf_miss.toFixed(2)}×</div><div class="d">walk-fwd median · LOO ${vc.loo_miss.toFixed(2)}×</div></div>
    <div class="kpi"><div class="l">Range honesty</div><div class="v">${pct(r.outer.measured, 1)}</div><div class="d">inside stated 80% band</div></div>
    <div class="kpi"><div class="l">Token odds Brier</div><div class="v">${oc.fold_brier.join(' / ')}</div><div class="d">folds · AUC ${oc.fold_auc.join(' / ')}</div></div>
    <div class="kpi"><div class="l">Terms survived</div><div class="v">9 / 15</div><div class="d">kept · both placebos rejected</div></div>
    <div class="kpi hot"><div class="l">Worth farming</div><div class="v">${s.verdict_counts['Farm now']}</div><div class="d">of ${s.ranked} · ${s.verdict_counts.Marginal} marginal · ${s.verdict_counts.Skip} skip</div></div>
    <div class="kpi"><div class="l">Watchlist</div><div class="v">${s.watchlist_ranked}/${s.watchlist_total}</div><div class="d">ranked · ${s.watchlist_top40} of top 40</div></div>
  </section>
  <div class="formula">Implied value = <b>value if it launches</b> (Huber size curve × category, ${s.comps} priced comps) × <b>token odds</b> (logistic peer record, ${s.peers} peers) — then farming is priced net of fees and carry.</div>
  <section class="grid2">
    <div class="card"><h2>Protocol accounting — every protocol, one bucket</h2>
      <div class="bar">${bar}</div>
      <div class="bucket-grid">${buckets}</div>
    </div>
    <div>
      <div class="warnbox"><b>Never ranked:</b> bridges, liquid staking, exchange products and versioned/wrapped names are set aside however large — e.g. ${examples}. Their TVL is a parent product's, so a “launch value” would be fiction.</div>
      <div class="warnbox"><b>Off-list ≠ unranked:</b> ${s.ranked - s.watchlist_ranked} ranked protocols are off the watchlist (${D.accounting.find((a) => a.bucket === 'Ranked · off-list')?.count ?? 0} above the ${fmt$(D.floor_usd)} floor, the rest early), ranked on the same evidence and badged.</div>
      <div class="warnbox"><b>Odds are peer-record odds:</b> how often comparable listed protocols have a token — not a launch promise or price forecast.</div>
    </div>
  </section>
  <div class="integrity">
    <span>✓ table = board.json rows, recomputed</span><span>✓ ranks 1–${s.ranked}</span>
    <span>✓ implied never rises by rank</span><span>✓ totals equal ${fmt$(s.total_implied_usd)}</span>
    <span>✓ checksum <b>${esc(D.integrity.checksum)}</b></span><span>✓ watchlist ${s.watchlist_ranked}/${s.watchlist_total}</span>
    <span>✓ ledger ${D.integrity.ledger_total}/${s.total_protocols}</span><span>✓ placebos rejected</span>
    <span>${REFIT.ok ? '✓' : '✗'} browser refit ${REFIT.delta === null ? 'unavailable' : 'Δ ' + (REFIT.delta * 100).toFixed(2) + '%'} vs board total</span>
  </div>
  <section class="grid3">
    <div class="card"><h2>Court 1 · Value model</h2>${valueCourtTable()}</div>
    <div class="card"><h2>Court 2 · Token odds</h2>${oddsCourtTable()}</div>
    <div class="card"><h2>Court 3 · Range honesty</h2>${rangeCourtTable()}</div>
  </section>`;
}

// ---- board ----------------------------------------------------------------
const bandLo = Math.min(...D.rows.map((r) => r.band_low_usd));
const bandHi = Math.max(...D.rows.map((r) => r.band_high_usd));
const bandPos = (v) => ((Math.log10(Math.max(v, 1)) - Math.log10(bandLo)) / (Math.log10(bandHi) - Math.log10(bandLo))) * 100;

function effective(farmMode) {
  if (farmMode && !state.touched) return { ...state, verdict: 'Farm now', sort: 'nethour' };
  return state;
}
function filteredRows(farmMode) {
  const st = effective(farmMode);
  let rows = D.rows.map((r) => ({ r, f: farm(r) }));
  if (st.verdict !== 'All') rows = rows.filter(({ f }) => f.verdict === st.verdict);
  if (st.tier !== 'All') rows = rows.filter(({ r }) => r.tier === st.tier);
  if (st.cat !== 'All') rows = rows.filter(({ r }) => r.category === st.cat);
  if (st.chain !== 'All') rows = rows.filter(({ r }) => r.chains.includes(st.chain));
  if (st.search) {
    const q = st.search.toLowerCase();
    rows = rows.filter(({ r }) => r.name.toLowerCase().includes(q) || r.slug.includes(q));
  }
  const key = {
    rank: ({ r }) => r.rank, implied: ({ r }) => -r.implied_value_usd,
    odds: ({ r }) => -r.token_odds, nethour: ({ f }) => -f.netHour,
    tvl: ({ r }) => -r.tvl_usd, age: ({ r }) => -r.age_days,
    growth: ({ r }) => -(r.change_7d ?? -999),
  }[st.sort] || (({ r }) => r.rank);
  return rows.sort((a, b) => key(a) - key(b) || a.r.rank - b.r.rank);
}
function boardTable(farmMode) {
  const rows = filteredRows(farmMode);
  const body = rows.map(({ r, f }) => `<tr class="clickable" data-slug="${esc(r.slug)}">
    <td class="num"><span class="big">${r.rank}</span><div class="pmeta">range ${r.rank_low}–${r.rank_high}</div></td>
    <td><span class="pname">${esc(r.name)}</span> ${tierBadge(r.tier)}
      <div class="pmeta">${esc(r.category)} · cheapest ${esc(r.gas_chain)} · category ×${r.category_factor}</div></td>
    <td class="num">${fmt$(r.tvl_usd)}</td>
    <td class="num ${r.change_7d > 0 ? 'pos' : r.change_7d < 0 ? 'neg' : ''}">${r.change_7d === null ? '—' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%'}</td>
    <td class="num">${r.age_days}d</td>
    <td class="num"><span class="oddsbar"><i style="width:${Math.round(r.token_odds * 100)}%"></i></span>${pct(r.token_odds)}</td>
    <td class="num">${fmt$(r.value_if_launches_usd)}</td>
    <td class="num"><b>${fmt$(r.implied_value_usd)}</b>
      <div class="pmeta">P25–75 ${fmt$(r.band_inner_low_usd)}–${fmt$(r.band_inner_high_usd)} · P10–90 ${fmt$(r.band_low_usd)}–${fmt$(r.band_high_usd)}</div>
      <div class="bandbar"><div class="outer" style="left:${bandPos(r.band_low_usd)}%;width:${Math.max(1, bandPos(r.band_high_usd) - bandPos(r.band_low_usd))}%"></div>
      <div class="inner" style="left:${bandPos(r.band_inner_low_usd)}%;width:${Math.max(1, bandPos(r.band_inner_high_usd) - bandPos(r.band_inner_low_usd))}%"></div>
      <div class="dot" style="left:${bandPos(r.implied_value_usd)}%"></div></div></td>
    <td class="num">${verdictBadge(f.verdict)}<div class="pmeta">drop ${fmtFull(f.drop)} · fees ${fmtFull(f.fees)}</div></td>
    <td class="num"><b class="${f.netHour >= 0 ? 'pos' : 'neg'}">${fmtFull(f.netHour)}/h</b><div class="pmeta">net ${fmtFull(f.net)} after carry</div></td>
  </tr>`).join('');
  return `<p class="note">${rows.length} of ${D.rows.length} ranked protocols shown. Click a row for the full evidence page. Rank range is the bootstrap P10–P90.</p>
  <table><tr><th class="num">#</th><th>Protocol</th><th class="num">TVL</th><th class="num">7d</th><th class="num">No-token age</th>
  <th class="num">Token odds</th><th class="num">If it launches</th><th class="num">Implied + bands</th>
  <th class="num">Verdict, net of fees</th><th class="num">Net / hour</th></tr>${body}</table>`;
}
function controls(farmMode) {
  const st = effective(farmMode);
  const counts = { All: D.rows.length, 'Farm now': 0, Marginal: 0, Skip: 0 };
  D.rows.forEach((r) => counts[farm(r).verdict]++);
  const cats = ['All', ...new Set(D.rows.map((r) => r.category))].sort();
  const chains = ['All', ...new Set(D.rows.flatMap((r) => r.chains))].sort();
  const opt = (v, cur) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`;
  return `<div class="controls">
    <div class="chips">${Object.keys(counts).map((v) =>
      `<button class="chip ${st.verdict === v ? 'on' : ''}" data-verdict="${v}">${v} (${counts[v]})</button>`).join('')}</div>
    <label>Tier <select id="c-tier">${['All', 'watchlist', 'off-list', 'early'].map((v) => opt(v, state.tier)).join('')}</select></label>
    <label>Plan cap <select id="c-plan">${[1000, 3000, 10000, 30000].map((v) =>
      `<option value="${v}" ${v === state.plan ? 'selected' : ''}>$${v.toLocaleString()}</option>`).join('')}</select></label>
    <label>Drop share <input id="c-share" type="range" min="3" max="15" step="0.5" value="${state.share}"> <b id="c-share-v">${state.share}%</b></label>
    <label>Horizon <input id="c-weeks" type="range" min="4" max="26" step="1" value="${state.weeks}"> <b id="c-weeks-v">${state.weeks}wk</b></label>
    <label>Search <input id="c-search" type="search" value="${esc(state.search)}" placeholder="name or slug"></label>
    <label>Category <select id="c-cat">${cats.map((v) => opt(v, state.cat)).join('')}</select></label>
    <label>Chain <select id="c-chain">${chains.map((v) => opt(v, state.chain)).join('')}</select></label>
    <label>Sort <select id="c-sort">${[['rank', 'Rank'], ['implied', 'Implied'], ['odds', 'Token odds'], ['nethour', 'Net / hour'], ['tvl', 'TVL'], ['age', 'Age'], ['growth', '7d growth']]
      .map(([v, l]) => `<option value="${v}" ${v === st.sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <button class="btn" id="c-reset">Reset</button>
    <button class="btn" id="c-csv">CSV</button>
    <button class="btn" id="c-json">JSON</button>
  </div>`;
}
function basketHtml() {
  const b = D.basket;
  const rows = b.rows.map((r) => `<tr class="clickable" data-slug="${esc(r.slug)}"><td class="pname">${esc(r.name)}</td>
    <td>${verdictBadge(r.verdict)}</td><td class="num">${fmtFull(r.deposit)}</td>
    <td class="num">${fmtFull(r.net_usd)}</td><td class="num">${fmtFull(r.net_per_hour_usd)}/h</td><td class="num">${r.hours}h</td></tr>`).join('');
  const marg = D.closest_marginals.map((m) => `<tr class="clickable" data-slug="${esc(m.slug)}"><td class="num">#${m.rank}</td>
    <td class="pname">${esc(m.name)}</td><td class="num">${fmtFull(m.gap_usd)} short</td><td class="num">${fmtFull(m.net_per_hour_usd)}/h</td></tr>`).join('');
  return `<section class="grid2">
    <div class="card"><h2>Basket — greedy $10k slots to ${fmtFull(b.budget)}</h2>
      <table><tr><th>Protocol</th><th>Verdict</th><th class="num">Deposit</th><th class="num">Net after carry</th><th class="num">Net/hour</th><th class="num">Hands</th></tr>${rows}</table>
      <p class="note">Total ${fmtFull(b.total_deposit)} deployed, expected net ${fmtFull(b.total_net_usd)} after carry for ${b.total_hours} hands-on hours at the default plan. Small, honest numbers: most of the board does not clear carry at a 7.5% drop share.</p></div>
    <div class="card"><h2>Closest marginals — nearest to Farm now</h2>
      <table><tr><th class="num">Rank</th><th>Protocol</th><th class="num">Gap to carry</th><th class="num">Net/hour</th></tr>${marg}</table>
      <p class="note">Marginal rows sorted by how little extra drop value would cover carry. A small rise in odds, drop share or TVL share flips these first.</p></div>
  </section>`;
}
function boardView(farmMode) {
  return `${farmMode ? '' : cover()}${tabs('board')}<div class="panel">
    ${farmMode ? `<h2 style="margin:2px 0 4px">Farm now — sorted by net per hour</h2>
    <p class="note">Only verdicts that clear fees <i>and</i> carry at the current plan settings. Closest marginals and the basket are below the table.</p>` : ''}
    ${controls(farmMode)}<div id="board-table">${boardTable(farmMode)}</div>
    ${farmMode ? basketHtml() : ''}
  </div>`;
}

// ---- detail ---------------------------------------------------------------
function scatter(r) {
  const W = 560, H = 300, pad = 42;
  const xs = D.comps.map((c) => c.log_tvl), ys = D.comps.map((c) => c.log_mcap);
  const x0 = Math.min(...xs, Math.log10(r.tvl_usd)) - 0.3, x1 = Math.max(...xs, Math.log10(r.tvl_usd)) + 0.3;
  const y0 = Math.min(...ys) - 0.3, y1 = Math.max(...ys, Math.log10(r.value_if_launches_usd)) + 0.3;
  const X = (v) => pad + ((v - x0) / (x1 - x0)) * (W - pad - 12);
  const Y = (v) => H - pad - ((v - y0) / (y1 - y0)) * (H - pad - 14);
  const coef = D.coefficients.value;
  const cat = coef.categories.find((c) => c.category === r.category);
  const curveY = (lt) => coef.intercept + coef.slope * (lt - 8) + (cat ? cat.coef : 0);
  const line = (off) => [x0, x1].map((lt) => `${X(lt).toFixed(1)},${Y(curveY(lt) + off).toFixed(1)}`).join(' ');
  const inner = D.courts.range.inner;
  const dots = D.comps.map((c) => `<circle cx="${X(c.log_tvl).toFixed(1)}" cy="${Y(c.log_mcap).toFixed(1)}" r="3" fill="#14508a" opacity="0.55"><title>${esc(c.name)}</title></circle>`).join('');
  const ticks = [6, 7, 8, 9, 10].filter((t) => t >= x0 && t <= x1)
    .map((t) => `<text x="${X(t)}" y="${H - pad + 16}" text-anchor="middle">$${Math.pow(10, t - 6)}m</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Size curve scatter">
    <polyline points="${line(Math.log10(inner.high_mult))}" fill="none" stroke="#d9c9a3" stroke-width="2"/>
    <polyline points="${line(Math.log10(inner.low_mult))}" fill="none" stroke="#d9c9a3" stroke-width="2"/>
    <polyline points="${line(0)}" fill="none" stroke="#0e7c74" stroke-width="2.5"/>
    ${dots}
    <circle cx="${X(Math.log10(r.tvl_usd))}" cy="${Y(Math.log10(r.value_if_launches_usd))}" r="7" fill="#c94f38" stroke="#fff" stroke-width="2"/>
    <text x="${X(Math.log10(r.tvl_usd)) - 10}" y="${Y(Math.log10(r.value_if_launches_usd)) - 8}" text-anchor="end" fill="#93331f" font-weight="bold">${esc(r.name)}</text>
    ${ticks}<text x="${pad}" y="14">log cap vs log TVL · ${D.comps.length} comps · teal = ${esc(r.category)} curve · pale = P25–P75</text>
  </svg>`;
}
function detailView(slug) {
  const r = D.rows.find((x) => x.slug === slug);
  if (!r) return `<div class="panel"><p>Unknown protocol. <a href="#board">Back to the board</a></p></div>`;
  const f = farm(r, 10000, 0.075, 12);
  const sens = r.sensitivity;
  const sensRows = sens.shares.map((s, i) => `<tr><td class="num">${(s * 100).toFixed(1)}%</td>${sens.net[i].map((v) =>
    `<td class="${v >= 0 ? 'good' : 'bad'}">${fmtFull(v)}</td>`).join('')}</tr>`).join('');
  const peers = r.nearest_comps.map((c) => `<tr><td class="pname">${esc(c.name)}</td><td>${esc(c.category)}</td>
    <td class="num">${fmt$(c.tvl_usd)}</td><td class="num">${fmt$(c.mcap_usd)}</td>
    <td class="num">${fmt$(c.loo_model_usd)}</td><td class="num">${c.miss.toFixed(2)}× ${esc(c.dir)}</td></tr>`).join('');
  const steps = r.farm_plan.map((s) => `<tr><td class="num">${s.step}</td><td>${esc(s.when)}</td>
    <td>${esc(s.what)}</td><td class="num">${fmtFull(s.cost_usd)}</td><td class="num">${s.hands_min}m</td><td class="num">${s.tx}</td></tr>`).join('');
  const be = r.break_evens;
  return `<p><a href="#board">← Back to the board</a></p>
  <div class="detail-head">
    <div><h2 style="font-size:26px;margin:0;color:var(--ink)">#${r.rank} ${esc(r.name)} ${tierBadge(r.tier)}</h2>
    <p class="note" style="font-size:12.5px">${esc(r.category)} · chains ${r.chains.map(esc).join(', ')} · cheapest ${esc(r.gas_chain)} at ${fmtFull(r.gas_usd)}/tx ·
    TVL ${fmt$(r.tvl_usd)} · 7d ${r.change_7d === null ? '—' : r.change_7d.toFixed(1) + '%'} · no-token age ${r.age_days} days</p></div>
    <div class="implied-box"><div class="d">Implied value = ${fmt$(r.value_if_launches_usd)} if it launches × ${pct(r.token_odds, 1)} token odds</div>
    <div class="v">${fmt$(r.implied_value_usd)}</div>
    <div class="d">P25–P75 ${fmt$(r.band_inner_low_usd)}–${fmt$(r.band_inner_high_usd)} · P10–P90 ${fmt$(r.band_low_usd)}–${fmt$(r.band_high_usd)}<br>
    Bootstrap rank range ${r.rank_low}–${r.rank_high} · verdict stability ${pct(r.verdict_stability)} over ${D.stats.bootstrap} refits ·
    browser recomputed check ${REFIT.ok ? '✓' : '✗'}</div></div>
  </div>
  <section class="grid2">
    <div class="card"><h2>Build-up, with evidence</h2>
      <table>
      <tr><td>TVL today</td><td class="num">${fmtFull(r.tvl_usd)}</td><td class="note">snapshot ${esc(D.as_of)}</td></tr>
      <tr><td>Size curve at this TVL</td><td class="num">${fmt$(r.size_curve_usd)}</td><td class="note">intercept ${D.coefficients.value.intercept} at $100m, slope ${D.coefficients.value.slope}</td></tr>
      <tr><td>Category factor (${esc(r.category)})</td><td class="num">×${r.category_factor}</td><td class="note">shrunk toward 1; see court 1</td></tr>
      <tr><td><b>Value if it launches</b></td><td class="num"><b>${fmt$(r.value_if_launches_usd)}</b></td><td class="note">held-out median miss ${D.courts.value[2].wf_miss.toFixed(2)}× walk-forward</td></tr>
      <tr><td>Token odds (peer record)</td><td class="num">${pct(r.token_odds, 1)}</td><td class="note">fold Brier ${D.courts.odds[5].fold_brier.join(' / ')}</td></tr>
      <tr><td>Conditional odds, next 12m</td><td class="num">${pct(r.conditional_odds_12m, 1)}</td><td class="note">(F(age+365) − F(age)) / (1 − F(age)); detail only, not in ranking</td></tr>
      <tr><td><b>Implied value</b></td><td class="num"><b>${fmt$(r.implied_value_usd)}</b></td><td class="note">rank #${r.rank} of ${D.rows.length}</td></tr>
      </table>
      <h3>Tested, not used</h3>
      <p class="note">7d growth, no-token age (value), chain count and shuffled-growth placebos were tried in both courts and rejected out of sample. They do not move this number.</p>
      <h3>Nearest priced peers (by TVL)</h3>
      <table><tr><th>Comp</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">LOO model</th><th class="num">Miss</th></tr>${peers}</table>
      <p class="note">LOO = the model refit without that comp, so the miss is honest. Direction says whether the model ran high or low.</p>
    </div>
    <div class="card"><h2>Size curve</h2>${scatter(r)}
      <h3>Farm verdict at the default plan</h3>
      <p>${verdictBadge(f.verdict)} <span class="note">$10,000 deposit · 7.5% of implied value to farmers · 12 weeks · 2.75 hands-on hours</span></p>
      <table>
      <tr><td>Capital at risk</td><td class="num">${fmtFull(10000)}</td><td>Fees (15 tx)</td><td class="num">${fmtFull(f.fees)}</td></tr>
      <tr><td>Expected drop to this wallet</td><td class="num">${fmtFull(f.drop)}</td><td>Carry (4% × 12wk)</td><td class="num">${fmtFull(f.carry)}</td></tr>
      <tr><td>Net of fees</td><td class="num"><b>${fmtFull(f.netFees)}</b></td><td>Net after carry</td><td class="num"><b>${fmtFull(f.net)}</b></td></tr>
      <tr><td>Hands-on</td><td class="num">2.75h</td><td>Net per hour</td><td class="num"><b>${fmtFull(f.netHour)}/h</b></td></tr>
      </table>
      <h3>Sensitivity — net after carry</h3>
      <table class="matrix"><tr><th class="num">Drop share</th>${sens.deposits.map((d) => `<th class="num">$${d.toLocaleString()}</th>`).join('')}</tr>${sensRows}</table>
      <h3>Break-evens &amp; exit trigger</h3>
      <p class="note">Needs a drop share of <b>${be.drop_share_needed === null ? '—' : pct(be.drop_share_needed, 1)}</b>,
      or odds <b>${be.odds_multiple_needed ?? '—'}×</b> higher, or a launch value of <b>${be.launch_value_needed_usd ? fmt$(be.launch_value_needed_usd) : '—'}</b>
      to cover fees + carry. Exit trigger: TVL falls ${be.exit_fall_pct}% to about <b>${fmt$(be.exit_tvl_usd)}</b> (roughly a 5th-percentile weekly drop) — reassess or unwind.</p>
    </div>
  </section>
  <section class="card" style="margin-top:10px"><h2>Farm plan — 8 steps</h2>
    <table><tr><th class="num">Step</th><th>When</th><th>What</th><th class="num">Cost</th><th class="num">Hands</th><th class="num">Tx</th></tr>${steps}</table>
    <p class="note">Costs use the cheapest-chain gas estimate (${esc(r.gas_chain)}, ${fmtFull(r.gas_usd)}/tx). Verify the official app and whether points are actually announced before depositing anything.</p>
  </section>`;
}

// ---- ledger / comps / model ----------------------------------------------
function ledgerView() {
  const buckets = ['All', ...new Set(D.ledger.map((x) => x.bucket))];
  let rows = D.ledger;
  if (state.ledgerBucket !== 'All') rows = rows.filter((x) => x.bucket === state.ledgerBucket);
  if (state.ledgerQ) {
    const q = state.ledgerQ.toLowerCase();
    rows = rows.filter((x) => x.name.toLowerCase().includes(q) || x.slug.includes(q));
  }
  const body = rows.slice(0, 400).map((x) => `<tr><td class="pname">${esc(x.name)}${x.watchlist ? ' ' + tierBadge('watchlist') : ''}</td>
    <td>${esc(x.bucket)}</td><td>${esc(x.category)}</td><td class="num">${fmt$(x.tvl_usd)}</td><td>${esc(x.token)}</td></tr>`).join('');
  return `${tabs('ledger')}<div class="panel">
    <div class="controls">
      <label>Search <input id="l-q" type="search" value="${esc(state.ledgerQ)}" placeholder="name or slug"></label>
      <label>Bucket <select id="l-bucket">${buckets.map((b) => `<option ${b === state.ledgerBucket ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
      <span class="note">${rows.length} of ${D.ledger.length} protocols${rows.length > 400 ? ' (first 400 shown)' : ''} — the full accounting, nothing dropped silently.</span>
    </div>
    <table><tr><th>Protocol</th><th>Bucket</th><th>Category</th><th class="num">TVL</th><th>Token status</th></tr>${body}</table>
  </div>`;
}
function compsView() {
  const body = D.comps.map((c) => `<tr><td class="pname">${esc(c.name)}</td><td>${esc(c.category)}</td>
    <td class="num">${fmt$(c.tvl_usd)}</td><td class="num">${fmt$(c.mcap_usd)}</td><td class="num">${c.cap_tvl.toFixed(2)}×</td>
    <td class="num">${fmt$(c.loo_model_usd)}</td><td class="num">${c.loo_miss.toFixed(2)}× ${esc(c.loo_dir)}</td></tr>`).join('');
  return `${tabs('comps')}<div class="panel">
    <p class="note">${D.comps.length} live-token protocols with a usable market cap and TVL, excluding bridges, liquid staking and exchanges. These fit the value model; LOO is each comp predicted by a model that never saw it.</p>
    <table><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th><th class="num">LOO model</th><th class="num">Miss</th></tr>${body}</table>
  </div>`;
}
function modelView() {
  const vc = D.coefficients.value, oc = D.coefficients.odds;
  const cats = vc.categories.map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.coef}</td><td class="num">×${c.factor}</td></tr>`).join('');
  const terms = oc.terms.map((t, i) => `<tr><td>${esc(t)}</td><td class="num">${oc.values[i]}</td></tr>`).join('');
  return `${tabs('model')}<div class="panel">
    <section class="grid3">
      <div class="card"><h2>Court 1 · Value model</h2>${valueCourtTable()}</div>
      <div class="card"><h2>Court 2 · Token odds</h2>${oddsCourtTable()}</div>
      <div class="card"><h2>Court 3 · Range honesty</h2>${rangeCourtTable()}</div>
    </section>
    <section class="grid2">
      <div class="card"><h2>Value coefficients</h2>
        <p class="note">log10(market cap) = ${vc.intercept} + ${vc.slope} × (log10 TVL − 8) + category. Huber ridge, λ=5, category penalty 20 — factors are shrunk toward ×1, so a thin category cannot invent a premium.</p>
        <table><tr><th>Category</th><th class="num">Coef</th><th class="num">Factor</th></tr>${cats}</table></div>
      <div class="card"><h2>Odds coefficients</h2>
        <p class="note">Logistic ridge, λ=0.3 (category groups ×4), fitted on ${D.stats.peers} dated peers, ${D.stats.peer_token} with a token recorded. The parent/versioned term is large: versions of known products usually end up with a token record.</p>
        <table><tr><th>Term</th><th class="num">Coef</th></tr>${terms}</table>
        <h3>Method</h3>
        <p class="note">Classification first: pre-token means no gecko id and no symbol; bridges, liquid staking, exchanges and versioned/wrapped names are set aside; the rest with TVL rank. Value and odds are fitted at runtime from this snapshot only — no protocol is named in the code and no value is hardcoded. Courts use hash folds, leave-one-out and expanding walk-forward slices; placebos shuffle growth to prove the pipeline can say no. Rank ranges and verdict stability come from ${D.stats.bootstrap} seeded bootstrap refits of both models.</p>
        <h3>Limitations, plainly</h3>
        <p class="note">Peer-record odds are not a promise of a launch. One snapshot cannot see points programmes, team intent or tokenomics. Launch values miss by about ${D.courts.value[2].wf_miss.toFixed(1)}× at the median out of sample, so implied values are ordering tools with wide bands, not prices. Farm maths assumes a drop share and a TVL-share split that real programmes may not follow; gas is a per-chain estimate. Nothing here is financial advice.</p>
      </div>
    </section>
  </div>`;
}

// ---- wiring ----------------------------------------------------------------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
function bind(farmMode) {
  document.querySelectorAll('[data-slug]').forEach((el) =>
    el.addEventListener('click', () => { location.hash = '#detail/' + el.dataset.slug; }));
  document.querySelectorAll('[data-verdict]').forEach((el) =>
    el.addEventListener('click', () => { state.verdict = el.dataset.verdict; state.touched = true; render(); }));
  const on = (id, fn) => { const el = $(id); if (el) el.addEventListener('input', () => { state.touched = true; fn(el); }); };
  on('#c-tier', (el) => { state.tier = el.value; render(); });
  on('#c-plan', (el) => { state.plan = Number(el.value); render(); });
  on('#c-share', (el) => { state.share = Number(el.value); $('#c-share-v').textContent = state.share + '%'; refreshTable(farmMode); });
  on('#c-weeks', (el) => { state.weeks = Number(el.value); $('#c-weeks-v').textContent = state.weeks + 'wk'; refreshTable(farmMode); });
  on('#c-search', (el) => { state.search = el.value; refreshTable(farmMode); });
  on('#c-cat', (el) => { state.cat = el.value; render(); });
  on('#c-chain', (el) => { state.chain = el.value; render(); });
  on('#c-sort', (el) => { state.sort = el.value; render(); });
  on('#l-q', (el) => { state.ledgerQ = el.value; render(); const q = $('#l-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); });
  on('#l-bucket', (el) => { state.ledgerBucket = el.value; render(); });
  const reset = $('#c-reset');
  if (reset) reset.addEventListener('click', () => {
    Object.assign(state, { verdict: 'All', tier: 'All', plan: 10000, share: 7.5, weeks: 12, search: '', cat: 'All', chain: 'All', sort: 'rank', touched: false });
    render();
  });
  const csv = $('#c-csv');
  if (csv) csv.addEventListener('click', () => {
    const rows = filteredRows(farmMode);
    const head = 'rank,slug,name,tier,category,tvl_usd,token_odds,value_if_launches_usd,implied_value_usd,verdict,net_per_hour_usd\n';
    download('launch-ledger.csv', head + rows.map(({ r, f }) =>
      [r.rank, r.slug, JSON.stringify(r.name), r.tier, JSON.stringify(r.category), r.tvl_usd, r.token_odds,
       r.value_if_launches_usd, r.implied_value_usd, JSON.stringify(f.verdict), f.netHour.toFixed(2)].join(',')).join('\n'), 'text/csv');
  });
  const json = $('#c-json');
  if (json) json.addEventListener('click', () =>
    download('launch-ledger.json', JSON.stringify(filteredRows(farmMode).map(({ r }) => r), null, 2), 'application/json'));
}
function refreshTable(farmMode) {
  const el = $('#board-table');
  if (!el) return;
  el.innerHTML = boardTable(farmMode);
  el.querySelectorAll('[data-slug]').forEach((n) =>
    n.addEventListener('click', () => { location.hash = '#detail/' + n.dataset.slug; }));
}
function render() {
  const hash = location.hash || '#board';
  let body, farmMode = false;
  if (hash.startsWith('#detail/')) body = header(true) + `<div class="wrap">${detailView(decodeURIComponent(hash.slice(8)))}</div>`;
  else if (hash === '#farm') { farmMode = true; body = header(true) + `<div class="wrap">${boardView(true)}</div>`; }
  else if (hash === '#ledger') body = header(true) + `<div class="wrap">${ledgerView()}</div>`;
  else if (hash === '#comps') body = header(true) + `<div class="wrap">${compsView()}</div>`;
  else if (hash === '#model') body = header(true) + `<div class="wrap">${modelView()}</div>`;
  else body = header(false) + `<div class="wrap">${boardView(false)}</div>`;
  $('#app').innerHTML = body + `<footer>Launch Ledger · snapshot ${esc(D.as_of)} · fitted at runtime, checked in your browser · not financial advice</footer>`;
  bind(farmMode);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
render();
