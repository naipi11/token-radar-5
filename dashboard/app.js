// Token Radar 6 dashboard: renders window.RADAR (written by main.ts as data.js).
// Views by hash: '' board, '#/row/<slug>' detail, '#/?q=&cat=&verdict=&sort=' filtered,
// '#model' the model section. No network: everything comes from the snapshot.
(function () {
  const R = window.RADAR;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function money(v) {
    if (v === null || v === undefined) return '—';
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v.toFixed(0);
  }
  function moneyFull(v) { return '$' + Math.round(v).toLocaleString('en-US'); }
  function rate(v) { const a = Math.abs(v); return (v < 0 ? '-' : '') + '$' + (a < 0.01 ? a.toFixed(4) : a.toFixed(2)); }
  function pct(v, d) { return (v * 100).toFixed(d === undefined ? 1 : d) + '%'; }
  function x(v) { return 'x' + v.toFixed(2); }

  const M = R.model;
  $('meta').textContent = 'Snapshot ' + R.as_of + ' · ' + R.total_accounted + ' protocols · watchlist ' + R.watchlist_size + ' · board ' + R.board_size + ' rows · model radar-6';
  $('src').textContent = R.source;

  // ---- integrity strip ----
  const worth = R.rows.filter((r) => r.farm.verdict === 'worth it').length;
  const positive = R.rows.filter((r) => r.farm.net_per_hour_usd > 0).length;
  const skip = R.rows.filter((r) => r.farm.verdict === 'skip').length;
  $('integrity-body').innerHTML = '<ul>' +
    '<li><b>Half the value calls are off by more than ' + x(M.loo.medianFactor) + '.</b> Leave-one-out median error ' + x(M.loo.medianFactor) + ' (R² ' + M.loo.r2.toFixed(3) + '); only ' + pct(M.loo.within2x, 0) + ' of value calls land within 2x. Read the 90% range, not the point.</li>' +
    '<li><b>The 90% ranges hold up.</b> ' + pct(M.interval_coverage, 0) + ' of the 128 launched protocols fall inside their own leave-one-out 90% interval — the ranges are honest about the error above.</li>' +
    '<li><b>Launch odds rank; they do not predict.</b> 5-fold CV AUC ' + M.odds_auc_cv.toFixed(3) + ' (' + M.odds_auc_cv_hash.toFixed(3) + ' on hash folds). An odds of 60% means "more likely than most", not "will launch".</li>' +
    '<li><b>Most farms lose money at $1,000.</b> ' + positive + ' of ' + R.board_size + ' rows net positive per hour after gas and slippage, and only ' + worth + ' clears $0.05/hour. ' + skip + ' do not break even at $1,000 at all. The verdict names the break-even position instead of hiding it.</li>' +
    '<li><b>One snapshot, one date.</b> Everything is fitted to ' + R.as_of + '. TVL moves daily; a protocol that has grown since then is undervalued here, and one that has shrunk is overvalued.</li>' +
    '</ul>';

  // ---- board ----
  const cats = [...new Set(R.rows.map((r) => r.category || 'uncategorised'))].sort();
  const catSel = $('cat');
  cats.forEach((c) => { const o = document.createElement('option'); o.value = c; o.textContent = c; catSel.appendChild(o); });

  function filtered() {
    const q = ($('q').value || '').trim().toLowerCase();
    const cat = catSel.value, verdict = $('verdict').value, sort = $('sort').value;
    let rows = R.rows.filter((r) =>
      (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
      (!cat || (r.category || 'uncategorised') === cat) &&
      (!verdict || r.farm.verdict === verdict));
    const by = {
      rank: (a, b) => a.rank - b.rank,
      net: (a, b) => b.farm.net_per_hour_usd - a.farm.net_per_hour_usd,
      odds: (a, b) => b.launch_odds - a.launch_odds,
      tvl: (a, b) => b.tvl_usd - a.tvl_usd,
      implied: (a, b) => b.implied_value_usd - a.implied_value_usd,
    }[sort];
    return rows.sort(by);
  }
  function renderBoard() {
    const rows = filtered();
    $('board-count').textContent = '· ' + rows.length + ' of ' + R.board_size + ' rows';
    $('board-body').innerHTML = rows.map((r) =>
      '<tr data-slug="' + esc(r.slug) + '">' +
      '<td class="num">' + r.rank + '</td>' +
      '<td><b>' + esc(r.name) + '</b><br><span style="color:#5a6376">' + esc(r.slug) + '</span></td>' +
      '<td>' + esc(r.category || '—') + '</td>' +
      '<td class="num">' + money(r.tvl_usd) + '</td>' +
      '<td class="num">' + money(r.fitted_fdv_usd) + '</td>' +
      '<td class="num">' + pct(r.launch_odds, 0) + '</td>' +
      '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
      '<td class="num">' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</td>' +
      '<td class="num"><span class="tag ' + (r.farm.verdict === 'worth it' ? 'worth' : r.farm.verdict) + '">' + r.farm.verdict + '</span><br>' + rate(r.farm.net_per_hour_usd) + '/h</td>' +
      '</tr>').join('');
    $('board-note').textContent = rows.length === R.board_size
      ? 'All ' + R.board_size + ' ranked rows. Ranks are exactly 1–' + R.board_size + '; implied values strictly decrease.'
      : rows.length + ' rows match the filter, of ' + R.board_size + ' ranked.';
    document.querySelectorAll('#board-body tr').forEach((tr) => {
      tr.addEventListener('click', () => { location.hash = '#/row/' + tr.getAttribute('data-slug'); });
    });
  }

  // ---- detail ----
  function renderDetail(slug) {
    const r = R.rows.find((x) => x.slug === slug);
    const sec = $('detail');
    if (!r) { sec.hidden = true; return; }
    document.querySelectorAll('#board-body tr').forEach((tr) => tr.classList.toggle('sel', tr.getAttribute('data-slug') === slug));
    $('detail-title').textContent = '#' + r.rank + ' · ' + r.name + ' (' + r.slug + ')';
    const f = r.farm;
    const lo = Math.log10(Math.max(1, r.implied_low_usd)), hi = Math.log10(Math.max(1, r.implied_high_usd));
    const span = Math.log10(1e11) - Math.log10(1e6);
    const left = Math.max(0, ((lo - Math.log10(1e6)) / span) * 100);
    const width = Math.max(2, ((hi - lo) / span) * 100);
    $('detail-body').innerHTML =
      '<dl>' +
      '<dt>Category</dt><dd>' + esc(r.category || '—') + ' · ' + r.chains.map(esc).join(', ') + '</dd>' +
      '<dt>TVL</dt><dd>' + moneyFull(r.tvl_usd) + ' · 7-day ' + (r.change_7d === null ? 'n/a' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ' · age ' + (r.age_days === null ? 'no listing date' : r.age_days + ' days') + '</dd>' +
      '<dt>Fitted FDV</dt><dd>' + moneyFull(r.fitted_fdv_usd) + ' (multiple ' + r.fitted_multiple.toFixed(2) + 'x TVL)</dd>' +
      '<dt>Launch odds</dt><dd>' + pct(r.launch_odds) + '</dd>' +
      '<dt>Implied value</dt><dd><b>' + moneyFull(r.implied_value_usd) + '</b> · 90% range ' + moneyFull(r.implied_low_usd) + ' – ' + moneyFull(r.implied_high_usd) + '</dd>' +
      '</dl>' +
      '<div class="rangebar" title="90% range on a log scale"><i style="left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%"></i></div>' +
      '<p><b>Farm verdict: ' + f.verdict + ' — ' + rate(f.net_per_hour_usd) + '/hour.</b> ' +
      'Expected gross ' + moneyFull(f.gross_usd) + ' over 90 days (7% of fitted FDV × odds × $1,000/TVL), minus ' + moneyFull(f.gas_usd) + ' gas (5 actions on ' + esc(f.gas_chain) + ' at ' + rate(f.gas_per_action_usd) + ' each) and ' + moneyFull(f.slippage_usd) + ' slippage, over 2,160 hours.' +
      (f.breakeven_position_usd === null ? ' It never breaks even on airdrop share alone.' : ' Break-even position: ' + moneyFull(f.breakeven_position_usd) + '.') + '</p>' +
      '<h3>Farm plan</h3><ol>' + r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>';
    sec.hidden = false;
    sec.scrollIntoView({ block: 'start' });
  }

  // ---- model ----
  function coefRows() {
    return M.beta_labels.map((l, i) => '<tr><td>' + esc(l) + '</td><td class="num">' + M.beta[i].toFixed(4) + '</td></tr>').join('');
  }
  function ablRows() {
    return M.ablations.map((a) =>
      '<tr><td>' + esc(a.label) + '</td><td class="num">' + x(a.median_factor) + '</td><td class="num">' + a.r2.toFixed(3) + '</td><td class="num">' + pct(a.within2x, 0) + '</td><td class="num">' + x(a.wf_avg) + '</td></tr>').join('');
  }
  function wfRows() {
    return M.walk_forward.map((w) =>
      '<tr><td>Cutoff ' + esc(w.cutoff) + ' (train ' + w.train_n + ', test ' + w.test_n + ')</td><td class="num">' + x(w.medianFactor) + '</td><td class="num">' + w.r2.toFixed(3) + '</td><td class="num">' + pct(w.within2x, 0) + '</td></tr>').join('');
  }
  function catRows() {
    return M.odds_cat_rates.map((c) =>
      '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.n + '</td><td class="num">' + c.launched + '</td><td class="num">' + pct(c.rate, 0) + '</td><td class="num">' + (c.coef === null ? '—' : c.coef.toFixed(3)) + '</td></tr>').join('');
  }
  function liveRows() {
    return R.live.map((p) =>
      '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.category || '—') + '</td><td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + money(p.mcap_usd) + '</td><td class="num">' + (p.ratio === null ? '—' : p.ratio.toFixed(2) + 'x') + '</td><td class="num">' + p.fitted_multiple.toFixed(2) + 'x</td></tr>').join('');
  }
  $('model-body').innerHTML =
    '<h3>Value model: log10(market cap / TVL), OLS on ' + M.train_n + ' launched protocols</h3>' +
    '<table><thead><tr><th>Term</th><th class="num">Coefficient</th></tr></thead><tbody>' + coefRows() + '</tbody></table>' +
    '<p>Category offsets are shrunk median residuals (n/(n+3)); the largest are ' +
    M.cat_offsets.slice(0, 3).map((c) => esc(c.category) + ' ' + (c.offset >= 0 ? '+' : '') + c.offset.toFixed(2)).join(', ') + '.</p>' +
    '<h3>Held-out validation (two tests, not in-sample fit)</h3>' +
    '<table><thead><tr><th>Test</th><th class="num">Median error</th><th class="num">R²</th><th class="num">Within 2x</th></tr></thead><tbody>' +
    '<tr><td>Leave-one-out (' + M.loo.n + ' protocols)</td><td class="num">' + x(M.loo.medianFactor) + '</td><td class="num">' + M.loo.r2.toFixed(3) + '</td><td class="num">' + pct(M.loo.within2x, 0) + '</td></tr>' +
    wfRows() +
    '<tr><td>Walk-forward average</td><td class="num">' + x(M.walk_forward_avg) + '</td><td class="num">—</td><td class="num">—</td></tr>' +
    '<tr><td>Naive median multiple (baseline)</td><td class="num">' + x(M.naive_median_factor) + '</td><td class="num">—</td><td class="num">—</td></tr>' +
    '</tbody></table>' +
    '<h3>Ablations — a term stays only if it holds up on both tests</h3>' +
    '<table><thead><tr><th>Spec</th><th class="num">LOO</th><th class="num">R²</th><th class="num">Within 2x</th><th class="num">Walk-fwd avg</th></tr></thead><tbody>' + ablRows() + '</tbody></table>' +
    '<p>Terms dropped in exploration: log10(age), LAD/IRLS median regression, k-nearest neighbours, gradient-boosted trees, bagged OLS, OLS/kNN ensembles, TVL×growth and TVL×chains interactions, chain flags, recency weights, target winsorising and category-median features — none beats the kept spec on both leave-one-out and walk-forward. The kept spec is the only one that is best on walk-forward and within a hair of best on leave-one-out: dropping the TVL-squared term ties leave-one-out (x3.51 vs x3.54) but loses walk-forward at all three cutoffs (x3.28 vs x3.07), and dropping chains wins walk-forward (x2.99) but loses leave-one-out (x3.79 vs x3.54). The noise-control row (a hash of the slug, pure noise) improves neither test, which is the point: the kept terms beat noise, they do not merely fit it.</p>' +
    '<h3>Launch odds: logistic regression on all ' + M.odds_n + ' protocols (' + M.odds_positives + ' launched)</h3>' +
    '<p>5-fold CV AUC ' + M.odds_auc_cv.toFixed(3) + ' (' + M.odds_auc_cv_hash.toFixed(3) + ' on hash folds), in-sample ' + M.odds_auc_in_sample.toFixed(3) + '. Kept odds terms: log10(TVL), log10(age), 7-day growth, log1p(chain count), no-listing-date indicator, log10(TVL)², growth², listed-within-365-days, and one-hot category dummies for categories with at least 10 protocols.</p>' +
    '<table><thead><tr><th>Category</th><th class="num">n</th><th class="num">Launched</th><th class="num">Rate</th><th class="num">Coef</th></tr></thead><tbody>' + catRows() + '</tbody></table>' +
    '<h3>Launched protocols the model was fitted on (top 24 by market cap)</h3>' +
    '<table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">Mcap/TVL</th><th class="num">Fitted</th></tr></thead><tbody>' + liveRows() + '</tbody></table>';

  // ---- routing ----
  function route() {
    const h = location.hash || '';
    const m = h.match(/^#\/row\/(.+)$/);
    if (m) { renderDetail(decodeURIComponent(m[1])); return; }
    if (h === '#model') { $('detail').hidden = true; $('model').scrollIntoView({ block: 'start' }); return; }
    const q = h.match(/^#\/\?(.*)$/);
    if (q) {
      const p = new URLSearchParams(q[1]);
      if (p.get('q') !== null) $('q').value = p.get('q');
      if (p.get('cat') !== null) catSel.value = p.get('cat');
      if (p.get('verdict') !== null) $('verdict').value = p.get('verdict');
      if (p.get('sort') !== null) $('sort').value = p.get('sort');
      $('detail').hidden = true;
    }
    renderBoard();
  }
  ['q', 'cat', 'verdict', 'sort'].forEach((id) => $(id).addEventListener('input', renderBoard));
  $('clear').addEventListener('click', () => { $('q').value = ''; catSel.value = ''; $('verdict').value = ''; $('sort').value = 'rank'; renderBoard(); });
  window.addEventListener('hashchange', route);
  renderBoard();
  route();
})();
