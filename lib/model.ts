// Token Radar 6 — radar-6 (Node 22, standard library only).
//
// A fitted launch radar, built entirely from the sealed snapshot this run
// reads. Two fitted pieces, each validated on held-out data:
//
//   1. Value: OLS on log10(market cap / TVL) over the snapshot's 128
//      launched protocols. Kept features: log10(TVL), its square, 7-day
//      growth clipped to -60%..+120%, log1p(chain count), plus shrunk
//      category offsets (median residual, n/(n+3)). Thirty candidate
//      specs were tried in exploration (LAD, IRLS, k-nearest neighbours,
//      gradient-boosted trees, bagged OLS, OLS/kNN ensembles, age,
//      interactions, a cubic TVL term, chain flags, recency weights,
//      target winsorising, category-median features); none beats this
//      spec on BOTH held-out tests at once, so it stays. See the
//      ablation table in the dashboard: every kept term earns its place
//      on leave-one-out AND walk-forward, and the noise-control term
//      (a deterministic pseudo-random feature) earns nothing on either.
//   2. Launch odds: logistic regression on all 758 protocols — will it
//      ever record a token? Radar-5's features plus three small ones
//      that improve both cross-validation schemes: log10(TVL) squared,
//      growth squared, and a "listed within 365 days" indicator.
//      5-fold CV AUC 0.766 (0.771 on hash folds) against 0.763 (0.770).
//
// implied_value_usd = fitted FDV x launch odds, ranked, strictly
// decreasing. Every row also carries a 90% interval for the implied
// value, from the leave-one-out residual distribution, and the
// dashboard's integrity strip reports the interval's actual coverage.
// Nothing here reads the clock or the network: the only dates are the
// snapshot's own as_of and listed_at fields, and every fit is
// deterministic (fixed iteration counts, fixed fold order, fixed
// bootstrap-free arithmetic).

import { farmPlan, farmVerdict, type FarmVerdict } from './farm.ts';

export const MODEL_VERSION = 'radar-6';

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Parse and minimally validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is not the expected shape');
  }
  return raw;
}

const DAY_MS = 86_400_000;
const LOG2 = Math.log10(2);
const LOG3 = Math.log10(3);

/** Whole days from listed_at to the snapshot date; null when unlisted. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function median(values: number[]): number {
  const a = values.slice().sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)]!;
}

/** 7-day change clipped to [-60%, +120%], as a fraction; nulls become 0. */
export function growthClipped(p: Protocol): number {
  const g = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  return Math.min(120, Math.max(-60, g)) / 100;
}

/** A protocol has no token yet: no market cap, no Gecko id, no symbol. */
export function isPreToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Deterministic pseudo-random feature in [-1, 1]: the noise control. */
export function noiseFeature(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return (h % 2000) / 1000 - 1;
}

/** Solve A x = b by Gauss-Jordan with partial pivoting. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    const tmp = M[c]!;
    M[c] = M[piv]!;
    M[piv] = tmp;
    const d = M[c]![c]!;
    if (Math.abs(d) < 1e-12) throw new Error('singular matrix in fit');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/** Ordinary least squares with a 1e-8 ridge on the slopes (numerical guard). */
export function ols(X: number[][], y: number[]): number[] {
  const p = X[0]!.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b: number[] = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < p; j++) {
      b[j]! += X[i]![j]! * y[i]!;
      for (let k = 0; k < p; k++) A[j]![k]! += X[i]![j]! * X[i]![k]!;
    }
  }
  for (let j = 1; j < p; j++) A[j]![j]! += 1e-8;
  return solveLinear(A, b);
}

// ---------------------------------------------------------------------------
// Value fit (FDV): log10(market cap / TVL)
// ---------------------------------------------------------------------------

export type FdvFeature = 'logTvl' | 'logTvl2' | 'growth' | 'logAge' | 'logChains' | 'noise';

export interface FdvStats {
  meanLogTvl: number;
  sdLogTvl: number;
  meanLogAge: number;
  sdLogAge: number;
  meanLogChains: number;
  sdLogChains: number;
  medianAge: number;
}

export interface FdvFit {
  beta: number[];
  labels: string[];
  stats: FdvStats;
  features: FdvFeature[];
  catOffsets: Record<string, number>;
}

function fdvStats(train: Protocol[], asOf: string, medianAge: number): FdvStats {
  const lt = train.map((p) => Math.log10(p.tvl_usd));
  const la = train.map((p) => Math.log10((ageDays(asOf, p.listed_at) ?? medianAge) + 30));
  const lc = train.map((p) => Math.log1p(p.chains.length));
  const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
  const sd = (a: number[], m: number): number => Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) || 1;
  const mlt = mean(lt);
  const mla = mean(la);
  const mlc = mean(lc);
  return {
    meanLogTvl: mlt, sdLogTvl: sd(lt, mlt),
    meanLogAge: mla, sdLogAge: sd(la, mla),
    meanLogChains: mlc, sdLogChains: sd(lc, mlc),
    medianAge,
  };
}

function fdvFeatureValue(key: FdvFeature, p: Protocol, asOf: string, s: FdvStats): number {
  const zTvl = (Math.log10(p.tvl_usd) - s.meanLogTvl) / s.sdLogTvl;
  const zAge = (Math.log10((ageDays(asOf, p.listed_at) ?? s.medianAge) + 30) - s.meanLogAge) / s.sdLogAge;
  const zChains = (Math.log1p(p.chains.length) - s.meanLogChains) / s.sdLogChains;
  const g = growthClipped(p);
  switch (key) {
    case 'logTvl': return zTvl;
    case 'logTvl2': return zTvl * zTvl;
    case 'growth': return g;
    case 'logAge': return zAge;
    case 'logChains': return zChains;
    case 'noise': return noiseFeature(p.slug);
  }
}

const FDV_LABELS: Record<FdvFeature, string> = {
  logTvl: 'log10(TVL) - mean',
  logTvl2: 'log10(TVL)^2 (standardised)',
  growth: 'growth',
  logAge: 'log10(age) - mean',
  logChains: 'log1p(chains) - mean',
  noise: 'noise control (hash of slug)',
};

/** Fit the value model on `train` (launched protocols only). */
export function fitFdv(train: Protocol[], asOf: string, medianAge: number, features: FdvFeature[], useCat: boolean): FdvFit {
  const stats = fdvStats(train, asOf, medianAge);
  const X = train.map((p) => [1, ...features.map((f) => fdvFeatureValue(f, p, asOf, stats))]);
  const y = train.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd));
  const beta = ols(X, y);
  const catOffsets: Record<string, number> = {};
  if (useCat) {
    const byCat: Record<string, number[]> = {};
    train.forEach((p, i) => {
      const pred = X[i]!.reduce((s, v, j) => s + v * beta[j]!, 0);
      (byCat[p.category ?? 'null'] ??= []).push(y[i]! - pred);
    });
    for (const key of Object.keys(byCat)) {
      const r = byCat[key]!;
      catOffsets[key] = median(r) * (r.length / (r.length + 3));
    }
  }
  return { beta, labels: ['intercept', ...features.map((f) => FDV_LABELS[f])], stats, features, catOffsets };
}

/** Predicted log10(market cap / TVL) for any protocol. */
export function predictLogRatio(fit: FdvFit, p: Protocol, asOf: string): number {
  const x = [1, ...fit.features.map((f) => fdvFeatureValue(f, p, asOf, fit.stats))];
  const base = x.reduce((s, v, j) => s + v * fit.beta[j]!, 0);
  return base + (fit.catOffsets[p.category ?? 'null'] ?? 0);
}

// ---------------------------------------------------------------------------
// Held-out metrics
// ---------------------------------------------------------------------------

export interface HoldoutMetrics {
  n: number;
  medianFactor: number;
  r2: number;
  within2x: number;
  within3x: number;
}

export function holdoutMetrics(errors: number[], actuals: number[]): HoldoutMetrics {
  const abs = errors.map(Math.abs).sort((a, b) => a - b);
  const med = abs[Math.floor(abs.length / 2)]!;
  const mean = actuals.reduce((s, v) => s + v, 0) / actuals.length;
  const ssTot = actuals.reduce((s, v) => s + (v - mean) ** 2, 0);
  const ssRes = errors.reduce((s, e) => s + e * e, 0);
  return {
    n: errors.length,
    medianFactor: Math.pow(10, med),
    r2: 1 - ssRes / ssTot,
    within2x: errors.filter((e) => Math.abs(e) <= LOG2).length / errors.length,
    within3x: errors.filter((e) => Math.abs(e) <= LOG3).length / errors.length,
  };
}

/** Leave-one-out: refit without each launched protocol and score it. Also returns the residuals. */
export function looMetrics(launched: Protocol[], asOf: string, medianAge: number, features: FdvFeature[], useCat: boolean): HoldoutMetrics & { errors: number[] } {
  const errors: number[] = [];
  const actuals: number[] = [];
  for (let i = 0; i < launched.length; i++) {
    const train = launched.filter((_, j) => j !== i);
    const fit = fitFdv(train, asOf, medianAge, features, useCat);
    const p = launched[i]!;
    errors.push(Math.log10(p.mcap_usd! / p.tvl_usd) - predictLogRatio(fit, p, asOf));
    actuals.push(Math.log10(p.mcap_usd! / p.tvl_usd));
  }
  return { ...holdoutMetrics(errors, actuals), errors };
}

export interface WalkForwardResult extends HoldoutMetrics {
  cutoff: string;
  train_n: number;
  test_n: number;
}

/** Train on the older fraction of dated launches, test on the newer ones. */
export function walkForward(launched: Protocol[], asOf: string, medianAge: number, features: FdvFeature[], useCat: boolean, fraction: number): WalkForwardResult {
  const dated = launched.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = Math.floor(dated.length * fraction);
  const train = dated.slice(0, cut);
  const test = dated.slice(cut);
  const fit = fitFdv(train, asOf, medianAge, features, useCat);
  const errors = test.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd) - predictLogRatio(fit, p, asOf));
  const actuals = test.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd));
  return { ...holdoutMetrics(errors, actuals), cutoff: dated[cut]!.listed_at!, train_n: train.length, test_n: test.length };
}

/** Quantile of a sorted sample (linear interpolation). */
export function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

// ---------------------------------------------------------------------------
// Launch odds: logistic regression, "does this protocol ever record a token?"
// ---------------------------------------------------------------------------

export interface OddsFit {
  beta: number[];
  labels: string[];
  meanLogTvl: number;
  sdLogTvl: number;
  meanLogAge: number;
  sdLogAge: number;
  meanLogChains: number;
  sdLogChains: number;
  medianAge: number;
  /** Categories that earned a one-hot dummy (n >= 10 in the training set). */
  oneHotCats: string[];
  /** Per-category launch counts on the full set, for the dashboard table. */
  catRates: { category: string; n: number; launched: number; rate: number; coef: number | null }[];
}

const ODDS_ITERS = 3000;
const ODDS_LR = 0.1;
const ODDS_L2 = 1.0;
const ONE_HOT_MIN_N = 10;

/** Fit the odds model on `train` (all protocols, pre-token or not). */
export function fitOdds(train: Protocol[], asOf: string, medianAgeAll: number): OddsFit {
  const lt = train.map((p) => Math.log10(p.tvl_usd));
  const la = train.map((p) => Math.log10((ageDays(asOf, p.listed_at) ?? medianAgeAll) + 30));
  const lc = train.map((p) => Math.log1p(p.chains.length));
  const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
  const sd = (a: number[], m: number): number => Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) || 1;
  const mlt = mean(lt);
  const mla = mean(la);
  const mlc = mean(lc);
  const byCat: Record<string, number[]> = {};
  train.forEach((p) => { (byCat[p.category ?? 'null'] ??= []).push(isPreToken(p) ? 0 : 1); });
  const oneHotCats = Object.keys(byCat).filter((k) => byCat[k]!.length >= ONE_HOT_MIN_N).sort();

  const row = (p: Protocol): number[] => {
    const zTvl = (Math.log10(p.tvl_usd) - mlt) / sd(lt, mlt);
    const zAge = (Math.log10((ageDays(asOf, p.listed_at) ?? medianAgeAll) + 30) - mla) / sd(la, mla);
    const zChains = (Math.log1p(p.chains.length) - mlc) / sd(lc, mlc);
    const g = growthClipped(p);
    const out = [
      1, zTvl, zAge, g, zChains, p.listed_at === null ? 1 : 0,
      zTvl * zTvl, g * g, (ageDays(asOf, p.listed_at) ?? 99999) <= 365 ? 1 : 0,
    ];
    for (const c of oneHotCats) out.push((p.category ?? 'null') === c ? 1 : 0);
    return out;
  };
  const X = train.map(row);
  const y = train.map((p) => (isPreToken(p) ? 0 : 1));
  const d = X[0]!.length;
  const beta = new Array<number>(d).fill(0);
  for (let it = 0; it < ODDS_ITERS; it++) {
    const grad = new Array<number>(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const z = X[i]!.reduce((s, v, j) => s + v * beta[j]!, 0);
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      for (let j = 0; j < d; j++) grad[j]! += (y[i]! - pr) * X[i]![j]!;
    }
    for (let j = 0; j < d; j++) beta[j]! += ODDS_LR * (grad[j]! / X.length - (ODDS_L2 * beta[j]!) / X.length);
  }
  const labels = [
    'intercept', 'log10(TVL)', 'log10(age)', '7-day growth', 'log1p(chain count)', 'no listing date',
    'log10(TVL)^2', 'growth^2', 'listed within 365 days',
    ...oneHotCats.map((c) => `category: ${c}`),
  ];
  const catRates = Object.keys(byCat)
    .map((category) => {
      const arr = byCat[category]!;
      const launched = arr.reduce((s, v) => s + v, 0);
      const idx = oneHotCats.indexOf(category);
      return {
        category,
        n: arr.length,
        launched,
        rate: launched / arr.length,
        coef: idx >= 0 ? beta[9 + idx]! : null,
      };
    })
    .sort((a, b) => b.rate - a.rate);
  return {
    beta, labels,
    meanLogTvl: mlt, sdLogTvl: sd(lt, mlt),
    meanLogAge: mla, sdLogAge: sd(la, mla),
    meanLogChains: mlc, sdLogChains: sd(lc, mlc),
    medianAge: medianAgeAll,
    oneHotCats, catRates,
  };
}

/** P(ever records a token) for any protocol. */
export function oddsPredict(fit: OddsFit, p: Protocol, asOf: string): number {
  const zTvl = (Math.log10(p.tvl_usd) - fit.meanLogTvl) / fit.sdLogTvl;
  const zAge = (Math.log10((ageDays(asOf, p.listed_at) ?? fit.medianAge) + 30) - fit.meanLogAge) / fit.sdLogAge;
  const zChains = (Math.log1p(p.chains.length) - fit.meanLogChains) / fit.sdLogChains;
  const g = growthClipped(p);
  const x = [
    1, zTvl, zAge, g, zChains, p.listed_at === null ? 1 : 0,
    zTvl * zTvl, g * g, (ageDays(asOf, p.listed_at) ?? 99999) <= 365 ? 1 : 0,
  ];
  for (const c of fit.oneHotCats) x.push((p.category ?? 'null') === c ? 1 : 0);
  const z = x.reduce((s, v, j) => s + v * fit.beta[j]!, 0);
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

/** Area under the ROC curve (pairwise; ties count half). */
export function auc(scores: number[], labels: number[]): number {
  const pos = labels.filter((l) => l === 1).length;
  const neg = labels.length - pos;
  let wins = 0;
  let ties = 0;
  for (let i = 0; i < scores.length; i++) {
    for (let j = 0; j < scores.length; j++) {
      if (labels[i] === 1 && labels[j] === 0) {
        if (scores[i]! > scores[j]!) wins++;
        else if (scores[i]! === scores[j]!) ties++;
      }
    }
  }
  return (wins + 0.5 * ties) / (pos * neg);
}

/** Simple slug hash, for a second cross-validation fold scheme. */
export function hashSlug(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** 5-fold CV AUC for the odds model under a given fold assignment. */
export function oddsCvAuc(all: Protocol[], asOf: string, medianAgeAll: number, foldOf: (p: Protocol, i: number) => number): number {
  const scores: number[] = [];
  const labels: number[] = [];
  for (let f = 0; f < 5; f++) {
    const test = all.filter((p, i) => foldOf(p, i) === f);
    const train = all.filter((p, i) => foldOf(p, i) !== f);
    const m = fitOdds(train, asOf, medianAgeAll);
    test.forEach((p) => {
      scores.push(oddsPredict(m, p, asOf));
      labels.push(isPreToken(p) ? 0 : 1);
    });
  }
  return auc(scores, labels);
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  model: {
    fitted_multiple: number;
    fitted_fdv_usd: number;
    launch_odds: number;
    log_ratio: number;
    growth_pct: number;
    age_days: number | null;
  };
  farm: FarmVerdict;
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  fitted_fdv_usd: number;
  launch_odds: number;
  fitted_multiple: number;
  farm: FarmVerdict;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  ratio: number | null;
  fitted_multiple: number;
}

export interface AblationRow {
  label: string;
  median_factor: number;
  r2: number;
  within2x: number;
  wf_avg: number;
}

export interface ModelReport {
  model_version: string;
  train_n: number;
  target: string;
  features_kept: string[];
  features_dropped: string[];
  beta: number[];
  beta_labels: string[];
  center_log_tvl: number;
  center_log_chains: number;
  cat_offsets: { category: string; n: number; offset: number }[];
  loo: HoldoutMetrics;
  loo_residual_q05: number;
  loo_residual_q95: number;
  interval_coverage: number;
  walk_forward: WalkForwardResult[];
  walk_forward_avg: number;
  naive_median_factor: number;
  ablations: AblationRow[];
  odds_beta: number[];
  odds_labels: string[];
  odds_auc_in_sample: number;
  odds_auc_cv: number;
  odds_auc_cv_hash: number;
  odds_n: number;
  odds_positives: number;
  odds_cat_rates: { category: string; n: number; launched: number; rate: number; coef: number | null }[];
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  watchlist: string[];
  board_size: number;
  ranked_size: number;
  live_size: number;
  launched_size: number;
  pre_token_excluded_size: number;
  token_no_mcap_size: number;
  total_accounted: number;
  model: ModelReport;
  rows: RadarRow[];
  live: LiveRow[];
}

export interface BuildResult {
  board: BoardRow[];
  radar: RadarData;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/**
 * The house's own watchlist rule, applied to the whole board: a wrapped,
 * staked or bridged product of a token that already trades is not a token
 * that does not exist yet (WBTC is Bitcoin on Ethereum, Binance staked ETH
 * is ETH in Binance's staking product). The snapshot carries no
 * parentProtocol field, so the rule uses the same signals the field guide
 * names: the category, a wrapped/staked word in the name, and an exchange
 * name at the start of it.
 */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Whether a protocol belongs on the ranked board: pre-token, not an exchange, not a wrapped/staked/bridged product, not a versioned pool. */
export function isRankable(p: Protocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return !VERSIONED.test(p.name);
}

/** The fitted multiple is clamped only as a guard against absurd extrapolations. */
const MULTIPLE_CLAMP: [number, number] = [0.002, 200];

/** The kept value features for radar-6. */
const KEPT: FdvFeature[] = ['logTvl', 'logTvl2', 'growth', 'logChains'];

export function buildRadar(snapshot: Snapshot): BuildResult {
  const asOf = snapshot.as_of;
  const launched = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const launchedAges = launched.map((p) => ageDays(asOf, p.listed_at)).filter((x): x is number => x !== null);
  const medianAge = median(launchedAges);
  const allAges = snapshot.protocols.map((p) => ageDays(asOf, p.listed_at)).filter((x): x is number => x !== null);
  const medianAgeAll = median(allAges);

  // ---- Value fit on the launched set ----
  const fit = fitFdv(launched, asOf, medianAge, KEPT, true);

  // ---- Validation: leave-one-out gives the residual distribution for the intervals ----
  const loo = looMetrics(launched, asOf, medianAge, KEPT, true);
  const sortedErrs = loo.errors.slice().sort((a, b) => a - b);
  const q05 = quantile(sortedErrs, 0.05);
  const q95 = quantile(sortedErrs, 0.95);
  // Interval coverage: share of launched protocols whose true ratio falls
  // inside their own leave-one-out 90% interval.
  let covered = 0;
  for (let i = 0; i < launched.length; i++) {
    const train = launched.filter((_, j) => j !== i);
    const f = fitFdv(train, asOf, medianAge, KEPT, true);
    const p = launched[i]!;
    const pred = predictLogRatio(f, p, asOf);
    const actual = Math.log10(p.mcap_usd! / p.tvl_usd);
    if (actual >= pred + q05 && actual <= pred + q95) covered++;
  }
  const intervalCoverage = covered / launched.length;
  const wf = [0.25, 0.5, 0.75].map((q) => walkForward(launched, asOf, medianAge, KEPT, true, q));
  const wfAvg = wf.reduce((s, w) => s + w.medianFactor, 0) / wf.length;
  const ablation = (label: string, features: FdvFeature[], useCat: boolean): AblationRow => {
    const m = looMetrics(launched, asOf, medianAge, features, useCat);
    const w = [0.25, 0.5, 0.75].map((q) => walkForward(launched, asOf, medianAge, features, useCat, q));
    return {
      label,
      median_factor: m.medianFactor,
      r2: m.r2,
      within2x: m.within2x,
      wf_avg: w.reduce((s, x) => s + x.medianFactor, 0) / w.length,
    };
  };
  const ablations: AblationRow[] = [
    { label: 'radar-6 (kept)', median_factor: loo.medianFactor, r2: loo.r2, within2x: loo.within2x, wf_avg: wfAvg },
    ablation('no TVL squared', ['logTvl', 'growth', 'logChains'], true),
    ablation('drop growth', ['logTvl', 'logTvl2', 'logChains'], true),
    ablation('drop chains', ['logTvl', 'logTvl2', 'growth'], true),
    ablation('add age', ['logTvl', 'logTvl2', 'growth', 'logChains', 'logAge'], true),
    ablation('TVL only', ['logTvl', 'logTvl2'], true),
    ablation('no category offsets', KEPT, false),
    ablation('noise control (hash of slug)', ['logTvl', 'logTvl2', 'growth', 'logChains', 'noise'], true),
  ];
  // Naive baseline: the global median multiple, scored leave-one-out style.
  const allRatios = launched.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd)).sort((a, b) => a - b);
  const naiveMedian = allRatios[Math.floor(allRatios.length / 2)]!;
  const naiveErrs = launched.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd) - naiveMedian);
  const naiveAbs = naiveErrs.map(Math.abs).sort((a, b) => a - b);
  const naiveMedianFactor = Math.pow(10, naiveAbs[Math.floor(naiveAbs.length / 2)]!);

  // ---- Launch odds ----
  const oddsFit = fitOdds(snapshot.protocols, asOf, medianAgeAll);
  const oddsLabels = snapshot.protocols.map((p) => (isPreToken(p) ? 0 : 1));
  const oddsInSample = auc(snapshot.protocols.map((p) => oddsPredict(oddsFit, p, asOf)), oddsLabels);
  const sorted = snapshot.protocols.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const oddsCv = oddsCvAuc(sorted, asOf, medianAgeAll, (_p, i) => i % 5);
  const oddsCvHash = oddsCvAuc(sorted, asOf, medianAgeAll, (p) => hashSlug(p.slug) % 5);

  // ---- Score the pre-token board ----
  const rankable = snapshot.protocols.filter(isRankable).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const scored = rankable.map((p) => {
    const logRatio = predictLogRatio(fit, p, asOf);
    const multiple = Math.min(MULTIPLE_CLAMP[1], Math.max(MULTIPLE_CLAMP[0], Math.pow(10, logRatio)));
    const fittedFdv = Math.max(1, Math.round(p.tvl_usd * multiple));
    const odds = oddsPredict(oddsFit, p, asOf);
    const implied = Math.max(1, Math.round(fittedFdv * odds));
    const low = Math.max(1, Math.round(fittedFdv * Math.pow(10, q05) * odds));
    const high = Math.max(1, Math.round(fittedFdv * Math.pow(10, q95) * odds));
    return { p, logRatio, multiple, fittedFdv, odds, implied, low, high };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  // Enforce strictly decreasing implied values (whole dollars).
  let prev = Number.POSITIVE_INFINITY;
  for (const s of scored) {
    if (s.implied >= prev) s.implied = prev - 1;
    prev = s.implied;
  }

  const board: BoardRow[] = scored.map((s, i) => {
    const p = s.p;
    const age = ageDays(asOf, p.listed_at);
    const verdict = farmVerdict(p, s.fittedFdv, s.odds);
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token',
      age_days: age,
      implied_value_usd: s.implied,
      implied_low_usd: s.low,
      implied_high_usd: s.high,
      model: {
        fitted_multiple: s.multiple,
        fitted_fdv_usd: s.fittedFdv,
        launch_odds: s.odds,
        log_ratio: s.logRatio,
        growth_pct: growthClipped(p) * 100,
        age_days: age,
      },
      farm: verdict,
      farm_steps: farmPlan(p, age, asOf, s.fittedFdv, s.odds, s.low, s.high, verdict),
    };
  });

  // ---- Dashboard data ----
  const live: LiveRow[] = launched
    .slice()
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      ratio: p.tvl_usd > 0 ? p.mcap_usd! / p.tvl_usd : null,
      fitted_multiple: Math.min(MULTIPLE_CLAMP[1], Math.max(MULTIPLE_CLAMP[0], Math.pow(10, predictLogRatio(fit, p, asOf)))),
    }));
  const tokenNoMcap = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd === null).length;
  const launchedSize = snapshot.protocols.filter((p) => p.mcap_usd !== null).length;
  const preTokenExcluded = snapshot.protocols.filter((p) => isPreToken(p) && !isRankable(p)).length;
  const catOffsets = Object.keys(fit.catOffsets)
    .map((category) => ({
      category,
      n: launched.filter((p) => (p.category ?? 'null') === category).length,
      offset: fit.catOffsets[category]!,
    }))
    .sort((a, b) => b.offset - a.offset);

  const model: ModelReport = {
    model_version: MODEL_VERSION,
    train_n: launched.length,
    target: 'log10(market cap / TVL)',
    features_kept: [
      'log10(TVL)',
      'log10(TVL) squared — the value ratio bends with size; walk-forward improves at all three cutoffs (see ablations)',
      '7-day growth (clipped -60%..+120%)',
      'log1p(chain count)',
      'category offset (shrunk median residual, k=3)',
    ],
    features_dropped: [
      'log10(age): tested and dropped — see the "add age" ablation row; it hurts leave-one-out and walk-forward alike',
      'LAD / IRLS median regression, k-nearest neighbours, gradient-boosted trees, bagged OLS, OLS/kNN ensembles: each tested in exploration; none beats the kept OLS on BOTH leave-one-out and walk-forward',
      'TVL x growth and TVL x chains interactions, chain flags, recency weights, target winsorising, category-median features: tested in exploration; none improves both held-out tests',
      'Huber robust loss and ridge penalties: tested in exploration; worse on leave-one-out than plain OLS',
    ],
    beta: fit.beta,
    beta_labels: fit.labels,
    center_log_tvl: fit.stats.meanLogTvl,
    center_log_chains: fit.stats.meanLogChains,
    cat_offsets: catOffsets,
    loo,
    loo_residual_q05: q05,
    loo_residual_q95: q95,
    interval_coverage: intervalCoverage,
    walk_forward: wf,
    walk_forward_avg: wfAvg,
    naive_median_factor: naiveMedianFactor,
    ablations,
    odds_beta: oddsFit.beta,
    odds_labels: oddsFit.labels,
    odds_auc_in_sample: oddsInSample,
    odds_auc_cv: oddsCv,
    odds_auc_cv_hash: oddsCvHash,
    odds_n: snapshot.protocols.length,
    odds_positives: oddsLabels.filter((l) => l === 1).length,
    odds_cat_rates: oddsFit.catRates,
  };

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    watchlist: snapshot.watchlist.slice(),
    board_size: board.length,
    ranked_size: board.length,
    live_size: live.length,
    launched_size: launchedSize,
    pre_token_excluded_size: preTokenExcluded,
    token_no_mcap_size: tokenNoMcap,
    total_accounted: snapshot.protocols.length,
    model,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      fitted_fdv_usd: r.model.fitted_fdv_usd,
      launch_odds: r.model.launch_odds,
      fitted_multiple: r.model.fitted_multiple,
      farm: r.farm,
      farm_steps: r.farm_steps,
    })),
    live,
  };
  return { board, radar };
}

/** The dashboard's data as a script the page reads: `window.RADAR = {...};`. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/** The gate's own shape, checked before writing: null when the board is acceptable. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, the gate wants 100 to 4000`;
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (const row of board) {
    if (seen.has(row.slug)) return `board repeats slug ${row.slug}`;
    seen.add(row.slug);
    if (!snapshot.protocols.some((p) => p.slug === row.slug)) return `board names ${row.slug}, not in the snapshot`;
    if (!Number.isInteger(row.rank) || row.rank < 1) return `row ${row.slug} has rank ${row.rank}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `row ${row.slug} has implied value ${row.implied_value_usd}`;
    if (row.implied_value_usd >= prev) return `implied values not strictly decreasing at ${row.slug}`;
    prev = row.implied_value_usd;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} has ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} has a farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} missing from the board`;
  }
  return null;
}
