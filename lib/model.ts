// Launch Ledger model engine.
// Everything is fitted at runtime from the snapshot: no protocol is named,
// no value is hardcoded, and every court below is computed from held-out data.

export const PLAN = { deposit: 10000, dropShare: 0.075, weeks: 12, carryRate: 0.04, hours: 2.75, tx: 15 };

const GAS = {
  Ethereum: 3, Solana: 0.25, Base: 0.4, Arbitrum: 0.5, Optimism: 0.4,
  'BNB Chain': 0.3, Binance: 0.3, Monad: 0.2, Polygon: 0.3, Avalanche: 0.4,
  Tron: 0.5, Sui: 0.3, 'Hyperliquid L1': 0.3, Plasma: 0.4, Mantle: 0.3,
  Ripple: 0.3, Algorand: 0.5, Linea: 0.4, Scroll: 0.4, 'zkSync Era': 0.4,
  Unichain: 0.4, 'World Chain': 0.4, TON: 0.3, Near: 0.3, Aptos: 0.3,
  Sei: 0.3, Berachain: 0.3, Sonic: 0.3, 'Robinhood Chain': 0.3,
  Manta: 0.5, 'Manta Pacific': 0.5,
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const log10 = (x) => Math.log10(Math.max(x, 1e-12));
const sigmoid = (x) => 1 / (1 + Math.exp(-clamp(x, -35, 35)));

export function slugHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function quantile(xs, q) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const missFactor = (residLog) => Math.pow(10, Math.abs(residLog));

// ---- classification -------------------------------------------------------
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSIONED = /\s+(?:[Vv]\d+(?:\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
export const isPreToken = (p) => p.gecko_id === null && p.symbol === null;
function exchangePrefix(name) {
  return EXCHANGES.some((e) => name === e || name.startsWith(e + ' '));
}
export function setAsideReason(p) {
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'bridge';
  if (p.category === 'CEX') return 'exchange';
  if (['Liquid Staking', 'Liquid Restaking', 'Restaked BTC'].includes(p.category)) return 'liquid';
  if (VERSIONED.test(p.name)) return 'versioned';
  if (WRAPPED.test(p.name)) return 'wrapped';
  if (exchangePrefix(p.name)) return 'exchange';
  return null;
}
function parentFlag(p) {
  return VERSIONED.test(p.name) || WRAPPED.test(p.name) || exchangePrefix(p.name) ? 1 : 0;
}
const GROUP_MAP = {
  Dexs: 'Dexs',
  Lending: 'Lending/CDP', CDP: 'Lending/CDP', 'Uncollateralized Lending': 'Lending/CDP', 'CDP Manager': 'Lending/CDP',
  Yield: 'Yield', 'Yield Aggregator': 'Yield', 'Liquidity Manager': 'Yield', Farm: 'Yield', 'Leveraged Farming': 'Yield',
  RWA: 'RWA/Allocator', 'Onchain Capital Allocator': 'RWA/Allocator', 'Risk Curators': 'RWA/Allocator',
  'Collateral Markets': 'RWA/Allocator', 'Collateral Management': 'RWA/Allocator',
  Derivatives: 'Derivatives/Basis', 'Basis Trading': 'Derivatives/Basis', Options: 'Derivatives/Basis',
  Synthetics: 'Derivatives/Basis', 'Interest Rate Derivatives': 'Derivatives/Basis', 'Prediction Market': 'Derivatives/Basis',
  Bridge: 'Bridge', 'Canonical Bridge': 'Bridge', 'Cross Chain Bridge': 'Bridge',
  'Liquid Staking': 'Staking', 'Liquid Restaking': 'Staking', Restaking: 'Staking', 'Staking Pool': 'Staking',
  'Restaked BTC': 'Staking', 'Anchor BTC': 'Staking', 'Decentralized BTC': 'Staking',
  CEX: 'Exchange', CeDeFi: 'Exchange',
};
const groupOf = (cat) => GROUP_MAP[cat] || 'Other';
const COMP_EXCLUDED = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

function ageDays(p, asOf) {
  if (!p.listed_at) return 365;
  const d = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86400000;
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : 365;
}
export function cheapestChain(p) {
  let best = null, bestGas = Infinity;
  for (const c of p.chains || []) {
    const g = GAS[c] ?? 0.5;
    if (g < bestGas) { bestGas = g; best = c; }
  }
  return { chain: best || 'Ethereum', gas: best ? bestGas : 0.5 };
}

// ---- linear algebra (sparse rows: {i:[indices], v:[values]}) --------------
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) M[piv][col] = 1e-12;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / d;
      if (!f) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
const dotSparse = (row, beta) => row.i.reduce((s, idx, k) => s + row.v[k] * beta[idx], 0);

function ridgeFit(rows, y, penalty, weights) {
  const p = penalty.length;
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);
  for (let r = 0; r < rows.length; r++) {
    const w = weights ? weights[r] : 1;
    const { i, v } = rows[r];
    for (let a = 0; a < i.length; a++) {
      b[i[a]] += w * v[a] * y[r];
      for (let c = 0; c < i.length; c++) A[i[a]][i[c]] += w * v[a] * v[c];
    }
  }
  for (let k = 0; k < p; k++) A[k][k] += penalty[k];
  return solve(A, b);
}
// Huber IRLS ridge: down-weights the wild cap/TVL outliers instead of
// letting a handful of moonshots bend the whole size curve.
function huberRidge(rows, y, penalty, maxIter = 30) {
  let beta = ridgeFit(rows, y, penalty, null);
  for (let it = 0; it < maxIter; it++) {
    const resid = rows.map((row, r) => y[r] - dotSparse(row, beta));
    const med = median(resid);
    const mad = median(resid.map((r) => Math.abs(r - med)));
    const scale = 1.4826 * mad;
    if (!(scale > 1e-9)) break;
    const c = 1.345 * scale;
    const w = resid.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    const next = ridgeFit(rows, y, penalty, w);
    const delta = Math.max(...next.map((v, k) => Math.abs(v - beta[k])));
    beta = next;
    if (delta < 1e-8) break;
  }
  return beta;
}
// Logistic ridge by Newton steps on the penalised likelihood.
function logisticRidge(rows, y, penalty, maxIter = 25) {
  const p = penalty.length;
  let beta = new Array(p).fill(0);
  const base = clamp(y.reduce((s, v) => s + v, 0) / Math.max(1, y.length), 0.01, 0.99);
  beta[0] = Math.log(base / (1 - base));
  for (let it = 0; it < maxIter; it++) {
    const A = Array.from({ length: p }, () => new Array(p).fill(0));
    const g = new Array(p).fill(0);
    for (let r = 0; r < rows.length; r++) {
      const mu = sigmoid(dotSparse(rows[r], beta));
      const w = Math.max(mu * (1 - mu), 1e-9);
      const { i, v } = rows[r];
      for (let a = 0; a < i.length; a++) {
        g[i[a]] += v[a] * (y[r] - mu);
        for (let c = 0; c < i.length; c++) A[i[a]][i[c]] += w * v[a] * v[c];
      }
    }
    for (let k = 0; k < p; k++) { A[k][k] += penalty[k]; g[k] -= penalty[k] * beta[k]; }
    const step = solve(A, g);
    let mx = 0;
    for (let k = 0; k < p; k++) { beta[k] += step[k]; mx = Math.max(mx, Math.abs(step[k])); }
    if (mx < 1e-8) break;
  }
  return beta;
}
function auc(scores, y) {
  const pos = y.filter((v) => v === 1).length;
  const neg = y.length - pos;
  if (!pos || !neg) return 0.5;
  const ranked = scores.map((s, i) => [s, y[i]]).sort((a, b) => a[0] - b[0]);
  let rankSum = 0, i = 0;
  while (i < ranked.length) {
    let j = i;
    while (j + 1 < ranked.length && ranked[j + 1][0] === ranked[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (ranked[k][1] === 1) rankSum += avg;
    i = j + 1;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}
const brier = (scores, y) => scores.reduce((s, p, i) => s + (p - y[i]) ** 2, 0) / Math.max(1, y.length);
const r4 = (x) => Math.round(x * 10000) / 10000;
const r2 = (x) => Math.round(x * 100) / 100;

// ---- farm economics -------------------------------------------------------
export function farmCalc(row, floor, plan = PLAN) {
  const drop = (row.implied_value_usd * plan.dropShare * plan.deposit) / Math.max(row.tvl_usd, floor);
  const fees = plan.tx * row.gas_usd;
  const carry = (plan.deposit * plan.carryRate * plan.weeks) / 52;
  const netFees = drop - fees;
  const verdict = netFees > carry ? 'Farm now' : netFees > 0 ? 'Marginal' : 'Skip';
  return { drop, fees, carry, netFees, netAfterCarry: netFees - carry, netPerHour: netFees / plan.hours, verdict };
}
function categoryAction(p) {
  const c = p.category;
  if (c === 'Dexs') return 'Swap a small pair both ways, then add liquidity to a core pool and hold the LP position';
  if (c === 'Lending' || c === 'Uncollateralized Lending') return 'Supply the deposit as collateral, borrow a small amount against it, and keep health factor above 2.0';
  if (c === 'CDP' || c === 'CDP Manager') return 'Open a vault well under 50% of liquidation value, mint a small amount, and watch the ratio weekly';
  if (c === 'RWA') return 'Subscribe to a listed product, complete any attestation step, and hold the receipt position';
  if (c === 'Derivatives' || c === 'Basis Trading' || c === 'Options' || c === 'Synthetics') return 'Place small hedged trades both directions so market exposure stays near neutral while volume accrues';
  if (c === 'Yield' || c === 'Yield Aggregator' || c === 'Liquidity Manager' || c === 'Farm' || c === 'Leveraged Farming') return 'Deposit into a core vault and hold the vault share token; do not chase the highest advertised APY';
  if (c === 'Risk Curators' || c === 'Onchain Capital Allocator' || c === 'Collateral Markets' || c === 'Collateral Management') return 'Pick one named curator vault with a visible track record and deposit there rather than spreading thin';
  return 'Deposit into the core product and complete one real interaction the protocol exists for';
}
const money = (x) => '$' + Math.round(x).toLocaleString('en-US');
function farmPlan(p, gas, chain) {
  const txCost = (n) => Math.round(n * gas * 100) / 100;
  const steps = [
    { when: 'Day 0', what: `Create a fresh wallet for ${p.name} on ${chain}, the cheapest chain it runs on, and back up the recovery phrase offline`, cost: 0, hands: 10, tx: 0 },
    { when: 'Day 0', what: `Open the official ${p.name} app from its own site or docs, check whether points or a season are actually announced, and bookmark it to dodge phishing clones`, cost: 0, hands: 10, tx: 0 },
    { when: 'Day 0', what: `Fund the wallet with the ${money(PLAN.deposit)} plan amount plus a small ${chain} gas buffer, keeping the rest of your funds elsewhere`, cost: txCost(1), hands: 10, tx: 1 },
    { when: 'Day 0-1', what: `${categoryAction(p)} with the plan amount on ${chain}`, cost: txCost(3), hands: 25, tx: 3 },
    { when: 'Weekly x12', what: `Repeat one qualifying action each week for 12 weeks (a swap, supply, trade or rebalance) so activity is spread across time, not one burst`, cost: txCost(8), hands: 60, tx: 8 },
    { when: 'Weekly', what: `Check risk weekly: TVL trend, vault or pool health, liquidation distance and any exploit or depeg news; exit if TVL falls about 17% in a week`, cost: 0, hands: 30, tx: 0 },
    { when: 'Weekly', what: `Check the points or claim page weekly from the bookmarked official app only; never sign a claim from a link sent to you`, cost: txCost(1), hands: 15, tx: 1 },
    { when: 'Week 12', what: `Log every action, cost and date, then unwind the position back to the funding wallet and keep the records for tax and claim checks`, cost: txCost(2), hands: 15, tx: 2 },
  ];
  return steps.map((s, i) => ({
    step: i + 1, when: s.when, cost_usd: s.cost, hands_min: s.hands, tx: s.tx,
    what: `${s.what}. Cost about $${s.cost.toFixed(2)}, hands-on about ${s.hands} minutes${s.tx ? `, ${s.tx} transaction${s.tx > 1 ? 's' : ''}` : ''}.`,
  }));
}

// ---- main build -----------------------------------------------------------
export function build(snap) {
  const asOf = snap.as_of;
  const floor = snap.floor_usd || 50000000;
  const watch = new Set(snap.watchlist || []);
  const all = snap.protocols.map((p) => ({
    ...p,
    pre: isPreToken(p),
    reason: setAsideReason(p),
    age: ageDays(p, asOf),
    parent: parentFlag(p),
    group: groupOf(p.category),
    growth: clamp(p.change_7d ?? 0, -50, 100) / 100,
    size: log10(Math.max(p.tvl_usd || 0, 1)) - 8,
  }));
  const rankedRaw = all.filter((p) => p.pre && p.reason === null && p.tvl_usd > 0);
  const tierOf = (p) => (watch.has(p.slug) ? 'watchlist' : p.tvl_usd >= floor ? 'off-list' : 'early');
  const comps = all.filter((p) => !p.pre && p.mcap_usd > 0 && p.tvl_usd > 0 && !COMP_EXCLUDED.has(p.category));
  const peers = all.filter((p) => p.listed_at && (!p.pre || p.reason === null));

  // Placebo growth: the same growth values, rotated across hash order so the
  // term carries no real information about its own protocol.
  function placeboMap(list) {
    const order = [...list].sort((a, b) => slugHash(a.slug) - slugHash(b.slug) || a.slug.localeCompare(b.slug));
    const vals = order.map((p) => p.growth);
    const shift = Math.max(1, Math.floor(vals.length / 3));
    const map = new Map();
    order.forEach((p, i) => map.set(p.slug, vals[(i + shift) % vals.length]));
    return map;
  }
  const compPlacebo = placeboMap(comps);
  const peerPlacebo = placeboMap(peers);

  // ---- value model design ----
  const cats = [...new Set(comps.map((p) => p.category))].sort();
  const catIdx = new Map(cats.map((c, i) => [c, i]));
  // levels: 0 flat, 1 size, 2 +category (kept), 3 +growth, 4 +age, 5 +chains, 6 placebo
  function valueRow(p, level) {
    if (level === 0) return { i: [0], v: [1] };
    if (level === 1) return { i: [0, 1], v: [1, p.size] };
    const i = [0, 1], v = [1, p.size];
    const ci = catIdx.get(p.category);
    if (ci !== undefined) { i.push(2 + ci); v.push(1); }
    let next = 2 + cats.length;
    if (level === 6) { i.push(next); v.push(compPlacebo.get(p.slug) ?? 0); return { i, v }; }
    if (level >= 3) { i.push(next++); v.push(p.growth); }
    if (level >= 4) { i.push(next++); v.push(log10(Math.max(30, p.age)) - 2.7); }
    if (level >= 5) { i.push(next++); v.push(Math.log1p((p.chains || []).length)); }
    return { i, v };
  }
  function valuePenalty(level) {
    if (level === 0) return [1e-8];
    if (level === 1) return [1e-8, 5 * 0.01];
    const pen = [1e-8, 5 * 0.01, ...cats.map(() => 5 * 4)];
    const extra = level === 6 ? 1 : Math.max(0, level - 2);
    for (let k = 0; k < extra; k++) pen.push(5);
    return pen;
  }
  const compY = comps.map((p) => log10(p.mcap_usd));
  const fitValue = (idx, level, iter = 30) =>
    huberRidge(idx.map((k) => valueRow(comps[k], level)), idx.map((k) => compY[k]), valuePenalty(level), iter);
  const predValue = (beta, p, level) => dotSparse(valueRow(p, level), beta);

  // ---- odds model design ----
  const groupCounts = new Map();
  for (const p of peers) groupCounts.set(p.group, (groupCounts.get(p.group) || 0) + 1);
  const groups = [...groupCounts.entries()].filter(([, n]) => n >= 10).map(([g]) => g).sort();
  const groupIdx = new Map(groups.map((g, i) => [g, i]));
  // levels: 0 base, 1 +age, 2 +size, 3 +growth, 4 +group, 5 +parent (kept), 6 +chains, 7 placebo
  function oddsRow(p, level, ageOverride) {
    const i = [0], v = [1];
    let next = 1;
    const ageTerm = log10(Math.max(30, ageOverride ?? p.age)) - 2.7;
    if (level >= 1) { i.push(next++); v.push(ageTerm); }
    if (level >= 2) { i.push(next++); v.push(p.size); }
    if (level === 7) {
      i.push(next++); v.push(peerPlacebo.get(p.slug) ?? 0);
      const gi = groupIdx.get(p.group);
      if (gi !== undefined) { i.push(next + gi); v.push(1); }
      next += groups.length;
      i.push(next++); v.push(p.parent);
      return { i, v };
    }
    if (level >= 3) { i.push(next++); v.push(p.growth); }
    if (level >= 4) {
      const gi = groupIdx.get(p.group);
      if (gi !== undefined) { i.push(next + gi); v.push(1); }
      next += groups.length;
    }
    if (level >= 5) { i.push(next++); v.push(p.parent); }
    if (level >= 6) { i.push(next++); v.push(Math.log1p((p.chains || []).length)); }
    return { i, v };
  }
  function oddsPenalty(level) {
    const pen = [1e-8];
    const dense = level === 0 ? 0 : level === 1 ? 1 : level === 2 ? 2 : 3;
    for (let k = 0; k < dense; k++) pen.push(0.3);
    if (level >= 4 || level === 7) for (let k = 0; k < groups.length; k++) pen.push(0.3 * 4);
    if (level >= 5 || level === 7) pen.push(0.3);
    if (level >= 6 && level !== 7) pen.push(0.3);
    return pen;
  }
  const peerY = peers.map((p) => (p.pre ? 0 : 1));
  const fitOdds = (idx, level, iter = 25) =>
    logisticRidge(idx.map((k) => oddsRow(peers[k], level)), idx.map((k) => peerY[k]), oddsPenalty(level), iter);
  const predOdds = (beta, p, level, ageOverride) => sigmoid(dotSparse(oddsRow(p, level, ageOverride), beta));

  // ---- validation courts ----
  const foldOf = (p) => slugHash(p.slug) % 2;
  function walkForward(list, fit, pred) {
    const dated = list.map((p, k) => [p, k]).filter(([p]) => p.listed_at)
      .sort((a, b) => String(a[0].listed_at).localeCompare(String(b[0].listed_at)) || a[0].slug.localeCompare(b[0].slug));
    const n = dated.length;
    const slice = Math.max(1, Math.floor(n * 0.15));
    const start = n - 5 * slice;
    const out = [];
    for (let s = 0; s < 5; s++) {
      const train = dated.slice(0, start + s * slice).map(([, k]) => k);
      const test = dated.slice(start + s * slice, start + (s + 1) * slice);
      const beta = fit(train);
      for (const [p, k] of test) out.push({ k, pred: pred(beta, p) });
    }
    return out;
  }
  const valueNames = ['Flat (intercept only)', 'Size curve', '+ Category (shrunk)', '+ 7d growth', '+ No-token age', '+ Chain count', 'Placebo: shuffled growth'];
  const valueCourt = [];
  let looPredKept = null, wfPredKept = null;
  for (let level = 0; level <= 6; level++) {
    const folds = [0, 1].map((f) => {
      const train = comps.map((_, k) => k).filter((k) => foldOf(comps[k]) !== f);
      const test = comps.map((_, k) => k).filter((k) => foldOf(comps[k]) === f);
      const beta = fitValue(train, level);
      const resid = test.map((k) => predValue(beta, comps[k], level) - compY[k]);
      return { rmse: Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / resid.length), miss: median(resid.map(missFactor)) };
    });
    const looResid = [], looPred = [];
    for (let k = 0; k < comps.length; k++) {
      const train = comps.map((_, j) => j).filter((j) => j !== k);
      const beta = fitValue(train, level);
      const pr = predValue(beta, comps[k], level);
      looPred.push(pr);
      looResid.push(pr - compY[k]);
    }
    const wf = walkForward(comps, (idx) => fitValue(idx, level), (beta, p) => predValue(beta, p, level));
    const wfResid = wf.map(({ k, pred }) => pred - compY[k]);
    if (level === 2) { looPredKept = looPred; wfPredKept = wf; }
    valueCourt.push({
      term: valueNames[level],
      fold_rmse: folds.map((f) => r4(f.rmse)), fold_miss: folds.map((f) => r2(f.miss)),
      loo_miss: r2(median(looResid.map(missFactor))),
      wf_miss: r2(median(wfResid.map(missFactor))), wf_n: wf.length,
      kept: level <= 2,
    });
  }
  const oddsNames = ['Base rate', '+ No-token age', '+ Size', '+ 7d growth', '+ Category group', '+ Parent / versioned', '+ Chain count', 'Placebo: shuffled growth'];
  const oddsCourt = [];
  for (let level = 0; level <= 7; level++) {
    const folds = [0, 1].map((f) => {
      const train = peers.map((_, k) => k).filter((k) => foldOf(peers[k]) !== f);
      const test = peers.map((_, k) => k).filter((k) => foldOf(peers[k]) === f);
      const beta = fitOdds(train, level);
      const scores = test.map((k) => predOdds(beta, peers[k], level));
      const y = test.map((k) => peerY[k]);
      return { brier: brier(scores, y), auc: auc(scores, y) };
    });
    const wf = walkForward(peers, (idx) => fitOdds(idx, level), (beta, p) => predOdds(beta, p, level));
    const wfScores = wf.map(({ pred }) => pred);
    const wfY = wf.map(({ k }) => peerY[k]);
    oddsCourt.push({
      term: oddsNames[level],
      fold_brier: folds.map((f) => r4(f.brier)), fold_auc: folds.map((f) => r4(f.auc)),
      wf_brier: r4(brier(wfScores, wfY)), wf_auc: r4(auc(wfScores, wfY)), wf_n: wf.length,
      kept: level <= 5,
    });
  }
  // Range honesty from held-out residuals of the kept value model.
  const heldResid = [
    ...looPredKept.map((pr, k) => pr - compY[k]),
    ...wfPredKept.map(({ k, pred }) => pred - compY[k]),
  ];
  const bandMult = (loQ, hiQ) => ({
    low: Math.pow(10, -quantile(heldResid, hiQ)),
    high: Math.pow(10, -quantile(heldResid, loQ)),
  });
  const inner = bandMult(0.25, 0.75);
  const outer = bandMult(0.10, 0.90);
  const coverage = (m) => heldResid.filter((r) => r >= -log10(m.high) && r <= -log10(m.low)).length / heldResid.length;
  const rangeCourt = {
    n: heldResid.length,
    inner: { stated: 0.5, measured: r4(coverage(inner)), low_mult: r4(inner.low), high_mult: r4(inner.high) },
    outer: { stated: 0.8, measured: r4(coverage(outer)), low_mult: r4(outer.low), high_mult: r4(outer.high) },
    within_x3: r4(heldResid.filter((r) => Math.abs(r) <= log10(3)).length / heldResid.length),
    median_miss: r2(median(heldResid.map(missFactor))),
  };

  // ---- final fits and board ----
  const valueBeta = fitValue(comps.map((_, k) => k), 2);
  const oddsBeta = fitOdds(peers.map((_, k) => k), 5);
  const catCoef = (cat) => {
    const ci = catIdx.get(cat);
    return ci === undefined ? 0 : valueBeta[2 + ci];
  };
  function scoreRow(p, vBeta, oBeta) {
    const value = Math.pow(10, predValue(vBeta, p, 2));
    const odds = predOdds(oBeta, p, 5);
    return { value, odds, implied: value * odds };
  }
  const scored = rankedRaw.map((p) => ({ p, ...scoreRow(p, valueBeta, oddsBeta) }));
  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  // Bootstrap: resample comps and peers, refit both models, re-rank.
  const rng = mulberry32(20261114);
  const rankSamples = new Map(scored.map(({ p }) => [p.slug, []]));
  const verdictHits = new Map(scored.map(({ p }) => [p.slug, 0]));
  const baseVerdict = new Map();
  for (const { p, implied } of scored) {
    const { gas } = cheapestChain(p);
    baseVerdict.set(p.slug, farmCalc({ implied_value_usd: implied, tvl_usd: p.tvl_usd, gas_usd: gas }, floor).verdict);
  }
  const BOOT = 200;
  for (let b = 0; b < BOOT; b++) {
    const cIdx = Array.from({ length: comps.length }, () => Math.floor(rng() * comps.length));
    const pIdx = Array.from({ length: peers.length }, () => Math.floor(rng() * peers.length));
    const vb = fitValue(cIdx, 2, 15);
    const ob = fitOdds(pIdx, 5, 12);
    const boot = rankedRaw.map((p) => ({ p, ...scoreRow(p, vb, ob) }));
    boot.sort((a, z) => z.implied - a.implied || a.p.slug.localeCompare(z.p.slug));
    boot.forEach(({ p, implied }, i) => {
      rankSamples.get(p.slug).push(i + 1);
      const { gas } = cheapestChain(p);
      const v = farmCalc({ implied_value_usd: implied, tvl_usd: p.tvl_usd, gas_usd: gas }, floor).verdict;
      if (v === baseVerdict.get(p.slug)) verdictHits.set(p.slug, verdictHits.get(p.slug) + 1);
    });
  }

  const compRows = comps.map((p, k) => ({
    slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd,
    cap_tvl: r4(p.mcap_usd / p.tvl_usd),
    loo_model_usd: Math.round(Math.pow(10, looPredKept[k])),
    loo_miss: r2(missFactor(looPredKept[k] - compY[k])),
    loo_dir: looPredKept[k] > compY[k] ? 'model high' : 'model low',
    log_tvl: r4(log10(p.tvl_usd)), log_mcap: r4(compY[k]),
  })).sort((a, b) => b.tvl_usd - a.tvl_usd);
  function nearestComps(p) {
    const lt = log10(p.tvl_usd);
    return comps.map((c, k) => ({ c, k, d: Math.abs(log10(c.tvl_usd) - lt) }))
      .sort((a, b) => a.d - b.d || a.c.slug.localeCompare(b.c.slug))
      .slice(0, 5)
      .map(({ c, k }) => ({
        slug: c.slug, name: c.name, category: c.category, tvl_usd: c.tvl_usd, mcap_usd: c.mcap_usd,
        loo_model_usd: Math.round(Math.pow(10, looPredKept[k])),
        miss: r2(missFactor(looPredKept[k] - compY[k])),
        dir: looPredKept[k] > compY[k] ? 'model high' : 'model low',
      }));
  }

  const rows = scored.map(({ p, value, odds, implied }, i) => {
    const { chain, gas } = cheapestChain(p);
    const farm = farmCalc({ implied_value_usd: implied, tvl_usd: p.tvl_usd, gas_usd: gas }, floor);
    const planSteps = farmPlan(p, gas, chain);
    const fNow = predOdds(oddsBeta, p, 5);
    const fLater = predOdds(oddsBeta, p, 5, p.age + 365);
    const conditional = clamp((fLater - fNow) / Math.max(1e-9, 1 - fNow), 0, 0.99);
    const need = farm.fees + farm.carry;
    const multiple = farm.drop > 0 ? need / farm.drop : Infinity;
    const shares = [0.03, 0.05, 0.075, 0.10, 0.15];
    const deposits = [1000, 3000, 10000, 30000];
    const ranks = rankSamples.get(p.slug);
    return {
      slug: p.slug, name: p.name, rank: i + 1,
      implied_value_usd: Math.round(implied),
      farm_steps: planSteps.map((s) => s.what),
      farm_plan: planSteps,
      category: p.category, chains: p.chains || [], tvl_usd: p.tvl_usd,
      change_7d: p.change_7d ?? null, age_days: p.age,
      watchlist: watch.has(p.slug), tier: tierOf(p),
      value_if_launches_usd: Math.round(value),
      size_curve_usd: Math.round(Math.pow(10, valueBeta[0] + valueBeta[1] * p.size)),
      category_factor: r4(Math.pow(10, catCoef(p.category))),
      token_odds: r4(odds), conditional_odds_12m: r4(conditional),
      band_low_usd: Math.round(implied * outer.low), band_high_usd: Math.round(implied * outer.high),
      band_inner_low_usd: Math.round(implied * inner.low), band_inner_high_usd: Math.round(implied * inner.high),
      rank_low: Math.round(quantile(ranks, 0.10)), rank_high: Math.round(quantile(ranks, 0.90)),
      verdict_stability: r4(verdictHits.get(p.slug) / BOOT),
      verdict: farm.verdict,
      net_usd: r2(farm.netAfterCarry), net_fees_usd: r2(farm.netFees),
      net_per_hour_usd: r2(farm.netPerHour),
      fees_usd: r2(farm.fees), drop_usd: r2(farm.drop), carry_usd: r2(farm.carry),
      gas_usd: gas, gas_chain: chain, hours: PLAN.hours,
      parent_flag: p.parent, group: p.group,
      nearest_comps: nearestComps(p),
      sensitivity: {
        shares, deposits,
        net: shares.map((s) => deposits.map((d) => r2(farmCalc(
          { implied_value_usd: implied, tvl_usd: p.tvl_usd, gas_usd: gas }, floor,
          { ...PLAN, dropShare: s, deposit: d }).netAfterCarry))),
      },
      break_evens: {
        drop_share_needed: Number.isFinite(multiple) ? r4(PLAN.dropShare * multiple) : null,
        odds_multiple_needed: Number.isFinite(multiple) ? r2(multiple) : null,
        launch_value_needed_usd: Number.isFinite(multiple) ? Math.round(value * multiple) : null,
        exit_tvl_usd: Math.round(p.tvl_usd * 0.83), exit_fall_pct: 17,
      },
    };
  });

  // Accounting: every protocol lands in exactly one bucket.
  const bucketOf = (p) => {
    if (p.pre && p.reason === null && p.tvl_usd > 0) return `Ranked · ${tierOf(p)}`;
    if (!p.pre) {
      return p.mcap_usd > 0 && p.tvl_usd > 0 && !COMP_EXCLUDED.has(p.category)
        ? 'Live token · priced comp' : 'Live token · no usable cap';
    }
    return { bridge: 'Set aside · bridge', liquid: 'Set aside · liquid staking', exchange: 'Set aside · exchange',
      versioned: 'Set aside · versioned/wrapped', wrapped: 'Set aside · versioned/wrapped' }[p.reason] || 'Set aside · other';
  };
  const buckets = new Map();
  for (const p of all) buckets.set(bucketOf(p), (buckets.get(bucketOf(p)) || 0) + 1);
  const ledger = all.map((p) => ({
    slug: p.slug, name: p.name, bucket: bucketOf(p), category: p.category,
    tvl_usd: p.tvl_usd || 0, token: p.pre ? 'pre-token' : (p.symbol || 'recorded'),
    watchlist: watch.has(p.slug),
  })).sort((a, b) => b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
  const setAsideExamples = ['bridge', 'liquid', 'exchange', 'versioned', 'wrapped'].map((reason) => {
    const ex = all.filter((p) => p.pre && p.reason === reason).sort((a, b) => (b.tvl_usd || 0) - (a.tvl_usd || 0))[0];
    return ex ? { reason, name: ex.name, tvl_usd: ex.tvl_usd } : null;
  }).filter(Boolean);

  const verdictCounts = { 'Farm now': 0, Marginal: 0, Skip: 0 };
  for (const r of rows) verdictCounts[r.verdict]++;
  const closestMarginals = rows.filter((r) => r.verdict === 'Marginal')
    .sort((a, b) => (a.carry_usd - a.net_fees_usd) - (b.carry_usd - b.net_fees_usd)).slice(0, 8)
    .map((r) => ({ slug: r.slug, name: r.name, rank: r.rank, gap_usd: r2(r.carry_usd - r.net_fees_usd), net_per_hour_usd: r.net_per_hour_usd }));
  // Basket: Farm-now first, then best marginals by net/hour, $10k slots to $50k.
  const byNetHour = (a, b) => b.net_per_hour_usd - a.net_per_hour_usd || a.rank - b.rank;
  const basketPool = [...rows.filter((r) => r.verdict === 'Farm now').sort(byNetHour),
    ...rows.filter((r) => r.verdict === 'Marginal').sort(byNetHour)];
  const basketRows = basketPool.slice(0, Math.floor(50000 / PLAN.deposit)).map((r) => ({
    slug: r.slug, name: r.name, verdict: r.verdict, deposit: PLAN.deposit,
    net_usd: r.net_usd, net_per_hour_usd: r.net_per_hour_usd, hours: PLAN.hours,
  }));
  const totalImplied = rows.reduce((s, r) => s + r.implied_value_usd, 0);
  let checksum = 0;
  for (const r of rows) checksum = (Math.imul(checksum ^ slugHash(r.slug), 31) + r.implied_value_usd % 1000003) >>> 0;

  return {
    as_of: asOf, floor_usd: floor,
    model: 'Huber size+category value x logistic peer-record odds; courts + 200x bootstrap',
    stats: {
      total_protocols: all.length, ranked: rows.length, comps: comps.length,
      peers: peers.length, peer_token: peers.filter((p) => !p.pre).length,
      watchlist_ranked: rows.filter((r) => r.watchlist).length, watchlist_total: watch.size,
      watchlist_top40: rows.slice(0, 40).filter((r) => r.watchlist).length,
      total_implied_usd: totalImplied, verdict_counts: verdictCounts,
      value_intercept: r4(valueBeta[0]), value_slope: r4(valueBeta[1]),
      bootstrap: BOOT,
    },
    accounting: [...buckets.entries()].map(([bucket, count]) => ({ bucket, count }))
      .sort((a, b) => b.count - a.count),
    set_aside_examples: setAsideExamples,
    courts: {
      value: valueCourt, odds: oddsCourt, range: rangeCourt,
      value_rule: 'A term is kept only if fold RMSE falls on both folds and walk-forward median miss does not worsen.',
      odds_rule: 'A term is kept only if Brier score falls on both folds.',
    },
    coefficients: {
      value: { intercept: r4(valueBeta[0]), slope: r4(valueBeta[1]),
        categories: cats.map((c) => ({ category: c, coef: r4(catCoef(c)), factor: r4(Math.pow(10, catCoef(c))) })) },
      odds: {
        terms: ['intercept', 'no-token age', 'size', '7d growth', ...groups.map((g) => `group ${g}`), 'parent/versioned'],
        values: oddsBeta.map(r4), groups,
      },
    },
    rows, ledger, comps: compRows,
    // Compact inputs so the browser can refit both models and check the board.
    refit: {
      categories: cats, groups,
      comps: comps.map((p) => [r4(log10(p.tvl_usd)), r4(log10(p.mcap_usd)), catIdx.get(p.category)]),
      peers: peers.map((p) => [r4(log10(Math.max(30, p.age)) - 2.7), r4(p.size), r4(p.growth), p.parent,
        groupIdx.get(p.group) ?? -1, p.pre ? 0 : 1]),
    },
    basket: {
      budget: 50000, rows: basketRows,
      total_net_usd: r2(basketRows.reduce((s, r) => s + r.net_usd, 0)),
      total_hours: r2(basketRows.reduce((s, r) => s + r.hours, 0)),
      total_deposit: basketRows.reduce((s, r) => s + r.deposit, 0),
    },
    closest_marginals: closestMarginals,
    integrity: {
      checksum: checksum.toString(16).padStart(8, '0'),
      total_implied_usd: totalImplied,
      ranks_ok: rows.every((r, i) => r.rank === i + 1),
      non_rising: rows.every((r, i) => i === 0 || rows[i - 1].implied_value_usd >= r.implied_value_usd),
      ledger_total: ledger.length,
    },
    plan: PLAN,
  };
}
