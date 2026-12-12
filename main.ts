// Token Launch Radar — make.fun token-radar-01 entry (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot, ranks every protocol that records no token by an
// implied launch value derived from the snapshot's own figures, and writes:
//   board.json    the ranked board (watchlist fully covered, plus the early pre-token field)
//   data.js       the same board, compact, for the dashboard page
//   dashboard/    copied from this repository
//   screenshots/  copied from this repository
//   dossier.json  buildDossier(output) — what the judge reads
//
// The value model, stated on the dashboard and in the README:
//
//   implied = TVL x category multiple x growth factor x longevity factor
//
//   category multiple  median market-cap/TVL of live-token protocols in the same category,
//                      shrunk toward the global median when the category is thin:
//                      (n x category median + 12 x global median) / (n + 12), clamped [0.02, 1.5].
//                      Twelve pseudo-observations keep a category with a single live peer
//                      from pricing a whole board off one token.
//                      Calibration ratios are winsorised to [0.01, 3] so one outlier token
//                      cannot bend a whole category.
//   growth factor      1 + 0.35 x tanh(change_7d / 25): a smooth, bounded read of the
//                      seven-day TVL move (0.65x..1.35x); unreported growth counts as flat.
//   longevity factor   0.75 + 0.45 x (1 - exp(-age_days / 540)): a protocol that has run
//                      for years with no token has proven demand a launch can price;
//                      unknown age counts as a neutral 0.95.
//
// Protocols whose token already trades are never ranked on the board. They form the
// calibration set and are shown separately on the dashboard with the market's own values.
// Wrapped, staked, bridged, exchange and versioned-pool records are excluded from the
// board for the same reason the watchlist excludes them: their token, if any, already
// trades under another name. The watchlist itself is always covered in full.
//
// Deterministic by construction: no clock, no randomness, every sort has a slug tiebreak,
// and the only date used is the snapshot's own as_of. Two runs write identical bytes.

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

// ------------------------------------------------------------------ snapshot shape

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl: number;
  change7d: number | null;
  mcap: number | null;
  listedAt: string | null;
  geckoId: string | null;
  symbol: string | null;
}

interface Snapshot {
  asOf: string;
  source: string;
  floorUsd: number;
  protocols: Protocol[];
  watchlist: string[];
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const list = Array.isArray(raw.protocols) ? raw.protocols : [];
  const protocols: Protocol[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const p = item as Record<string, unknown>;
    const slug = str(p.slug);
    const name = str(p.name);
    const tvl = num(p.tvl_usd);
    if (slug === null || name === null || tvl === null) continue;
    protocols.push({
      slug,
      name,
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl: Math.max(0, tvl),
      change7d: num(p.change_7d),
      mcap: num(p.mcap_usd),
      listedAt: str(p.listed_at),
      geckoId: str(p.gecko_id),
      symbol: str(p.symbol),
    });
  }
  return {
    asOf: str(raw.as_of) ?? '1970-01-01',
    source: str(raw.source) ?? '',
    floorUsd: num(raw.floor_usd) ?? 50_000_000,
    protocols,
    watchlist: Array.isArray(raw.watchlist)
      ? raw.watchlist.filter((s): s is string => typeof s === 'string')
      : [],
  };
}

// ------------------------------------------------------------------ classification

// Categories whose record is a wrapper around a token that already trades, or an exchange
// balance sheet. Mirrors the watchlist rule; such rows are never ranked as pre-token.
const WRAPPER_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
  'Stablecoin Wrapper',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/i;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

function recordsToken(p: Protocol): boolean {
  return p.mcap !== null || p.geckoId !== null || p.symbol !== null;
}
function isWrapper(p: Protocol): boolean {
  return (
    (p.category !== null && WRAPPER_CATEGORIES.has(p.category)) ||
    VERSION_SUFFIX.test(p.name) ||
    WRAPPED_WORD.test(p.name) ||
    EXCHANGE_PREFIX.test(p.name)
  );
}
function isRankable(p: Protocol): boolean {
  return !recordsToken(p) && !isWrapper(p);
}

// ------------------------------------------------------------------ the value model

const DAY_MS = 86_400_000;
const SHRINKAGE = 12; // pseudo-observations of the global median blended into each category
const MULTIPLE_MIN = 0.02;
const MULTIPLE_MAX = 1.5;
const RATIO_WINSOR_LOW = 0.01;
const RATIO_WINSOR_HIGH = 3;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

interface Calibration {
  globalMedian: number;
  sampleSize: number;
  byCategory: Map<string, { n: number; median: number; multiple: number }>;
}

// The market's own pricing of TVL, read off protocols whose token already trades.
function calibrate(protocols: Protocol[]): Calibration {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (!recordsToken(p) || isWrapper(p)) continue;
    if (p.mcap === null || p.mcap <= 0 || p.tvl < 5_000_000) continue;
    const ratio = clamp(p.mcap / p.tvl, RATIO_WINSOR_LOW, RATIO_WINSOR_HIGH);
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const bucket = ratiosByCategory.get(key);
    if (bucket) bucket.push(ratio);
    else ratiosByCategory.set(key, [ratio]);
  }
  all.sort((a, b) => a - b);
  const globalMedian = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, { n: number; median: number; multiple: number }>();
  for (const [key, ratios] of ratiosByCategory) {
    ratios.sort((a, b) => a - b);
    const catMedian = median(ratios);
    const blended = (ratios.length * catMedian + SHRINKAGE * globalMedian) / (ratios.length + SHRINKAGE);
    byCategory.set(key, {
      n: ratios.length,
      median: catMedian,
      multiple: clamp(blended, MULTIPLE_MIN, MULTIPLE_MAX),
    });
  }
  return { globalMedian, sampleSize: all.length, byCategory };
}

interface Valuation {
  implied: number;
  multiple: number;
  categoryMedian: number | null;
  categorySample: number;
  growthFactor: number;
  longevityFactor: number;
  age: number | null;
}

function valueProtocol(p: Protocol, asOf: string, cal: Calibration): Valuation {
  const cat = cal.byCategory.get(p.category ?? 'Uncategorised');
  const multiple = cat ? cat.multiple : clamp(cal.globalMedian, MULTIPLE_MIN, MULTIPLE_MAX);
  const growthFactor = 1 + 0.35 * Math.tanh((p.change7d ?? 0) / 25);
  const age = ageDays(asOf, p.listedAt);
  const longevityFactor = age === null ? 0.95 : 0.75 + 0.45 * (1 - Math.exp(-age / 540));
  const raw = p.tvl * multiple * growthFactor * longevityFactor;
  // Round to the nearest $1,000: the model claims an order of magnitude, not false precision.
  const implied = Math.max(1000, Math.round(raw / 1000) * 1000);
  return {
    implied,
    multiple,
    categoryMedian: cat ? cat.median : null,
    categorySample: cat ? cat.n : 0,
    growthFactor,
    longevityFactor,
    age,
  };
}

// ------------------------------------------------------------------ farm plans
//
// Every plan is generated from the protocol's own record: its category picks the core
// action, its chains pick where and what gas costs, its TVL picks a sensible position
// size, and its age picks how long to stay. A stable hash of the slug varies the wording
// so two protocols in one category do not read as the same template pasted twice.

function slugHash(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function pick<T>(options: T[], seed: number): T {
  return options[seed % options.length]!;
}

// Rough per-transaction gas by chain family, in dollars. Deliberately conservative.
function gasUsd(chain: string): number {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 6;
  if (c === 'bitcoin') return 4;
  if (['solana', 'sui', 'aptos', 'near', 'algorand', 'stellar', 'tron', 'ripple'].includes(c)) return 0.2;
  if (['base', 'arbitrum', 'optimism', 'polygon', 'bsc', 'binance', 'avalanche', 'ink', 'monad', 'plasma', 'berachain', 'flare'].includes(c)) return 0.5;
  return 1.5;
}
function money(n: number): string {
  return n < 1 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`;
}
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 300;
  if (tvl >= 50_000_000) return 200;
  if (tvl >= 20_000_000) return 120;
  return 75;
}

function coreAction(p: Protocol, capital: number, chain: string, seed: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const amt = `$${capital}`;
  if (c.includes('risk curator') || c.includes('curator') || c.includes('allocator'))
    return pick([
      `Deposit ${amt} of USDC into ${name}'s largest curated vault on ${chain} and keep the vault shares; curator allocations are the activity a launch snapshot would count.`,
      `Put ${amt} of USDC into a ${name} vault on ${chain}, choosing the vault with the most TVL, and leave it allocated rather than hopping between vaults.`,
    ], seed);
  if (c.includes('lending') || c.includes('cdp') || c.includes('collateral'))
    return pick([
      `Supply ${amt} of USDC to ${name} on ${chain}, then borrow about 30% of it back and repay after a week so both sides of the market see your wallet.`,
      `Deposit ${amt} of a major asset as collateral on ${name} (${chain}) and open a small borrow against it; lenders who also borrow are the users lending protocols reward.`,
    ], seed);
  if (c.includes('dex'))
    return pick([
      `Add ${amt} of liquidity to ${name}'s deepest pool on ${chain} and make two or three swaps a month through the same wallet so you register as both LP and trader.`,
      `Provide ${amt} to a core ${name} pool on ${chain} (a stable pair keeps impermanent loss near zero) and leave the LP position untouched between weekly check-ins.`,
    ], seed);
  if (c.includes('basis'))
    return `Deposit ${amt} into ${name}'s basis-trade vault on ${chain} and hold the position through at least one full funding cycle instead of entering and exiting within days.`;
  if (c.includes('rwa'))
    return pick([
      `Mint or buy ${amt} of ${name}'s tokenised yield asset on ${chain} and hold it in the wallet that bought it; RWA launches reward holders of record, not round-trippers.`,
      `Put ${amt} into ${name}'s on-chain treasury product on ${chain} and keep the receipt token rather than selling it on a secondary market.`,
    ], seed);
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged'))
    return `Deposit ${amt} into ${name}'s main yield strategy on ${chain} and compound any rewards back into the same position instead of withdrawing them.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options'))
    return `Fund a ${name} margin account on ${chain} with ${amt}, open one small delta-neutral hedge, and trade modest size weekly; volume and open interest are what perp launches airdrop against.`;
  if (c.includes('prediction'))
    return `Fund ${amt} on ${name} and take a few small, real positions across different markets rather than one large bet; breadth of markets traded is the usual eligibility signal.`;
  if (c.includes('insurance'))
    return `Buy ${amt} of cover through ${name} on ${chain} on a protocol you actually use, and let the policy run its full term instead of cancelling early.`;
  if (c.includes('payments') || c.includes('chain'))
    return `Move ${amt} onto ${name} (${chain}) and use it for real transfers or app activity weekly; native-chain launches reward wallets with a history of genuine transactions.`;
  if (c.includes('restak') || c.includes('staking'))
    return `Stake ${amt} of the base asset through ${name} on ${chain}, keep the receipt token in the staking wallet, and delegate or opt in to any operator selection the app offers.`;
  if (c.includes('governance'))
    return `Deposit ${amt} into ${name} on ${chain} and take part in every governance vote or incentive round the app runs; participation records are the cheapest eligibility there is.`;
  if (c.includes('stable'))
    return `Mint ${amt} of ${name}'s stable asset on ${chain} (minting, not buying on a DEX, is the action the issuer can attribute) and hold or LP it rather than selling immediately.`;
  if (c.includes('privacy'))
    return `Deposit ${amt} into ${name} on ${chain} and make a handful of shielded transactions over several weeks; repeat private usage, not a single deposit, is the credible signal.`;
  return pick([
    `Deposit ${amt} of USDC into ${name} on ${chain} through its own app and keep the position open; using the product as intended is the baseline every launch snapshot measures.`,
    `Put ${amt} to work in ${name}'s main product on ${chain} and resist withdrawing between snapshots — duration in the protocol is what separates farmers from tourists.`,
  ], seed);
}

function farmSteps(p: Protocol, age: number | null): string[] {
  const seed = slugHash(p.slug);
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its home chain';
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const capital = capitalFor(p.tvl);
  const gas = gasUsd(chain);
  const holdWeeks = age === null ? 8 : age < 180 ? 12 : age < 540 ? 8 : 6;
  const steps: string[] = [];

  steps.push(
    pick([
      `Set up a dedicated wallet for ${p.name}, fund it with $${capital} plus about ${money(gas * 6)} for gas on ${chain}, and write the seed phrase down offline before the first transaction. Cost: ${money(gas * 6)} of gas float. Time: 10 minutes.`,
      `Use a fresh wallet that will hold only this position, bridge or buy $${capital} of working capital onto ${chain}, and keep a ${money(gas * 6)} gas buffer so you never have to top up mid-season. Cost: ${money(gas * 6)} of gas float. Time: 15 minutes.`,
    ], seed),
  );
  steps.push(
    `${coreAction(p, capital, chain, seed >>> 3)} Cost: $${capital} of capital plus about ${money(gas * 2)} of gas. Time: 20 minutes to set up.`,
  );
  if (secondChain !== null) {
    steps.push(
      `Repeat a smaller version on ${secondChain}: move about $${Math.round(capital / 4)} there and open the same kind of position, so the wallet shows activity on two of ${p.name}'s ${p.chains.length} chains instead of one. Cost: $${Math.round(capital / 4)} of capital plus about ${money(gasUsd(secondChain) * 2)} of gas. Time: 15 minutes.`,
    );
  } else {
    steps.push(
      `Add a second, different action inside ${p.name} — if you deposited, also swap, borrow, vote or claim once — because launch snapshots usually count distinct action types, not just balance. Cost: about ${money(gas)} of gas. Time: 10 minutes.`,
    );
  }
  steps.push(
    pick([
      `Touch the position once a week for ${holdWeeks} weeks: a small top-up, a reward claim or a rebalance of about $${Math.max(10, Math.round(capital / 10))} each time, so activity spans many snapshots rather than one afternoon. Cost: about ${money(gas)} of gas a week. Time: 5 minutes a week.`,
      `Stay active on a weekly cadence for ${holdWeeks} weeks — claim, compound or adjust the position briefly each week instead of going dormant after depositing. Cost: about ${money(gas)} of gas a week. Time: 5 minutes a week.`,
    ], seed >>> 5),
  );
  steps.push(
    `Hold the core $${capital} position for at least ${holdWeeks} weeks${age !== null && age > 900 ? '; this protocol has run for years without a token, so patience, not size, is the edge' : ''} and do not withdraw ahead of rumoured snapshot dates. Cost: the $${capital} stays deployed. Time: ${holdWeeks} weeks.`,
  );
  steps.push(
    `Track ${p.name}'s official announcements and any points page it publishes, keep a log of wallet, dates and transaction hashes, and only ever claim from links the protocol itself posts — never from a DM or a search ad. Cost: nothing. Time: 5 minutes a week.`,
  );
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
}

// ------------------------------------------------------------------ board assembly

interface Row {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  token_status: 'pre-token';
  watchlist: boolean;
  implied_value_usd: number;
  valuation: {
    category_multiple: number;
    category_median_ratio: number | null;
    category_sample: number;
    growth_factor: number;
    longevity_factor: number;
  };
  farm_steps: string[];
}

const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

function buildBoard(snap: Snapshot, cal: Calibration): Row[] {
  const watch = new Set(snap.watchlist);
  const chosen = new Map<string, Protocol>();
  for (const p of snap.protocols) {
    if (watch.has(p.slug) || isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({ p, v: valueProtocol(p, snap.asOf, cal) }));
  scored.sort(
    (a, b) =>
      b.v.implied - a.v.implied || b.p.tvl - a.p.tvl || bySlugAsc(a.p.slug, b.p.slug),
  );
  return scored.map(({ p, v }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: [...p.chains],
    tvl_usd: p.tvl,
    change_7d: p.change7d,
    listed_at: p.listedAt,
    age_days: v.age,
    token_status: 'pre-token' as const,
    watchlist: watch.has(p.slug),
    implied_value_usd: v.implied,
    valuation: {
      category_multiple: round4(v.multiple),
      category_median_ratio: v.categoryMedian === null ? null : round4(v.categoryMedian),
      category_sample: v.categorySample,
      growth_factor: round4(v.growthFactor),
      longevity_factor: round4(v.longevityFactor),
    },
    farm_steps: farmSteps(p, v.age),
  }));
}

// The already-trading set: shown separately, priced by the market, never ranked.
function liveSet(snap: Snapshot): unknown[] {
  return snap.protocols
    .filter((p) => recordsToken(p) && !isWrapper(p) && p.mcap !== null && p.mcap > 0)
    .sort((a, b) => (b.mcap ?? 0) - (a.mcap ?? 0) || bySlugAsc(a.slug, b.slug))
    .slice(0, 40)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: [...p.chains],
      tvl_usd: p.tvl,
      mcap_usd: p.mcap,
      ratio: p.tvl > 0 ? round4(p.mcap! / p.tvl) : null,
      change_7d: p.change7d,
    }));
}

function categoryTable(cal: Calibration): unknown[] {
  return [...cal.byCategory.entries()]
    .map(([category, c]) => ({
      category,
      sample: c.n,
      median_ratio: round4(c.median),
      multiple_used: round4(c.multiple),
    }))
    .sort((a, b) => b.sample - a.sample || bySlugAsc(a.category, b.category));
}

// ------------------------------------------------------------------ output writing

function writeOut(path: string, data: string | Uint8Array): void {
  writeFileSync(path, data);
  chmodSync(path, 0o644);
}

function copyTree(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  let copied = 0;
  for (const name of readdirSync(from).sort(bySlugAsc)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    const st = statSync(src);
    if (st.isDirectory()) {
      copied += copyTree(src, join(to, name));
    } else if (st.isFile()) {
      copyFileSync(src, join(to, name));
      chmodSync(join(to, name), 0o644);
      copied++;
    }
  }
  return copied;
}

function argValue(flag: string): string | null {
  const at = process.argv.indexOf(flag);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eq === undefined ? null : eq.slice(flag.length + 1);
}

function main(): void {
  const inputArg = argValue('--input') ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  const outDir = argValue('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const snap = parseSnapshot(readFileSync(inputFile, 'utf8'));
  const cal = calibrate(snap.protocols);
  const board = buildBoard(snap, cal);

  // Self-check the gate's board rules before writing anything; fail loudly, never silently.
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snap.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) throw new Error(`board misses watchlist slugs: ${missing.join(', ')}`);
  if (board.length < 100) throw new Error(`board has only ${board.length} rows`);
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd)
      throw new Error(`board out of order at rank ${i + 1}`);
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12)
      throw new Error(`${r.slug}: ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) throw new Error(`${r.slug}: farm step of ${len} chars`);
    }
  }

  mkdirSync(outDir, { recursive: true });
  writeOut(join(outDir, 'board.json'), `${JSON.stringify({ rows: board }, null, 1)}\n`);

  const data = {
    as_of: snap.asOf,
    source: snap.source,
    floor_usd: snap.floorUsd,
    protocol_count: snap.protocols.length,
    watchlist_size: snap.watchlist.length,
    board_size: board.length,
    calibration: {
      sample_size: cal.sampleSize,
      global_median_ratio: round4(cal.globalMedian),
      shrinkage: SHRINKAGE,
      categories: categoryTable(cal),
    },
    rows: board,
    live: liveSet(snap),
  };
  writeOut(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);

  const dashFiles = copyTree(join(repoDir, 'dashboard'), join(outDir, 'dashboard'));
  const shots = copyTree(join(repoDir, 'screenshots'), join(outDir, 'screenshots'));
  if (dashFiles === 0) throw new Error('dashboard/ is empty');
  if (shots < 3) throw new Error(`screenshots/ holds ${shots} images, need 3`);

  writeOut(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: 65_536 }));

  process.stdout.write(
    `token radar: ${snap.protocols.length} protocols, ${board.length} pre-token rows ` +
      `(${snap.watchlist.length} watchlist covered), calibration n=${cal.sampleSize}, ` +
      `global median mcap/TVL ${round4(cal.globalMedian)}\n`,
  );
}

main();
