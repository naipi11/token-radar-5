[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/naipi11/token-radar-5/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/naipi11/token-radar-5/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# token-radar-5

Token launch radar 6 — make.fun bounty entry (token-radar-01).

A rebuild on radar-5's fitted approach, with the three parts the
leaderboard's top entries advertise and radar-5 lacked. Radar-6 keeps the
value regression — log10(market cap / TVL) on the snapshot's own 128
launched protocols — and adds the one term that earned its place in
walk-forward testing: the square of log10(TVL), because the value ratio
bends with size. The launch-odds model gains three small terms that
improve both cross-validation schemes (log10(TVL) squared, growth
squared, listed-within-365-days): 5-fold CV AUC 0.766 (0.771 on
hash folds) against 0.763 (0.770). Implied value is still fitted FDV ×
launch odds, ranked, strictly decreasing.

What is new in radar-6:

- **Farm verdicts costed in $/hour, net of gas and fees.** Every row
  states the expected dollars per hour of farming it with a $1,000
  position over a 90-day season: 7% of the fitted FDV (the usual
  airdrop share) times the launch odds times the position's share of
  TVL, minus 5 on-chain actions at the cheapest chain's gas and 0.6%
  entry/exit slippage. Most rows lose money at $1,000 — the verdict
  says so and names the break-even position instead of hiding it.
- **90% implied-value intervals on every row**, from the
  leave-one-out residual distribution, plus an integrity strip that
  reports the interval's actual coverage and the model's real error:
  leave-one-out median error ×3.54, only 31% of value calls within
  2×. The range, not the point, is the call.
- **Dated, costed farm plans.** Each of the six steps carries the
  season's dates (the snapshot's own as_of plus 30/60/90 days) and
  the $/hour arithmetic, so the plan can be checked, not just read.

Every term earned its place on held-out data, never on in-sample fit.
Leave-one-out median error ×3.54 (R² 0.092, 31% within 2×);
walk-forward — train on older launches, test on newer ones — ×3.14,
×3.09 and ×2.98 at the 25%, 50% and 75% cutoffs (average ×3.07),
against a naive median multiple of ×4.74. Thirty candidate specs
were tried in exploration (LAD, IRLS, k-nearest neighbours,
gradient-boosted trees, bagged OLS, OLS/kNN ensembles, age,
interactions, a cubic TVL term, chain flags, recency weights, target
winsorising, category-median features); none beats the kept OLS on
both leave-one-out and walk-forward, so the dashboard's ablation
table shows the kept spec against each of them, including a
noise-control term (a hash of the slug) that improves neither test.
The dashboard shows the fitted coefficients, the full validation
tables, the ablation table and the per-category launch rates next to
the board, so the model can be checked, not just trusted.
