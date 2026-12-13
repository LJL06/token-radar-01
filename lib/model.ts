// Token radar model: every number on the board is derived here, from the
// sealed snapshot alone. No protocol is hardcoded, no outside data is read,
// and nothing is fetched: the snapshot is the whole input.
//
// The board ranks protocols that record no token and are not wrapped, staked
// or bridged products of a token that already trades. The implied value is
// what a token might be worth if the protocol's record stayed as it is; it
// is not a prediction that a token will be issued, or when.
//
// Model, fitted on the snapshot's own token-bearing protocols:
//   ln(implied) = a + b*ln(TVL) + c*ln(1 + age_years)
//               + shrunk category offset + ln(1 + 0.2 * clamped 7d growth)
// A plain TVL multiple would ignore that market-cap/TVL falls steeply with
// size in this snapshot, so size enters as a power law instead. Category
// offsets are median residuals shrunk by n/(n+4) and capped, so a category
// with one loud peer cannot drag its board rows far. The age term is fitted,
// not assumed: in this snapshot older tracked peers trade at a slightly
// lower multiple, and the board shows the term rather than hiding it.
//
// Validation is leave-one-out on the calibration pool, refitting every fold.
// The errors are large because this market is noisy; the dashboard prints
// them on the first screen instead of quoting a friendlier number.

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

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  tier: string;
  implied_value_usd: number;
  implied_multiple_of_tvl: number;
  interval50_usd: [number, number];
  interval80_usd: [number, number];
  category_offset: number;
  calibration_peers: number;
  growth_pct_clamped: number;
  contributions: { size: number; age: number; category: number; growth: number };
  farm_steps: string[];
  farm_cost_magnitude: string;
  farm_time_magnitude: string;
  farm_difficulty: string;
  risk_flags: string[];
}

const DERIVATIVE = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAP_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const GROWTH_WEIGHT = 0.2;
const CATEGORY_SHRINK_K = 4;
const CATEGORY_OFFSET_CAP = 0.75;

const hasToken = (p: Protocol): boolean => p.gecko_id !== null || p.symbol !== null;

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return raw;
}

/** Why a protocol is on the board, or the exact reason it is set aside. */
function classify(p: Protocol): { bucket: string; reason: string } {
  if (hasToken(p)) return { bucket: 'excluded', reason: 'token_recorded' };
  if (p.category !== null && DERIVATIVE.has(p.category)) {
    return { bucket: 'excluded', reason: 'derivative_category' };
  }
  if (VERSIONED.test(p.name)) return { bucket: 'excluded', reason: 'version_marker' };
  if (WRAP_WORD.test(p.name)) return { bucket: 'excluded', reason: 'wrapped_staked_name' };
  if (EXCHANGES.some((e) => p.name.startsWith(e))) {
    return { bucket: 'excluded', reason: 'exchange_product' };
  }
  return { bucket: 'board', reason: 'no_token_recorded_non_derivative' };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]!;
};

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function ageDays(p: Protocol, asOfMs: number): number | null {
  if (p.listed_at === null) return null;
  return Math.floor((asOfMs - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86_400_000);
}

/** ln(1 + years tracked); a missing listed_at is treated as one year and flagged. */
function ageTerm(p: Protocol, asOfMs: number): number {
  const days = ageDays(p, asOfMs);
  return Math.log(1 + (days === null ? 365 : Math.max(0, days)) / 365);
}

interface Fit {
  a: number;
  b: number;
  c: number;
  offsets: Record<string, { n: number; raw_median_residual: number; offset: number }>;
  half50: number;
  half80: number;
}

/** Solve a small dense linear system by Gauss-Jordan with partial pivoting. */
function solve(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const aug = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) {
      if (Math.abs(aug[r]![i]!) > Math.abs(aug[pivot]![i]!)) pivot = r;
    }
    const swap = aug[i]!;
    aug[i] = aug[pivot]!;
    aug[pivot] = swap;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const factor = aug[r]![i]! / aug[i]![i]!;
      for (let col = i; col <= n; col++) aug[r]![col]! -= factor * aug[i]![col]!;
    }
  }
  return aug.map((row, i) => row[n]! / row[i]!);
}

function features(p: Protocol, asOfMs: number): [number, number, number] {
  return [1, Math.log(Math.max(1, p.tvl_usd)), ageTerm(p, asOfMs)];
}

function fit(pool: Protocol[], asOfMs: number): Fit {
  const rows = pool.map((p) => features(p, asOfMs));
  const ys = pool.map((p) => Math.log(p.mcap_usd!));
  const xtx = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((s, r) => s + r[i]! * r[j]!, 0)));
  const xty = [0, 1, 2].map((i) => rows.reduce((s, r, k) => s + r[i]! * ys[k]!, 0));
  const [a, b, c] = solve(xtx, xty) as [number, number, number];
  const residuals = pool.map((p, i) => ys[i]! - (a + b * rows[i]![1] + c * rows[i]![2]));
  const byCategory = new Map<string, number[]>();
  pool.forEach((p, i) => {
    const key = p.category ?? '(none)';
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key)!.push(residuals[i]!);
  });
  const offsets: Fit['offsets'] = {};
  for (const [cat, rs] of byCategory) {
    const raw = median(rs);
    const shrunk = (raw * rs.length) / (rs.length + CATEGORY_SHRINK_K);
    offsets[cat] = {
      n: rs.length,
      raw_median_residual: raw,
      offset: clamp(shrunk, -CATEGORY_OFFSET_CAP, CATEGORY_OFFSET_CAP),
    };
  }
  const absRes = residuals.map(Math.abs);
  return { a, b, c, offsets, half50: quantile(absRes, 0.5), half80: quantile(absRes, 0.8) };
}

function predict(model: Fit, p: Protocol, asOfMs: number) {
  const [, lnTvl, age] = features(p, asOfMs);
  const category = model.offsets[p.category ?? '(none)']?.offset ?? 0;
  const growthPct = clamp(p.change_7d ?? 0, -60, 120);
  const growth = Math.log(1 + (growthPct / 100) * GROWTH_WEIGHT);
  const size = model.a + model.b * lnTvl;
  const agePart = model.c * age;
  const implied = Math.exp(size + agePart + category + growth);
  return {
    implied,
    category_offset: category,
    growth_pct_clamped: growthPct,
    contributions: { size, age: agePart, category, growth },
    interval50: [implied * Math.exp(-model.half50), implied * Math.exp(model.half50)] as [number, number],
    interval80: [implied * Math.exp(-model.half80), implied * Math.exp(model.half80)] as [number, number],
  };
}

// --- farm plans -------------------------------------------------------------
// The snapshot carries no points program, yield or quest data, so every plan
// starts by verifying a live program on the official site and never claims
// one exists. Playbooks are by category; cost is capital-at-work magnitude
// (not a fee, and not a promise it returns), time is a weekly budget over a
// season, because eligibility snapshots reward consistency over one big day.
const PLAYBOOKS: Record<string, string[]> = {
  'Dexs': [
    'Swap small size weekly on the main pairs to build a usage history over time',
    'Provide liquidity to a stable or blue-chip pair and keep the position open across snapshots',
    'Route volume through the protocol instead of an aggregator when the price gap is small',
  ],
  'Lending': [
    'Supply a blue-chip asset and keep the deposit in place across weekly snapshots',
    'Borrow a small amount against the supply so both sides of the market show activity',
    'Avoid liquidation risk: keep the health factor comfortably above the minimum at all times',
  ],
  'Risk Curators': [
    'Deposit into a curator vault and hold through at least one full rebalancing cycle',
    'Split across two vaults or risk tiers rather than one maximum-risk vault',
    'Track the curator reports so the position stays in vaults that remain actively managed',
  ],
  'Onchain Capital Allocator': [
    'Deposit into an allocator vault and hold across several rebalancing cycles',
    'Prefer vaults whose strategy and underlying protocols are disclosed in the app',
    'Size the position as yield capital first; any future token is a bonus, not the thesis',
  ],
  'RWA': [
    'Complete any identity or eligibility checks the product requires before depositing',
    'Hold the tokenized asset position rather than trading in and out of it',
    'Check redemption terms and lockups in writing before sizing the position up',
  ],
  'Yield': [
    'Deposit into a core yield vault and compound rewards instead of claiming daily',
    'Keep a position open through at least one full rewards epoch boundary',
    'Compare the net yield after gas against plain holding before adding size',
  ],
  'Yield Aggregator': [
    'Deposit into a flagship vault and let the auto-compounding run untouched',
    'Hold the position across at least one strategy rebalance by the vault',
    'Watch vault fees closely; a high headline APY net of fees is what counts',
  ],
  'Derivatives': [
    'Trade small size regularly rather than placing one large position once',
    'Keep margin collateral deposited between sessions instead of withdrawing it',
    'Use limit orders where available; maker activity usually counts for more',
  ],
  'CDP': [
    'Mint a small amount of the stablecoin against blue-chip collateral you hold',
    'Keep the collateral ratio well above the liquidation line at all times',
    'Use the minted stablecoin inside the ecosystem instead of immediately selling it',
  ],
  'Basis Trading': [
    'Deposit into the basis vault and hold through a full funding-rate cycle',
    'Check how negative-funding periods are handled before sizing up the position',
    'Treat the position as market-neutral yield capital, not a directional bet',
  ],
  'Chain': [
    'Bridge a small amount in and use two or three native applications weekly',
    'Keep a balance on the chain between sessions rather than bridging out each time',
    'Try the native bridge and the main DEX once; breadth of use is the signal',
  ],
  'Prediction Market': [
    'Place small, regular trades across several markets instead of one large bet',
    'Provide liquidity on both sides of a liquid market if the venue allows it',
    'Keep a trading history over months; one lucky week is not a track record',
  ],
};
const DEFAULT_PLAYBOOK = [
  'Use the core product with a small position first and confirm how activity is tracked',
  'Keep the position open across weekly snapshots instead of one-off transactions',
  'Follow the protocol announcements for any points or eligibility criteria before sizing up',
];

function farmPlan(p: Protocol) {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = p.tvl_usd >= 200_000_000 ? '$2,000-$20,000 working capital'
    : p.tvl_usd >= 50_000_000 ? '$1,000-$10,000 working capital'
    : p.tvl_usd >= 15_000_000 ? '$500-$5,000 working capital'
    : '$100-$2,000 working capital';
  const difficulty = p.chains.length === 1 && /Bitcoin|Tron|Stellar|Provenance/.test(chain)
    ? 'higher: non-EVM wallet and bridging'
    : p.tvl_usd < 15_000_000 ? 'medium: small protocol, check contract risk'
    : 'low: mainstream chain and product';
  const time = difficulty.startsWith('higher')
    ? 'about 2 hours setup, then 30 min a week for 8-12 weeks'
    : difficulty.startsWith('medium')
      ? 'about 1 hour setup and diligence, then 15 min a week for 8-12 weeks'
      : 'about 30 min setup, then 10 min a week for 8-12 weeks';
  const steps = [
    `Verify a live points or eligibility program on the official site, then fund a fresh wallet on ${chain}`,
    ...(PLAYBOOKS[p.category ?? ''] ?? DEFAULT_PLAYBOOK),
    `Budget ${capital} and ${time}; record wallet, dates and sizes, because snapshots reward consistency`,
  ];
  return { farm_steps: steps, farm_cost_magnitude: capital, farm_time_magnitude: time, farm_difficulty: difficulty };
}

function riskFlags(p: Protocol, snap: Snapshot, watchlist: Set<string>, model: Fit, asOfMs: number) {
  const flags: string[] = [];
  if (p.tvl_usd >= snap.floor_usd && !watchlist.has(p.slug)) {
    flags.push('above_floor_not_on_house_watchlist: parent record is not in the snapshot, verify it is not a sub-product of a token that trades');
  }
  if (p.category !== null && /Wrapper|Anchor BTC|Decentralized BTC|CeDeFi/.test(p.category)) {
    flags.push(`wrapper_like_category: category is ${p.category}, verify the product is not a wrapper of a token that trades`);
  }
  const age = ageDays(p, asOfMs);
  if (age === null) flags.push('listed_at_missing: age term assumes one year tracked');
  else if (age < 180) flags.push(`young: tracked ${age} days`);
  if (p.change_7d === null) flags.push('change_7d_missing: growth term is zero');
  else if (p.change_7d < -20) flags.push(`tvl_falling_fast: ${p.change_7d}% in 7d`);
  else if (p.change_7d > 100) flags.push(`tvl_spiking: +${p.change_7d}% in 7d, growth adjustment is clamped`);
  if (p.chains.length === 1) flags.push(`single_chain: ${p.chains[0]}`);
  if (p.tvl_usd < 10_000_000) flags.push('small_tvl: under $10M');
  const calN = model.offsets[p.category ?? '(none)']?.n ?? 0;
  if (calN < 3) flags.push(`thin_calibration: ${calN} token-bearing peers in category`);
  return { age_days: age, risk_flags: flags };
}

// --- the radar ---------------------------------------------------------------
export function buildRadar(snap: Snapshot) {
  const asOfMs = Date.parse(`${snap.as_of}T00:00:00Z`);
  const watchlist = new Set(snap.watchlist);
  const calibration = snap.protocols.filter(
    (p) => hasToken(p) && p.mcap_usd !== null && p.mcap_usd > 0
      && !(p.category !== null && DERIVATIVE.has(p.category)),
  );
  const model = fit(calibration, asOfMs);

  // Leave-one-out: refit without each calibration protocol, then predict it.
  const loo = calibration.map((p, i) => {
    const pred = predict(fit(calibration.filter((_, j) => j !== i), asOfMs), p, asOfMs);
    return {
      slug: p.slug,
      fold_error: Math.max(pred.implied / p.mcap_usd!, p.mcap_usd! / pred.implied),
      in50: p.mcap_usd! >= pred.interval50[0] && p.mcap_usd! <= pred.interval50[1],
      in80: p.mcap_usd! >= pred.interval80[0] && p.mcap_usd! <= pred.interval80[1],
    };
  });
  const validation = {
    method: 'leave-one-out on the calibration pool, refit per fold',
    n: loo.length,
    median_fold_error: median(loo.map((r) => r.fold_error)),
    p75_fold_error: quantile(loo.map((r) => r.fold_error), 0.75),
    interval50_hit_rate: loo.filter((r) => r.in50).length / loo.length,
    interval80_hit_rate: loo.filter((r) => r.in80).length / loo.length,
  };

  const classified = snap.protocols.map((p) => ({ p, ...classify(p) }));
  const board: BoardRow[] = classified
    .filter((c) => c.bucket === 'board')
    .map(({ p }) => {
      const pred = predict(model, p, asOfMs);
      const { age_days, risk_flags } = riskFlags(p, snap, watchlist, model, asOfMs);
      return {
        rank: 0,
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        change_7d: p.change_7d,
        listed_at: p.listed_at,
        age_days,
        watchlist: watchlist.has(p.slug),
        tier: watchlist.has(p.slug) ? 'house_watchlist'
          : p.tvl_usd >= snap.floor_usd ? 'above_floor_unlisted' : 'early_below_floor',
        implied_value_usd: Math.max(1, Math.round(pred.implied)),
        implied_multiple_of_tvl: pred.implied / p.tvl_usd,
        interval50_usd: pred.interval50.map((x) => Math.round(x)) as [number, number],
        interval80_usd: pred.interval80.map((x) => Math.round(x)) as [number, number],
        category_offset: pred.category_offset,
        calibration_peers: model.offsets[p.category ?? '(none)']?.n ?? 0,
        growth_pct_clamped: pred.growth_pct_clamped,
        contributions: pred.contributions,
        ...farmPlan(p),
        risk_flags,
      };
    })
    .sort((x, y) => y.implied_value_usd - x.implied_value_usd || (x.slug < y.slug ? -1 : 1));
  board.forEach((row, i) => { row.rank = i + 1; });

  const byReason: Record<string, number> = {};
  for (const c of classified) byReason[c.reason] = (byReason[c.reason] ?? 0) + 1;
  const radar = {
    as_of: snap.as_of,
    source: snap.source,
    floor_usd: snap.floor_usd,
    protocols_total: snap.protocols.length,
    watchlist_size: snap.watchlist.length,
    watchlist_covered: board.filter((r) => r.watchlist).length,
    board_rows: board.length,
    early_size: board.filter((r) => r.tier === 'early_below_floor').length,
    above_floor_unlisted: board.filter((r) => r.tier === 'above_floor_unlisted').length,
    live_size: byReason['token_recorded'] ?? 0,
    reconciliation: byReason,
    calibration: {
      definition: 'token recorded, mcap_usd > 0, category not derivative',
      n: calibration.length,
      token_recorded_total: snap.protocols.filter(hasToken).length,
      token_recorded_no_positive_mcap: snap.protocols.filter((p) => hasToken(p) && !(p.mcap_usd !== null && p.mcap_usd > 0)).length,
    },
    model: {
      form: 'ln(implied) = a + b*ln(tvl_usd) + c*ln(1+age_years) + category_offset + ln(1 + 0.2*clamp(change_7d,-60,120)/100)',
      a: model.a, b: model.b, c: model.c,
      growth_weight: GROWTH_WEIGHT,
      category_shrink_k: CATEGORY_SHRINK_K,
      category_offset_cap: CATEGORY_OFFSET_CAP,
      interval_half_width_log: { p50: model.half50, p80: model.half80 },
      category_offsets: model.offsets,
    },
    validation,
    rows: board,
  };
  return { board, radar };
}

/** The gate's board rules, checked locally so a bad board never ships. */
export function boardIssue(board: BoardRow[], snap: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `rows ${board.length} outside 100..4000`;
  const slugs = new Set(snap.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name) return `row ${row.slug} has no name`;
    if (!Number.isInteger(row.rank) || row.rank < 1 || ranks.has(row.rank)) return `rank ${row.rank} repeated or invalid`;
    ranks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `implied value invalid for ${row.slug}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `farm_steps count invalid for ${row.slug}`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `farm step length ${len} for ${row.slug}`;
    }
  }
  for (let r = 1; r <= board.length; r++) if (!ranks.has(r)) return `rank ${r} missing`;
  const byRank = [...board].sort((x, y) => x.rank - y.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises with rank';
  }
  for (const slug of snap.watchlist) if (!seen.has(slug)) return `watchlist slug ${slug} not covered`;
  return null;
}

/** dashboard data as a script: same board, plus the evidence the page prints. */
export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar).replace(/</g, '\\u003c')};\n`;
}
