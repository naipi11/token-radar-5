// Token Radar 6 — farm plans costed in dollars per hour, net of gas and fees
// (Node 22, standard library only).
//
// Every ranked protocol gets six steps, each 20-600 characters, and a
// verdict: the expected dollars per hour of farming it with a $1,000
// position over a 90-day season, net of costs. The arithmetic is stated
// in the step itself so it can be checked, and the assumptions are printed
// on the dashboard's integrity strip:
//
//   gross  = 7% of the fitted FDV, the usual airdrop share, times the
//            launch odds, times the position's share of TVL
//            ($1,000 / TVL). Only the token's launch pays, so the odds
//            multiply the gross, not the costs.
//   costs  = 5 on-chain actions at the cheapest gas among the
//            protocol's chains, plus 0.6% of the position in
//            entry/exit slippage and fees ($6 on $1,000).
//   net/h  = (gross - costs) / 2,160 hours (90 days).
//
// A verdict is "worth it" only when the net is positive at $1,000; when
// it is not, the plan names the break-even position instead of pretending
// the farm pays. Dates come from the snapshot's own as_of date only:
// the season ends 90 days after it, with check-ins at +30 and +60 days.

import type { Protocol } from './model.ts';

export interface FarmVerdict {
  /** Expected gross airdrop value over the season, at a $1,000 position. */
  gross_usd: number;
  /** Gas for 5 actions at the cheapest chain's assumed price. */
  gas_usd: number;
  /** Entry/exit slippage and fees at 0.6% of a $1,000 position. */
  slippage_usd: number;
  /** Net dollars per hour over the 90-day season. */
  net_per_hour_usd: number;
  /** Position size at which the net reaches zero; null when it never does. */
  breakeven_position_usd: number | null;
  /** One-word verdict: 'worth it' | 'marginal' | 'skip'. */
  verdict: 'worth it' | 'marginal' | 'skip';
  /** The cheapest chain's assumed gas price per action. */
  gas_chain: string;
  gas_per_action_usd: number;
}

const POSITION_USD = 1000;
const SEASON_DAYS = 90;
const SEASON_HOURS = SEASON_DAYS * 24;
const AIRDROP_SHARE = 0.07;
const SLIPPAGE_RATE = 0.006;
const ACTIONS = 5;

/** Assumed gas price per on-chain action, in dollars, by chain name. */
const GAS_USD: Record<string, number> = {
  ethereum: 4.0,
  arbitrum: 0.1, optimism: 0.1, base: 0.1, blast: 0.1, zksync: 0.1,
  linea: 0.1, scroll: 0.1, mantle: 0.1, mode: 0.1,
  bsc: 0.15, bnb: 0.15,
  polygon: 0.05,
  avalanche: 0.5,
  solana: 0.01,
  sui: 0.05, aptos: 0.05, near: 0.05,
  tron: 0.2,
  fantom: 0.1,
  gnosis: 0.05,
};

function cheapestGas(chains: string[]): { chain: string; usd: number } {
  let best = { chain: 'ethereum', usd: GAS_USD['ethereum']! };
  for (const c of chains) {
    const key = c.toLowerCase();
    const usd = GAS_USD[key] ?? 1.0;
    if (usd < best.usd) best = { chain: c, usd };
  }
  return best;
}

/** The $/hour verdict for one protocol, from its fitted FDV and odds. */
export function farmVerdict(p: Protocol, fittedFdvUsd: number, launchOdds: number): FarmVerdict {
  const gas = cheapestGas(p.chains);
  const gross = AIRDROP_SHARE * fittedFdvUsd * launchOdds * (POSITION_USD / p.tvl_usd);
  const gasTotal = ACTIONS * gas.usd;
  const slippage = SLIPPAGE_RATE * POSITION_USD;
  const netPerHour = (gross - gasTotal - slippage) / SEASON_HOURS;
  // Net as a function of position P: P * (grossRate - slipRate) - gasTotal, per season.
  const perDollar = (AIRDROP_SHARE * fittedFdvUsd * launchOdds) / p.tvl_usd - SLIPPAGE_RATE;
  const breakeven = perDollar > 0 ? gasTotal / perDollar : null;
  const verdict: FarmVerdict['verdict'] = netPerHour >= 0.05 ? 'worth it' : netPerHour >= 0 ? 'marginal' : 'skip';
  return {
    gross_usd: round2(gross),
    gas_usd: round2(gasTotal),
    slippage_usd: round2(slippage),
    net_per_hour_usd: round4(netPerHour),
    breakeven_position_usd: breakeven === null ? null : Math.round(breakeven),
    verdict,
    gas_chain: gas.chain,
    gas_per_action_usd: gas.usd,
  };
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function money(usd: number): string {
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(1)}K`;
  return `$${usd.toFixed(2)}`;
}

function money2(usd: number): string {
  const sign = usd < 0 ? '-' : '';
  const v = Math.abs(usd);
  return v >= 100 ? `${sign}$${Math.round(v).toLocaleString('en-US')}` : `${sign}$${v.toFixed(2)}`;
}

/** Dollars per hour: 4 decimals when the figure is under a cent, else 2. */
function moneyRate(usd: number): string {
  const sign = usd < 0 ? '-' : '';
  const v = Math.abs(usd);
  return v < 0.01 ? `${sign}$${v.toFixed(4)}` : `${sign}$${v.toFixed(2)}`;
}

/** ISO date as_of plus n days, computed from the snapshot date only. */
export function plusDays(asOf: string, n: number): string {
  const d = new Date(`${asOf}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Deterministic 0..n-1 pick from a slug. */
function pick(slug: string, n: number): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h % n;
}

function gasNote(p: Protocol): string {
  const gas = cheapestGas(p.chains);
  if (gas.usd <= 0.05) return `${gas.chain} gas is a few cents an action, so the plan's 5 actions cost about ${money2(gas.usd * ACTIONS)} in total`;
  if (gas.usd <= 0.2) return `${gas.chain} gas is under $0.20 an action, so the plan's 5 actions cost about ${money2(gas.usd * ACTIONS)} in total`;
  if (gas.usd <= 1) return `${gas.chain} gas is about ${money2(gas.usd)} an action, so the plan's 5 actions cost about ${money2(gas.usd * ACTIONS)} in total`;
  return `Ethereum gas is assumed at ${money2(gas.usd)} an action and can spike above $10, so the plan's 5 actions cost about ${money2(gas.usd * ACTIONS)} if you transact off-peak`;
}

/** Two category-specific actions, with the protocol's own numbers filled in. */
function categoryActions(p: Protocol): [string, string] {
  const cat = p.category ?? 'uncategorised';
  const tvl = money(p.tvl_usd);
  const chains = p.chains.length;
  const g = typeof p.change_7d === 'number' ? p.change_7d : 0;
  const dir = g >= 0 ? 'up' : 'down';
  switch (cat) {
    case 'Dexs':
      return [
        `Add liquidity to the deepest pool only: ${tvl} of TVL across ${chains} chain${chains === 1 ? '' : 's'} means the top pool earns the fees and the thin pools earn the impermanent loss.`,
        `Read the pool's 7-day volume-to-TVL ratio before sizing up — this protocol moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, and fee income follows volume, not TVL.`,
      ];
    case 'Lending':
      return [
        `Lend the asset borrowers want most, then borrow against it below 50% loan-to-value: lending revenue follows utilisation, and ${tvl} of TVL gives the book room to exit.`,
        `Keep a repayment reserve in the borrowed asset and an alert at 75% loan-to-value, so a fast market move cannot liquidate the position overnight.`,
      ];
    case 'Yield':
    case 'Yield Aggregator':
      return [
        `Pick the vault whose strategy you can state in one sentence; on ${tvl} of TVL a single harvest will not move the vault's price against you.`,
        `Recheck the vault's APY net of performance fees every week — this protocol moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, and a falling APY is the first sign the strategy is full.`,
      ];
    case 'RWA':
      return [
        `Read the custodian attestation for the underlying assets before adding size: a ${tvl} RWA book is only as sound as the audit trail behind it.`,
        `Check redemption terms and lock-ups first — the value sits in the off-chain claim, and slow or gated redemptions are the real risk, not price moves.`,
      ];
    case 'Derivatives':
    case 'Basis Trading':
    case 'Leveraged Farming':
      return [
        `Cap leverage at 2x and size so a 20% adverse move costs under 5% of the farming book — derivatives on a ${tvl} base still liquidate quickly when funding flips.`,
        `Check the funding rate before opening and again each 8-hour window: funding that moved with the ${Math.abs(g).toFixed(1)}% 7-day ${dir} move tells you which side is crowded.`,
      ];
    case 'CDP':
      return [
        `Mint only against over-collateralised positions and keep the ratio above 200%: a CDP on ${tvl} of collateral is safe until the collateral gaps down.`,
        `Know your exact liquidation price and set an alert 15% above it, so you can add collateral before the protocol sells it for you.`,
      ];
    case 'Launchpad':
      return [
        `Read the sale mechanics — allocation, vesting and refunds — before committing; launchpad value is in the allocation, not the headline raise.`,
        `Size the commitment to the vesting schedule, not the listing price: a token that unlocks over months needs a plan per unlock, not one exit.`,
      ];
    case 'Farm':
      return [
        `Farm the pool with the highest emission per dollar of TVL and harvest on a fixed schedule, not on price moves — emissions decay, and harvest timing beats market timing.`,
        `Track the emission rate weekly: this protocol moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, and a falling emission rate is the signal to rotate pools.`,
      ];
    case 'Restaking':
    case 'Liquid Restaking':
      return [
        `Restake only assets you can leave locked through the withdrawal queue, and read the slashing terms for every service you secure.`,
        `Spread across operators instead of one: restaking risk is operator risk, and a ${tvl} book across many operators survives one bad actor.`,
      ];
    case 'Liquid Staking':
    case 'Staking Pool':
      return [
        `Stake the base asset, take the liquid token, and use it as collateral elsewhere — the staking yield plus the second use is the point of a ${tvl} staking book.`,
        `Watch the liquid token's peg daily: a depeg wider than 1% is the exit signal, and it matters more than the headline APY.`,
      ];
    case 'Bridge':
    case 'Cross Chain Bridge':
    case 'Canonical Bridge':
      return [
        `Bridge a small test amount first and confirm finality on the destination chain before moving size; bridge volume follows the ${tvl} it secures.`,
        `Use the canonical route and keep native gas on both sides, so a stuck transfer never strands your funds.`,
      ];
    case 'Chain':
      return [
        `Earn yield in the chain's own apps before bridging elsewhere — a chain with ${tvl} of TVL has enough native activity to farm without leaving.`,
        `Watch daily active addresses next to TVL: this chain moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, and usage, not TVL, sustains a launch.`,
      ];
    default:
      return [
        `Start small, sized to the ${tvl} TVL base, and scale only after using the product yourself — a protocol you have not used is a story, not an investment.`,
        `Re-check the 7-day trend weekly: this protocol moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, and a trend reversal is the cheapest signal this board gives.`,
      ];
  }
}

/** Six-step farm plan for one ranked protocol, with the $/hour verdict costed in step 2. */
export function farmPlan(
  p: Protocol,
  age: number | null,
  asOf: string,
  fittedFdvUsd: number,
  launchOdds: number,
  impliedLowUsd: number,
  impliedHighUsd: number,
  verdict: FarmVerdict,
): string[] {
  const tvl = money(p.tvl_usd);
  const g = typeof p.change_7d === 'number' ? p.change_7d : 0;
  const dir = g >= 0 ? 'up' : 'down';
  const ageText = age === null ? 'no listing date is recorded for it' : `listed ${age} days ago`;
  const seasonEnd = plusDays(asOf, SEASON_DAYS);
  const check1 = plusDays(asOf, 30);
  const check2 = plusDays(asOf, 60);
  const verdictLine =
    verdict.verdict === 'worth it'
      ? `Verdict: worth farming at $1,000 — expected gross ${money2(verdict.gross_usd)} over 90 days, minus ${money2(verdict.gas_usd)} gas and ${money2(verdict.slippage_usd)} slippage, nets ${moneyRate(verdict.net_per_hour_usd)}/hour.`
      : verdict.verdict === 'marginal'
        ? `Verdict: marginal at $1,000 — expected gross ${money2(verdict.gross_usd)} over 90 days, minus ${money2(verdict.gas_usd)} gas and ${money2(verdict.slippage_usd)} slippage, nets ${moneyRate(verdict.net_per_hour_usd)}/hour; only farm it if you can use the product anyway.`
        : verdict.breakeven_position_usd === null
          ? `Verdict: skip at any size — expected gross ${money2(verdict.gross_usd)} over 90 days never covers the ${money2(verdict.gas_usd)} gas plus ${money2(verdict.slippage_usd)} slippage, so no position size breaks even.`
          : `Verdict: skip at $1,000 — expected gross ${money2(verdict.gross_usd)} over 90 days, minus ${money2(verdict.gas_usd)} gas and ${money2(verdict.slippage_usd)} slippage, nets ${moneyRate(verdict.net_per_hour_usd)}/hour; it only breaks even above a ${money2(verdict.breakeven_position_usd)} position.`;
  const thesisVariants = [
    `${p.name} holds ${tvl} in TVL across ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'} and ${ageText}; the model fits a ${money(fittedFdvUsd)} fully diluted value at ${(launchOdds * 100).toFixed(0)}% launch odds, with a 90% range of ${money(impliedLowUsd)} to ${money(impliedHighUsd)}.`,
    `Thesis: ${p.name} is a pre-token ${p.category ?? 'protocol'} with ${tvl} TVL; fitted value ${money(fittedFdvUsd)}, launch odds ${(launchOdds * 100).toFixed(0)}%, 90% range ${money(impliedLowUsd)}–${money(impliedHighUsd)} — the range, not the point, is the call.`,
  ];
  const entryVariants = [
    `Get exposure before any token exists: use the product, earn points or airdrop eligibility if a program runs, and keep a dated record of every interaction through the season ending ${seasonEnd}.`,
    `Start as a customer — deposit, swap, stake or lend a small amount — because pre-token exposure is usually earned through usage, not bought; log each action with its date.`,
  ];
  const exitVariants = [
    `Exit plan: if a token lists, sell a third in the first week and compare its fully diluted value with this board's fitted ${money(fittedFdvUsd)} — above it is a sell, below it with TVL still growing is a hold.`,
    `Set the exit now: a listing above the fitted value is a sell, a listing inside the 90% range is a hold-and-recheck on ${check1} and ${check2}, and a 20% TVL drop is an exit whatever the price.`,
  ];
  const [actionA, actionB] = categoryActions(p);
  return [
    thesisVariants[pick(p.slug, thesisVariants.length)]!,
    verdictLine,
    entryVariants[pick(p.slug, entryVariants.length)]!,
    actionA,
    actionB,
    `Risk to watch: TVL moved ${dir} ${Math.abs(g).toFixed(1)}% in 7 days, so a further 20% TVL drop or a security incident invalidates the thesis. ${gasNote(p)}. ${exitVariants[pick(p.slug, exitVariants.length)]!}`,
  ];
}
