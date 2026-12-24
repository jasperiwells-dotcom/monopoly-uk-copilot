import { CHANCE_CARDS, COMMUNITY_CHEST_CARDS } from '../data/cards.ts';
import {
  BANK_TOTAL_HOTELS,
  BANK_TOTAL_HOUSES,
  COLOUR_GROUPS,
  GO_SALARY,
  GROUP_SPACES,
  JAIL_FINE,
  JAIL_SPACE_ID,
  UK_BOARD,
  getNearestStation,
  getNearestUtility,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../data/ukBoard.ts';
import { getPlayerNetWorth } from './rules.ts';
import type {
  GameState,
  PlayerWinStats,
  PropertyGroup,
  SimulationSummary,
} from '../types/game.ts';

// ─── Exported Option & Result Types ──────────────────────────────────────────

export interface SimulationOptions {
  iterations?: number;
  seed?: number;
  maxTurns?: number;
  onProgress?: (partial: SimulationSummary) => void;
  batchSize?: number;
}

export interface CounterfactualOptions {
  iterations?: number;
  seed?: number;
  maxTurns?: number;
}

export interface CounterfactualResult {
  baseWinProb: number;
  altWinProb: number;
  delta: number;
  confidenceMargin: number;
}

// ─── Static Encoded Board Tables (zero allocations in rollout loop) ──────────

const KIND_GO = 0;
const KIND_PROPERTY = 1;
const KIND_STATION = 2;
const KIND_UTILITY = 3;
const KIND_TAX = 4;
const KIND_CHANCE = 5;
const KIND_CC = 6;
const KIND_JAIL = 7;
const KIND_FREE_PARKING = 8;
const KIND_GO_TO_JAIL = 9;

const GROUP_ORDER: readonly PropertyGroup[] = [
  ...COLOUR_GROUPS,
  'station',
  'utility',
];
const GROUP_TO_IDX: Record<PropertyGroup, number> = {
  brown: 0,
  light_blue: 1,
  pink: 2,
  orange: 3,
  red: 4,
  yellow: 5,
  green: 6,
  dark_blue: 7,
  station: 8,
  utility: 9,
};
const GROUP_COUNT = 10;
const GROUP_SIZE = new Uint8Array(GROUP_COUNT);
const GROUP_SPACE_LIST: number[][] = [];
for (let g = 0; g < GROUP_COUNT; g += 1) {
  const ids = [...GROUP_SPACES[GROUP_ORDER[g]]];
  GROUP_SPACE_LIST.push(ids);
  GROUP_SIZE[g] = ids.length;
}

const SPACE_KIND = new Uint8Array(40);
const SPACE_GROUP = new Int8Array(40).fill(-1);
const SPACE_PRICE = new Int16Array(40);
const SPACE_HOUSE_COST = new Int16Array(40);
const SPACE_HALF_HOUSE = new Int16Array(40);
const SPACE_MORTGAGE = new Int16Array(40);
const SPACE_UNMORTGAGE = new Int16Array(40);
const SPACE_TRANSFER_FEE = new Int16Array(40);
const SPACE_TAX = new Int16Array(40);
const SPACE_RENTS = new Int16Array(40 * 6);
const NEAREST_STATION = new Uint8Array(40);
const NEAREST_UTILITY = new Uint8Array(40);
const STATION_RENTS = new Int16Array([25, 50, 100, 200]);

const OWNABLE_SPACE_IDS: number[] = [];
const COLOUR_SPACE_IDS: number[] = [];

for (let i = 0; i < 40; i += 1) {
  const s = UK_BOARD[i];
  NEAREST_STATION[i] = getNearestStation(i);
  NEAREST_UTILITY[i] = getNearestUtility(i);
  switch (s.kind) {
    case 'go':
      SPACE_KIND[i] = KIND_GO;
      break;
    case 'property':
      SPACE_KIND[i] = KIND_PROPERTY;
      OWNABLE_SPACE_IDS.push(i);
      COLOUR_SPACE_IDS.push(i);
      break;
    case 'station':
      SPACE_KIND[i] = KIND_STATION;
      OWNABLE_SPACE_IDS.push(i);
      break;
    case 'utility':
      SPACE_KIND[i] = KIND_UTILITY;
      OWNABLE_SPACE_IDS.push(i);
      break;
    case 'tax':
      SPACE_KIND[i] = KIND_TAX;
      SPACE_TAX[i] = s.taxAmount ?? 0;
      break;
    case 'chance':
      SPACE_KIND[i] = KIND_CHANCE;
      break;
    case 'community_chest':
      SPACE_KIND[i] = KIND_CC;
      break;
    case 'jail':
      SPACE_KIND[i] = KIND_JAIL;
      break;
    case 'free_parking':
      SPACE_KIND[i] = KIND_FREE_PARKING;
      break;
    case 'go_to_jail':
      SPACE_KIND[i] = KIND_GO_TO_JAIL;
      break;
  }
  if (s.group !== undefined) {
    SPACE_GROUP[i] = GROUP_TO_IDX[s.group];
  }
  if (s.price !== undefined) {
    SPACE_PRICE[i] = s.price;
    const m = mortgageValue(s);
    SPACE_MORTGAGE[i] = m;
    SPACE_UNMORTGAGE[i] = unmortgageCost(s);
    SPACE_TRANSFER_FEE[i] = mortgageTransferFee(s);
  }
  if (s.houseCost !== undefined) {
    SPACE_HOUSE_COST[i] = s.houseCost;
    SPACE_HALF_HOUSE[i] = Math.floor(s.houseCost / 2);
  }
  if (s.rents) {
    const base = i * 6;
    for (let h = 0; h < 6; h += 1) {
      SPACE_RENTS[base + h] = s.rents[h];
    }
  }
}

// Strategic priority multiplier per colour group (empirical UK landing ROI)
const GROUP_STRATEGIC_MULT = new Float64Array([
  0.82, // brown
  1.15, // light_blue
  1.12, // pink
  1.38, // orange (king of Monopoly!)
  1.28, // red
  1.18, // yellow
  0.96, // green
  1.10, // dark_blue
  1.05, // station
  0.55, // utility
]);

// ─── Static Encoded Card Tables (Chance 0..15, CC 16..31) ────────────────────

const EFF_MOVE_TO = 0;
const EFF_MOVE_REL = 1;
const EFF_NEAREST_STATION_2X = 2;
const EFF_NEAREST_UTILITY_10X = 3;
const EFF_GO_TO_JAIL = 4;
const EFF_CASH = 5;
const EFF_FROM_EACH = 6;
const EFF_TO_EACH = 7;
const EFF_REPAIRS = 8;
const EFF_GOOJF = 9;

const CARD_EFF_TYPE = new Uint8Array(32);
const CARD_PARAM1 = new Int16Array(32);
const CARD_PARAM2 = new Int16Array(32);
const CARD_ID_TO_IDX: Record<string, number> = {};
let CHANCE_GOOJF_IDX = 0;
let CC_GOOJF_IDX = 16;

const ALL_CARDS_ORDERED = [...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS];
for (let i = 0; i < ALL_CARDS_ORDERED.length; i += 1) {
  const c = ALL_CARDS_ORDERED[i];
  CARD_ID_TO_IDX[c.id] = i;
  const eff = c.effect;
  switch (eff.type) {
    case 'moveTo':
      CARD_EFF_TYPE[i] = EFF_MOVE_TO;
      CARD_PARAM1[i] = eff.spaceId;
      CARD_PARAM2[i] = eff.collectGoIfPassing ? 1 : 0;
      break;
    case 'moveRelative':
      CARD_EFF_TYPE[i] = EFF_MOVE_REL;
      CARD_PARAM1[i] = eff.delta;
      break;
    case 'nearestStation2x':
      CARD_EFF_TYPE[i] = EFF_NEAREST_STATION_2X;
      break;
    case 'nearestUtility10x':
      CARD_EFF_TYPE[i] = EFF_NEAREST_UTILITY_10X;
      break;
    case 'goToJail':
      CARD_EFF_TYPE[i] = EFF_GO_TO_JAIL;
      break;
    case 'cash':
      CARD_EFF_TYPE[i] = EFF_CASH;
      CARD_PARAM1[i] = eff.delta;
      break;
    case 'fromEachPlayer':
      CARD_EFF_TYPE[i] = EFF_FROM_EACH;
      CARD_PARAM1[i] = eff.amount;
      break;
    case 'toEachPlayer':
      CARD_EFF_TYPE[i] = EFF_TO_EACH;
      CARD_PARAM1[i] = eff.amount;
      break;
    case 'repairs':
      CARD_EFF_TYPE[i] = EFF_REPAIRS;
      CARD_PARAM1[i] = eff.perHouse;
      CARD_PARAM2[i] = eff.perHotel;
      break;
    case 'goojf':
      CARD_EFF_TYPE[i] = EFF_GOOJF;
      if (i < 16) CHANCE_GOOJF_IDX = i;
      else CC_GOOJF_IDX = i;
      break;
  }
}

// ─── Exact Steady-State UK Landing Distribution (computed once at load) ──────

const STEADY_STATE_PROBS = new Float64Array(40);
const STEADY_STATE_CDF = new Float64Array(40);

(function initSteadyState() {
  // 2d6 probabilities indexed by sum 0..12
  const diceP = new Float64Array(13);
  for (let d1 = 1; d1 <= 6; d1 += 1) {
    for (let d2 = 1; d2 <= 6; d2 += 1) {
      diceP[d1 + d2] += 1 / 36;
    }
  }

  // Exact steady-state approximation using 40 states + Go-to-Jail/Chance/CC redirects
  const applyRedirects = (dest: number, weight: number, out: Float64Array): void => {
    const kind = SPACE_KIND[dest];
    if (kind === KIND_GO_TO_JAIL) {
      out[JAIL_SPACE_ID] += weight;
      return;
    }
    if (kind === KIND_CHANCE) {
      // 16 Chance cards: 10 movement cards, 6 non-movement
      out[dest] += (weight * 6) / 16;
      out[0] += weight / 16; // GO
      out[24] += weight / 16; // Trafalgar
      out[39] += weight / 16; // Mayfair
      out[11] += weight / 16; // Pall Mall
      out[5] += weight / 16; // King's Cross
      out[JAIL_SPACE_ID] += weight / 16; // Jail
      out[NEAREST_STATION[dest]] += (weight * 2) / 16; // 2x Nearest Station
      out[NEAREST_UTILITY[dest]] += weight / 16; // Nearest Utility
      const back3 = (dest + 37) % 40;
      if (SPACE_KIND[back3] === KIND_CC) {
        applyRedirects(back3, weight / 16, out);
      } else {
        out[back3] += weight / 16;
      }
      return;
    }
    if (kind === KIND_CC) {
      // 16 Community Chest cards: GO, Jail, 14 stay
      out[dest] += (weight * 14) / 16;
      out[0] += weight / 16;
      out[JAIL_SPACE_ID] += weight / 16;
      return;
    }
    out[dest] += weight;
  };

  let cur = new Float64Array(40);
  let nxt = new Float64Array(40);
  cur.fill(1 / 40);

  // Triple-double probability approximation per turn ≈ 1/216
  const pTriple = 1 / 216;
  for (let iter = 0; iter < 60; iter += 1) {
    nxt.fill(0);
    for (let s = 0; s < 40; s += 1) {
      const p = cur[s];
      if (p <= 0) continue;
      if (s === JAIL_SPACE_ID) {
        // Short-stay blend: ~1/3 remain one turn in Jail on average
        nxt[JAIL_SPACE_ID] += p * 0.28;
        const leave = p * 0.72;
        for (let roll = 2; roll <= 12; roll += 1) {
          applyRedirects((s + roll) % 40, leave * diceP[roll], nxt);
        }
      } else {
        nxt[JAIL_SPACE_ID] += p * pTriple;
        const move = p * (1 - pTriple);
        for (let roll = 2; roll <= 12; roll += 1) {
          applyRedirects((s + roll) % 40, move * diceP[roll], nxt);
        }
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }

  let sum = 0;
  for (let i = 0; i < 40; i += 1) sum += cur[i];
  let acc = 0;
  for (let i = 0; i < 40; i += 1) {
    const p = cur[i] / sum;
    STEADY_STATE_PROBS[i] = p;
    acc += p;
    STEADY_STATE_CDF[i] = acc;
  }
  STEADY_STATE_CDF[39] = 1;
})();

// ─── Reusable Mutable Simulation Workspace ───────────────────────────────────

interface SimContext {
  playerCount: number;
  rngState: number;

  // Board state
  owner: Int8Array;
  houses: Uint8Array;
  mortgaged: Uint8Array;
  groupOwned: Uint8Array; // [p * 10 + g]
  bankHouses: number;
  bankHotels: number;
  unownedCount: number;
  tableMaxDanger: number;

  // Player state
  cash: Int32Array;
  pos: Uint8Array;
  inJail: Uint8Array;
  jailTurns: Uint8Array;
  doublesStreak: Uint8Array;
  goojf: Uint8Array;
  bankrupt: Uint8Array;
  activeCount: number;

  // Decks
  chanceDeck: Int8Array;
  chanceLen: number;
  chanceCursor: number;
  chanceDiscard: Int8Array;
  chanceDiscardLen: number;
  goojfChanceOwner: number; // -1 if in deck

  ccDeck: Int8Array;
  ccLen: number;
  ccCursor: number;
  ccDiscard: Int8Array;
  ccDiscardLen: number;
  goojfCcOwner: number; // -1 if in deck

  // Static per-player psychology parameters
  cashHoardBias: Float64Array;
  prestigeBias: Float64Array;
  auctionAggression: Float64Array;
  jailImpatience: Float64Array;
  tradeOpenness: Float64Array;
  bidLimits: Int32Array;
  netWorthBuf: Int32Array;

  // Initial snapshot arrays for ultra-fast reset per rollout
  initOwner: Int8Array;
  initHouses: Uint8Array;
  initMortgaged: Uint8Array;
  initGroupOwned: Uint8Array;
  initBankHouses: number;
  initBankHotels: number;
  initUnownedCount: number;
  initCash: Int32Array;
  initPos: Uint8Array;
  initPosKnown: Uint8Array;
  initInJail: Uint8Array;
  initJailTurns: Uint8Array;
  initDoublesStreak: Uint8Array;
  initGoojf: Uint8Array;
  initBankrupt: Uint8Array;
  initActiveCount: number;
  initStartPlayer: number;
  initChanceRem: Int8Array;
  initChanceRemLen: number;
  initChanceDis: Int8Array;
  initChanceDisLen: number;
  initGoojfChanceOwner: number;
  initCcRem: Int8Array;
  initCcRemLen: number;
  initCcDis: Int8Array;
  initCcDisLen: number;
  initGoojfCcOwner: number;
}

function createSimContext(state: GameState): SimContext {
  const P = state.players.length;
  const idToIdx = new Map<string, number>();
  for (let i = 0; i < P; i += 1) {
    idToIdx.set(state.players[i].id, i);
  }

  const initOwner = new Int8Array(40).fill(-1);
  const initHouses = new Uint8Array(40);
  const initMortgaged = new Uint8Array(40);
  const initGroupOwned = new Uint8Array(P * GROUP_COUNT);
  let housesInUse = 0;
  let hotelsInUse = 0;

  for (let i = 0; i < 40; i += 1) {
    const own = state.ownership[i];
    if (!own) continue;
    const pi = idToIdx.get(own.ownerId);
    if (pi === undefined) continue;
    initOwner[i] = pi;
    initHouses[i] = own.houses;
    initMortgaged[i] = own.mortgaged ? 1 : 0;
    const g = SPACE_GROUP[i];
    if (g >= 0) {
      initGroupOwned[pi * GROUP_COUNT + g] += 1;
    }
    if (own.houses === 5) hotelsInUse += 1;
    else if (own.houses > 0) housesInUse += own.houses;
  }

  const initCash = new Int32Array(P);
  const initPos = new Uint8Array(P);
  const initPosKnown = new Uint8Array(P);
  const initInJail = new Uint8Array(P);
  const initJailTurns = new Uint8Array(P);
  const initDoublesStreak = new Uint8Array(P);
  const initGoojf = new Uint8Array(P);
  const initBankrupt = new Uint8Array(P);
  const cashHoardBias = new Float64Array(P);
  const prestigeBias = new Float64Array(P);
  const auctionAggression = new Float64Array(P);
  const jailImpatience = new Float64Array(P);
  const tradeOpenness = new Float64Array(P);
  let initActiveCount = 0;

  for (let i = 0; i < P; i += 1) {
    const pl = state.players[i];
    initCash[i] = Math.round(pl.cash);
    if (pl.positionKnown && pl.position !== null) {
      initPos[i] = ((pl.position % 40) + 40) % 40;
      initPosKnown[i] = 1;
    } else {
      initPos[i] = 0;
      initPosKnown[i] = 0;
    }
    initInJail[i] = pl.inJail ? 1 : 0;
    initJailTurns[i] = pl.inJailTurns;
    initDoublesStreak[i] = pl.doublesStreak;
    initGoojf[i] = pl.goojfCards;
    initBankrupt[i] = pl.bankrupt ? 1 : 0;
    if (!pl.bankrupt) initActiveCount += 1;

    const psy = pl.psychology;
    cashHoardBias[i] = clamp01(psy.cashHoardBias);
    prestigeBias[i] = clamp01(psy.prestigeBias);
    auctionAggression[i] = clamp01(psy.auctionAggression);
    jailImpatience[i] = clamp01(psy.jailImpatience);
    tradeOpenness[i] = clamp01(psy.tradeOpenness);
  }

  // Encode Chance deck
  const initChanceRem = new Int8Array(16);
  let initChanceRemLen = 0;
  for (const cid of state.decks.chance.remaining) {
    const idx = CARD_ID_TO_IDX[cid];
    if (idx !== undefined && idx < 16) initChanceRem[initChanceRemLen++] = idx;
  }
  const initChanceDis = new Int8Array(16);
  let initChanceDisLen = 0;
  for (const cid of state.decks.chance.discard) {
    const idx = CARD_ID_TO_IDX[cid];
    if (idx !== undefined && idx < 16) initChanceDis[initChanceDisLen++] = idx;
  }
  const initGoojfChanceOwner = state.decks.chance.goojfHeldBy
    ? (idToIdx.get(state.decks.chance.goojfHeldBy) ?? -1)
    : -1;

  // Safeguard if deck state happened to be empty
  if (initChanceRemLen === 0 && initChanceDisLen === 0) {
    for (let i = 0; i < 16; i += 1) {
      if (i === CHANCE_GOOJF_IDX && initGoojfChanceOwner !== -1) continue;
      initChanceRem[initChanceRemLen++] = i;
    }
  }

  // Encode Community Chest deck
  const initCcRem = new Int8Array(16);
  let initCcRemLen = 0;
  for (const cid of state.decks.community_chest.remaining) {
    const idx = CARD_ID_TO_IDX[cid];
    if (idx !== undefined && idx >= 16) initCcRem[initCcRemLen++] = idx;
  }
  const initCcDis = new Int8Array(16);
  let initCcDisLen = 0;
  for (const cid of state.decks.community_chest.discard) {
    const idx = CARD_ID_TO_IDX[cid];
    if (idx !== undefined && idx >= 16) initCcDis[initCcDisLen++] = idx;
  }
  const initGoojfCcOwner = state.decks.community_chest.goojfHeldBy
    ? (idToIdx.get(state.decks.community_chest.goojfHeldBy) ?? -1)
    : -1;

  if (initCcRemLen === 0 && initCcDisLen === 0) {
    for (let i = 16; i < 32; i += 1) {
      if (i === CC_GOOJF_IDX && initGoojfCcOwner !== -1) continue;
      initCcRem[initCcRemLen++] = i;
    }
  }

  return {
    playerCount: P,
    rngState: 1,
    owner: new Int8Array(40),
    houses: new Uint8Array(40),
    mortgaged: new Uint8Array(40),
    groupOwned: new Uint8Array(P * GROUP_COUNT),
    bankHouses: Math.max(0, BANK_TOTAL_HOUSES - housesInUse),
    bankHotels: Math.max(0, BANK_TOTAL_HOTELS - hotelsInUse),
    unownedCount: 0,
    tableMaxDanger: 0,
    cash: new Int32Array(P),
    pos: new Uint8Array(P),
    inJail: new Uint8Array(P),
    jailTurns: new Uint8Array(P),
    doublesStreak: new Uint8Array(P),
    goojf: new Uint8Array(P),
    bankrupt: new Uint8Array(P),
    activeCount: initActiveCount,
    chanceDeck: new Int8Array(16),
    chanceLen: 0,
    chanceCursor: 0,
    chanceDiscard: new Int8Array(16),
    chanceDiscardLen: 0,
    goojfChanceOwner: -1,
    ccDeck: new Int8Array(16),
    ccLen: 0,
    ccCursor: 0,
    ccDiscard: new Int8Array(16),
    ccDiscardLen: 0,
    goojfCcOwner: -1,
    cashHoardBias,
    prestigeBias,
    auctionAggression,
    jailImpatience,
    tradeOpenness,
    bidLimits: new Int32Array(P),
    netWorthBuf: new Int32Array(P),
    initOwner,
    initHouses,
    initMortgaged,
    initGroupOwned,
    initBankHouses: Math.max(0, BANK_TOTAL_HOUSES - housesInUse),
    initBankHotels: Math.max(0, BANK_TOTAL_HOTELS - hotelsInUse),
    initUnownedCount: OWNABLE_SPACE_IDS.filter((id) => initOwner[id] < 0).length,
    initCash,
    initPos,
    initPosKnown,
    initInJail,
    initJailTurns,
    initDoublesStreak,
    initGoojf,
    initBankrupt,
    initActiveCount,
    initStartPlayer: Math.max(0, Math.min(Math.max(0, P - 1), state.currentPlayerIndex)),
    initChanceRem,
    initChanceRemLen,
    initChanceDis,
    initChanceDisLen,
    initGoojfChanceOwner,
    initCcRem,
    initCcRemLen,
    initCcDis,
    initCcDisLen,
    initGoojfCcOwner,
  };
}

// ─── Inline Fast Seeded PRNG (Mulberry32) ────────────────────────────────────

function nextRand(ctx: SimContext): number {
  let t = (ctx.rngState = (ctx.rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function nextDie(ctx: SimContext): number {
  return ((nextRand(ctx) * 6) | 0) + 1;
}

function shufflePrefix(ctx: SimContext, arr: Int8Array, len: number): void {
  for (let i = len - 1; i > 0; i -= 1) {
    const j = (nextRand(ctx) * (i + 1)) | 0;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

function sampleSteadyStateSquare(ctx: SimContext): number {
  const r = nextRand(ctx);
  let lo = 0;
  let hi = 39;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (STEADY_STATE_CDF[mid] < r) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hashSeed(baseSeed: number, iter: number): number {
  let h = (baseSeed ^ Math.imul(iter + 1, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// ─── Rollout Reset ───────────────────────────────────────────────────────────

function resetRollout(ctx: SimContext, seed: number): void {
  ctx.rngState = seed;
  ctx.owner.set(ctx.initOwner);
  ctx.houses.set(ctx.initHouses);
  ctx.mortgaged.set(ctx.initMortgaged);
  ctx.groupOwned.set(ctx.initGroupOwned);
  ctx.bankHouses = ctx.initBankHouses;
  ctx.bankHotels = ctx.initBankHotels;
  ctx.unownedCount = ctx.initUnownedCount;
  ctx.tableMaxDanger = 0;

  ctx.cash.set(ctx.initCash);
  ctx.inJail.set(ctx.initInJail);
  ctx.jailTurns.set(ctx.initJailTurns);
  ctx.doublesStreak.set(ctx.initDoublesStreak);
  ctx.goojf.set(ctx.initGoojf);
  ctx.bankrupt.set(ctx.initBankrupt);
  ctx.activeCount = ctx.initActiveCount;

  const P = ctx.playerCount;
  for (let i = 0; i < P; i += 1) {
    if (ctx.initPosKnown[i]) {
      ctx.pos[i] = ctx.initPos[i];
    } else if (!ctx.initBankrupt[i]) {
      ctx.pos[i] = sampleSteadyStateSquare(ctx);
    } else {
      ctx.pos[i] = 0;
    }
  }

  // Copy and shuffle remaining decks (exact unseen cards only!)
  ctx.chanceLen = ctx.initChanceRemLen;
  for (let i = 0; i < ctx.chanceLen; i += 1) ctx.chanceDeck[i] = ctx.initChanceRem[i];
  shufflePrefix(ctx, ctx.chanceDeck, ctx.chanceLen);
  ctx.chanceCursor = 0;
  ctx.chanceDiscardLen = ctx.initChanceDisLen;
  for (let i = 0; i < ctx.chanceDiscardLen; i += 1) ctx.chanceDiscard[i] = ctx.initChanceDis[i];
  ctx.goojfChanceOwner = ctx.initGoojfChanceOwner;

  ctx.ccLen = ctx.initCcRemLen;
  for (let i = 0; i < ctx.ccLen; i += 1) ctx.ccDeck[i] = ctx.initCcRem[i];
  shufflePrefix(ctx, ctx.ccDeck, ctx.ccLen);
  ctx.ccCursor = 0;
  ctx.ccDiscardLen = ctx.initCcDisLen;
  for (let i = 0; i < ctx.ccDiscardLen; i += 1) ctx.ccDiscard[i] = ctx.initCcDis[i];
  ctx.goojfCcOwner = ctx.initGoojfCcOwner;

  if (ctx.bankHouses !== BANK_TOTAL_HOUSES || ctx.bankHotels !== BANK_TOTAL_HOTELS) {
    refreshTableDanger(ctx);
  }
}

function refreshTableDanger(ctx: SimContext): void {
  if (ctx.bankHouses === BANK_TOTAL_HOUSES && ctx.bankHotels === BANK_TOTAL_HOTELS) {
    ctx.tableMaxDanger = 0;
    return;
  }
  let danger = 0;
  for (let i = 0; i < COLOUR_SPACE_IDS.length; i += 1) {
    const id = COLOUR_SPACE_IDS[i];
    if (ctx.owner[id] < 0 || ctx.mortgaged[id]) continue;
    const h = ctx.houses[id];
    if (h >= 2) {
      const r = SPACE_RENTS[id * 6 + h];
      if (r > danger) danger = r;
    }
  }
  ctx.tableMaxDanger = danger;
}

// ─── Official UK Rules Helpers (in-place on SimContext) ──────────────────────

function ownsMonopoly(ctx: SimContext, p: number, g: number): boolean {
  return ctx.groupOwned[p * GROUP_COUNT + g] === GROUP_SIZE[g];
}

function groupHasAnyMortgage(ctx: SimContext, g: number): boolean {
  const ids = GROUP_SPACE_LIST[g];
  for (let i = 0; i < ids.length; i += 1) {
    if (ctx.mortgaged[ids[i]]) return true;
  }
  return false;
}

function groupHasAnyBuilding(ctx: SimContext, g: number): boolean {
  const ids = GROUP_SPACE_LIST[g];
  for (let i = 0; i < ids.length; i += 1) {
    if (ctx.houses[ids[i]] > 0) return true;
  }
  return false;
}

function calcRentFast(
  ctx: SimContext,
  spaceId: number,
  diceRoll: number,
  chanceStation2x: boolean,
  chanceUtility10x: boolean,
): number {
  const own = ctx.owner[spaceId];
  if (own < 0 || ctx.mortgaged[spaceId]) return 0;
  const kind = SPACE_KIND[spaceId];
  if (kind === KIND_PROPERTY) {
    const h = ctx.houses[spaceId];
    if (h > 0) return SPACE_RENTS[spaceId * 6 + h];
    const base = SPACE_RENTS[spaceId * 6];
    const g = SPACE_GROUP[spaceId];
    // Official UK rule: 2x unimproved monopoly rent applies even if a sibling deed is mortgaged
    return ownsMonopoly(ctx, own, g) ? base * 2 : base;
  }
  if (kind === KIND_STATION) {
    const cnt = ctx.groupOwned[own * GROUP_COUNT + 8];
    if (cnt <= 0) return 0;
    const base = STATION_RENTS[cnt > 4 ? 3 : cnt - 1];
    return chanceStation2x ? base * 2 : base;
  }
  if (kind === KIND_UTILITY) {
    const cnt = ctx.groupOwned[own * GROUP_COUNT + 9];
    if (cnt <= 0) return 0;
    return chanceUtility10x || cnt >= 2 ? diceRoll * 10 : diceRoll * 4;
  }
  return 0;
}

function computePlayerNetWorth(ctx: SimContext, p: number): number {
  if (ctx.bankrupt[p]) return 0;
  let total = ctx.cash[p] + ctx.goojf[p] * 40;
  for (let i = 0; i < OWNABLE_SPACE_IDS.length; i += 1) {
    const id = OWNABLE_SPACE_IDS[i];
    if (ctx.owner[id] !== p) continue;
    const price = SPACE_PRICE[id];
    total += ctx.mortgaged[id] ? price - SPACE_MORTGAGE[id] : price;
    const h = ctx.houses[id];
    if (h > 0) total += h * SPACE_HOUSE_COST[id];
  }
  return total;
}

function computeCashReserve(ctx: SimContext, p: number): number {
  const base = 110 + ctx.cashHoardBias[p] * 240;
  const danger = ctx.tableMaxDanger;
  if (danger === 0) return base | 0;
  const riskAdd = Math.min(350, danger * (0.28 + ctx.cashHoardBias[p] * 0.25));
  return (base + riskAdd) | 0;
}

function hasLethalMonopolies(ctx: SimContext, p: number): boolean {
  // Fast exit when fewer than 2 buildings exist anywhere on the board
  if (
    BANK_TOTAL_HOUSES - ctx.bankHouses + (BANK_TOTAL_HOTELS - ctx.bankHotels) <
    2
  ) {
    return false;
  }
  let dangerousCount = 0;
  for (let i = 0; i < COLOUR_SPACE_IDS.length; i += 1) {
    const id = COLOUR_SPACE_IDS[i];
    const own = ctx.owner[id];
    if (own < 0 || own === p || ctx.mortgaged[id]) continue;
    const h = ctx.houses[id];
    if (h >= 3) dangerousCount += 1;
    else if (h >= 2 && SPACE_RENTS[id * 6 + h] >= 220) dangerousCount += 1;
    if (dangerousCount >= 2) return true;
  }
  return false;
}

function returnGoojfToDeck(ctx: SimContext, p: number): void {
  if (ctx.goojfChanceOwner === p) {
    ctx.goojfChanceOwner = -1;
    if (ctx.chanceDiscardLen < 16) ctx.chanceDiscard[ctx.chanceDiscardLen++] = CHANCE_GOOJF_IDX;
  }
  if (ctx.goojfCcOwner === p) {
    ctx.goojfCcOwner = -1;
    if (ctx.ccDiscardLen < 16) ctx.ccDiscard[ctx.ccDiscardLen++] = CC_GOOJF_IDX;
  }
  ctx.goojf[p] = 0;
}

function consumeOneGoojf(ctx: SimContext, p: number): boolean {
  if (ctx.goojf[p] <= 0) return false;
  if (ctx.goojfChanceOwner === p) {
    ctx.goojfChanceOwner = -1;
    if (ctx.chanceDiscardLen < 16) ctx.chanceDiscard[ctx.chanceDiscardLen++] = CHANCE_GOOJF_IDX;
    ctx.goojf[p] -= 1;
    return true;
  }
  if (ctx.goojfCcOwner === p) {
    ctx.goojfCcOwner = -1;
    if (ctx.ccDiscardLen < 16) ctx.ccDiscard[ctx.ccDiscardLen++] = CC_GOOJF_IDX;
    ctx.goojf[p] -= 1;
    return true;
  }
  ctx.goojf[p] -= 1;
  return true;
}

function sendToJail(ctx: SimContext, p: number): void {
  ctx.pos[p] = JAIL_SPACE_ID;
  ctx.inJail[p] = 1;
  ctx.jailTurns[p] = 0;
  ctx.doublesStreak[p] = 0;
}

// ─── Smart Liquidation (respects even selling & exact hotel downgrade lock) ──

function liquidateToZero(ctx: SimContext, p: number): void {
  if (ctx.cash[p] >= 0) return;

  // Phase 1: Mortgage unbuilt utilities first
  for (let i = 0; i < 2 && ctx.cash[p] < 0; i += 1) {
    const id = GROUP_SPACE_LIST[9][i];
    if (ctx.owner[id] === p && !ctx.mortgaged[id]) {
      ctx.mortgaged[id] = 1;
      ctx.cash[p] += SPACE_MORTGAGE[id];
    }
  }

  // Phase 2: Mortgage lone non-monopoly colour streets (lowest strategic value first)
  if (ctx.cash[p] < 0) {
    for (let g = 0; g < 8 && ctx.cash[p] < 0; g += 1) {
      if (ownsMonopoly(ctx, p, g)) continue;
      const ids = GROUP_SPACE_LIST[g];
      for (let i = 0; i < ids.length && ctx.cash[p] < 0; i += 1) {
        const id = ids[i];
        if (ctx.owner[id] === p && !ctx.mortgaged[id]) {
          // Prefer mortgaging singletons that don't have a partner first
          if (ctx.groupOwned[p * GROUP_COUNT + g] === 1) {
            ctx.mortgaged[id] = 1;
            ctx.cash[p] += SPACE_MORTGAGE[id];
          }
        }
      }
    }
  }

  // Phase 3: Mortgage remaining non-monopoly colour streets
  if (ctx.cash[p] < 0) {
    for (let g = 0; g < 8 && ctx.cash[p] < 0; g += 1) {
      if (ownsMonopoly(ctx, p, g)) continue;
      const ids = GROUP_SPACE_LIST[g];
      for (let i = 0; i < ids.length && ctx.cash[p] < 0; i += 1) {
        const id = ids[i];
        if (ctx.owner[id] === p && !ctx.mortgaged[id]) {
          ctx.mortgaged[id] = 1;
          ctx.cash[p] += SPACE_MORTGAGE[id];
        }
      }
    }
  }

  // Phase 4: Mortgage stations
  if (ctx.cash[p] < 0) {
    const ids = GROUP_SPACE_LIST[8];
    for (let i = 0; i < ids.length && ctx.cash[p] < 0; i += 1) {
      const id = ids[i];
      if (ctx.owner[id] === p && !ctx.mortgaged[id]) {
        ctx.mortgaged[id] = 1;
        ctx.cash[p] += SPACE_MORTGAGE[id];
      }
    }
  }

  // Phase 5: Sell houses/hotels evenly from weakest monopolies first (strict hotel downgrade lock!)
  let safety = 0;
  while (ctx.cash[p] < 0 && safety < 200) {
    safety += 1;
    let bestSpace = -1;
    let bestScore = Infinity;
    let bestDrop = 1;

    for (let g = 0; g < 8; g += 1) {
      if (!ownsMonopoly(ctx, p, g)) continue;
      const ids = GROUP_SPACE_LIST[g];
      let maxH = 0;
      for (let i = 0; i < ids.length; i += 1) {
        const h = ctx.houses[ids[i]];
        if (h > maxH) maxH = h;
      }
      if (maxH === 0) continue;

      const score = GROUP_STRATEGIC_MULT[g] * (1 + (maxH >= 3 ? 0.25 : 0));
      if (score >= bestScore) continue;

      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        if (ctx.houses[id] === maxH) {
          let drop = 1;
          if (maxH === 5 && ctx.bankHouses < 4) {
            // Hotel downgrade lock: cannot replace with 4 houses; must sell down to bankHouses (or 0)
            drop = 5 - ctx.bankHouses;
          }
          bestScore = score;
          bestSpace = id;
          bestDrop = drop;
          break;
        }
      }
    }

    if (bestSpace < 0) break;

    const curH = ctx.houses[bestSpace];
    const targetH = curH - bestDrop;
    ctx.houses[bestSpace] = targetH;
    ctx.cash[p] += bestDrop * SPACE_HALF_HOUSE[bestSpace];
    if (curH === 5) {
      ctx.bankHotels += 1;
      ctx.bankHouses -= targetH;
    } else {
      ctx.bankHouses += bestDrop;
    }
    if (SPACE_RENTS[bestSpace * 6 + curH] >= ctx.tableMaxDanger) {
      refreshTableDanger(ctx);
    }
  }

  // Phase 6: Mortgage unbuilt monopoly streets (must have 0 buildings in colour set)
  if (ctx.cash[p] < 0) {
    for (let g = 0; g < 8 && ctx.cash[p] < 0; g += 1) {
      if (!ownsMonopoly(ctx, p, g) || groupHasAnyBuilding(ctx, g)) continue;
      const ids = GROUP_SPACE_LIST[g];
      for (let i = 0; i < ids.length && ctx.cash[p] < 0; i += 1) {
        const id = ids[i];
        if (ctx.owner[id] === p && !ctx.mortgaged[id]) {
          ctx.mortgaged[id] = 1;
          ctx.cash[p] += SPACE_MORTGAGE[id];
        }
      }
    }
  }
}

function handleBankruptcy(ctx: SimContext, p: number, creditor: number): void {
  if (ctx.bankrupt[p]) return;
  const shortfall = ctx.cash[p] < 0 ? -ctx.cash[p] : 0;
  ctx.cash[p] = 0;
  ctx.bankrupt[p] = 1;
  ctx.activeCount -= 1;

  if (creditor >= 0 && !ctx.bankrupt[creditor]) {
    // Refund any unpayable debt from creditor's cash (money conservation!)
    ctx.cash[creditor] -= shortfall;

    // Transfer GOOJF cards
    if (ctx.goojfChanceOwner === p) ctx.goojfChanceOwner = creditor;
    if (ctx.goojfCcOwner === p) ctx.goojfCcOwner = creditor;
    ctx.goojf[creditor] += ctx.goojf[p];
    ctx.goojf[p] = 0;

    // Transfer all deeds (all buildings were already sold during liquidation)
    let transferFees = 0;
    for (let i = 0; i < OWNABLE_SPACE_IDS.length; i += 1) {
      const id = OWNABLE_SPACE_IDS[i];
      if (ctx.owner[id] !== p) continue;
      const g = SPACE_GROUP[id];
      ctx.owner[id] = creditor;
      ctx.houses[id] = 0;
      ctx.groupOwned[p * GROUP_COUNT + g] -= 1;
      ctx.groupOwned[creditor * GROUP_COUNT + g] += 1;
      if (ctx.mortgaged[id]) {
        transferFees += SPACE_TRANSFER_FEE[id];
      }
    }

    if (transferFees > 0) {
      ctx.cash[creditor] -= transferFees;
      if (ctx.cash[creditor] < 0) {
        liquidateToZero(ctx, creditor);
        if (ctx.cash[creditor] < 0 && ctx.activeCount > 1) {
          handleBankruptcy(ctx, creditor, -1);
        }
      }
    }
  } else {
    // Bankrupt to Bank: return GOOJF to deck, unmortgage & auction every property
    returnGoojfToDeck(ctx, p);
    const toAuction: number[] = [];
    for (let i = 0; i < OWNABLE_SPACE_IDS.length; i += 1) {
      const id = OWNABLE_SPACE_IDS[i];
      if (ctx.owner[id] !== p) continue;
      const g = SPACE_GROUP[id];
      ctx.owner[id] = -1;
      ctx.houses[id] = 0;
      ctx.mortgaged[id] = 0;
      ctx.groupOwned[p * GROUP_COUNT + g] -= 1;
      ctx.unownedCount += 1;
      toAuction.push(id);
    }
    if (ctx.activeCount > 1) {
      for (let i = 0; i < toAuction.length; i += 1) {
        runAuction(ctx, toAuction[i]);
      }
    }
  }
}

function chargePlayer(ctx: SimContext, p: number, amount: number, creditor: number): boolean {
  if (amount <= 0) return true;
  ctx.cash[p] -= amount;
  if (creditor >= 0) ctx.cash[creditor] += amount;
  if (ctx.cash[p] >= 0) return true;

  liquidateToZero(ctx, p);
  if (ctx.cash[p] >= 0) return true;

  handleBankruptcy(ctx, p, creditor);
  return false;
}

// ─── Bot Bidding, Buying & Mandatory Auctions ────────────────────────────────

function estimatePropertyWtp(ctx: SimContext, p: number, spaceId: number, forAuction: boolean): number {
  const price = SPACE_PRICE[spaceId];
  const g = SPACE_GROUP[spaceId];
  if (g < 0) return 0;

  let value = price * (forAuction ? 0.92 : 1.0);
  const ownedByMe = ctx.groupOwned[p * GROUP_COUNT + g];
  const gSize = GROUP_SIZE[g];

  if (g < 8) {
    // Completes own colour monopoly!
    if (ownedByMe === gSize - 1) {
      value *= 1.55 + ctx.auctionAggression[p] * 0.35;
    } else {
      // Blocks an opponent monopoly!
      let oppNear = false;
      for (let op = 0; op < ctx.playerCount; op += 1) {
        if (op === p || ctx.bankrupt[op]) continue;
        if (ctx.groupOwned[op * GROUP_COUNT + g] === gSize - 1) {
          oppNear = true;
          break;
        }
      }
      if (oppNear) {
        value *= 1.32 + ctx.auctionAggression[p] * 0.28;
      } else if (ownedByMe > 0) {
        value *= 1.12;
      }
    }
    // Orange / Red strategic premium
    value *= 0.9 + 0.16 * GROUP_STRATEGIC_MULT[g];
    // Dark Blue / Green prestige bias
    if (g === 7 || g === 6) {
      value *= 0.94 + ctx.prestigeBias[p] * 0.32;
    }
  } else if (g === 8) {
    // Station synergy
    if (ownedByMe === 3) value *= 1.45;
    else if (ownedByMe === 2) value *= 1.25;
    else if (ownedByMe === 1) value *= 1.08;
    else value *= 0.95;
  } else {
    // Utility
    value *= ownedByMe === 1 ? 0.85 : 0.68;
  }

  // Psychology: aggression vs cash hoarding
  if (forAuction) {
    value *= 0.84 + ctx.auctionAggression[p] * 0.34;
  }
  const reserve = (computeCashReserve(ctx, p) * 0.35) | 0;
  const maxSpend = ctx.cash[p] - (ownedByMe === gSize - 1 ? 0 : reserve);
  if (maxSpend <= 0) return ctx.cash[p] >= 1 && ownedByMe === gSize - 1 ? ctx.cash[p] : 0;
  return Math.min(ctx.cash[p], Math.max(1, value | 0));
}

function runAuction(ctx: SimContext, spaceId: number): void {
  const P = ctx.playerCount;
  const limits = ctx.bidLimits;
  let winner = -1;
  let best = 0;
  let second = 0;
  let tieCount = 0;

  for (let i = 0; i < P; i += 1) {
    if (ctx.bankrupt[i] || ctx.cash[i] < 1) {
      limits[i] = 0;
      continue;
    }
    const wtp = estimatePropertyWtp(ctx, i, spaceId, true);
    // Small random bid noise for realistic variation
    const noisy = wtp > 10 ? Math.max(1, (wtp * (0.94 + nextRand(ctx) * 0.12)) | 0) : wtp;
    const capped = Math.min(ctx.cash[i], noisy);
    limits[i] = capped;

    if (capped > best) {
      second = best;
      best = capped;
      winner = i;
      tieCount = 1;
    } else if (capped === best && capped > 0) {
      tieCount += 1;
      if (nextRand(ctx) * tieCount < 1) {
        second = best;
        winner = i;
      } else if (capped > second) {
        second = capped;
      }
    } else if (capped > second) {
      second = capped;
    }
  }

  if (winner < 0 || best < 1) return;
  const price = second > 0 ? Math.min(best, second + 5) : Math.max(1, Math.min(best, (SPACE_PRICE[spaceId] * 0.35) | 0));
  ctx.cash[winner] -= price;
  ctx.owner[spaceId] = winner;
  ctx.mortgaged[spaceId] = 0;
  ctx.houses[spaceId] = 0;
  ctx.groupOwned[winner * GROUP_COUNT + SPACE_GROUP[spaceId]] += 1;
  ctx.unownedCount -= 1;
}

function decideBuyProperty(ctx: SimContext, p: number, spaceId: number): boolean {
  const price = SPACE_PRICE[spaceId];
  if (ctx.cash[p] < price) return false;
  const g = SPACE_GROUP[spaceId];
  const ownedByMe = ctx.groupOwned[p * GROUP_COUNT + g];
  const gSize = GROUP_SIZE[g];

  // Always buy monopoly-completing property if affordable
  if (g < 8 && ownedByMe === gSize - 1) return true;

  // Always buy early game if leaves reasonable cushion
  const reserve = (ctx.unownedCount > 10 ? 50 + ctx.cashHoardBias[p] * 140 : 120 + ctx.cashHoardBias[p] * 180) | 0;
  if (ctx.cash[p] - price >= reserve) return true;

  // Willing to stretch for blocking or high-prestige/orange properties
  let oppNear = false;
  if (g < 8) {
    for (let op = 0; op < ctx.playerCount; op += 1) {
      if (op === p || ctx.bankrupt[op]) continue;
      if (ctx.groupOwned[op * GROUP_COUNT + g] === gSize - 1) {
        oppNear = true;
        break;
      }
    }
  }
  if (oppNear && ctx.cash[p] - price >= 40) return true;
  if ((g === 7 || g === 6) && ctx.prestigeBias[p] > 0.65 && ctx.cash[p] - price >= 50) return true;
  if (g === 8 && ownedByMe >= 1 && ctx.cash[p] - price >= 60) return true;

  return false;
}

// ─── Bot Management: Unmortgage, Build Houses, Opportunistic Swaps ───────────

function manageAssets(ctx: SimContext, p: number): void {
  if (ctx.cash[p] < 40) return;
  const base = p * GROUP_COUNT;
  let hasMono = false;
  for (let g = 0; g < 8; g += 1) {
    if (ctx.groupOwned[base + g] === GROUP_SIZE[g]) {
      hasMono = true;
      break;
    }
  }
  const canCheckStations = ctx.groupOwned[base + 8] > 0 && ctx.cash[p] > 420;
  if (!hasMono && !canCheckStations) return;

  const reserve = computeCashReserve(ctx, p);
  const isShark = ctx.cashHoardBias[p] < 0.38;

  if (hasMono) {
    // 1. Unmortgage monopoly properties first so building unlocks
    for (let g = 0; g < 8; g += 1) {
      if (ctx.groupOwned[base + g] !== GROUP_SIZE[g] || !groupHasAnyMortgage(ctx, g)) continue;
      const ids = GROUP_SPACE_LIST[g];
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        if (!ctx.mortgaged[id]) continue;
        const cost = SPACE_UNMORTGAGE[id];
        if (ctx.cash[p] - cost >= reserve * 0.5) {
          ctx.cash[p] -= cost;
          ctx.mortgaged[id] = 0;
        }
      }
    }

    // 2. Build houses evenly respecting 32-house / 12-hotel scarcity
    let buildIter = 0;
    while (buildIter < 18) {
      buildIter += 1;
      let bestSpace = -1;
      let bestScore = -1;
      let bestCost = 0;
      let bestIsHotel = false;

      for (let g = 0; g < 8; g += 1) {
        if (!ownsMonopoly(ctx, p, g) || groupHasAnyMortgage(ctx, g)) continue;
        const ids = GROUP_SPACE_LIST[g];
        const hc = SPACE_HOUSE_COST[ids[0]];
        const minBuf = isShark ? Math.max(40, reserve * 0.45) : reserve;
        if (ctx.cash[p] - hc < minBuf) continue;

        let minH = 5;
        for (let i = 0; i < ids.length; i += 1) {
          const h = ctx.houses[ids[i]];
          if (h < minH) minH = h;
        }
        if (minH >= 5) continue;

        const isHotel = minH === 4;
        if (isHotel && ctx.bankHotels < 1) continue;
        if (!isHotel && ctx.bankHouses < 1) continue;

        // Sharks intentionally hold at 3/4 houses if bank houses are scarce and rivals have unbuilt monopolies
        if (isHotel && isShark && ctx.bankHouses <= 8) {
          let rivalMonopoly = false;
          for (let op = 0; op < ctx.playerCount; op += 1) {
            if (op === p || ctx.bankrupt[op]) continue;
            for (let og = 0; og < 8; og += 1) {
              if (og !== g && ownsMonopoly(ctx, op, og)) {
                rivalMonopoly = true;
                break;
              }
            }
            if (rivalMonopoly) break;
          }
          if (rivalMonopoly) continue;
        }

        // Score best eligible street in this group
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          if (ctx.houses[id] !== minH) continue;
          const rentGain = SPACE_RENTS[id * 6 + minH + 1] - SPACE_RENTS[id * 6 + minH];
          let score = (rentGain * STEADY_STATE_PROBS[id] * GROUP_STRATEGIC_MULT[g]) / hc;
          if (minH === 2) score *= 1.45; // 3rd house sweet spot!
          if (g === 7 || g === 6) score *= 0.92 + ctx.prestigeBias[p] * 0.28;
          if (score > bestScore) {
            bestScore = score;
            bestSpace = id;
            bestCost = hc;
            bestIsHotel = isHotel;
          }
        }
      }

      if (bestSpace < 0) break;
      ctx.cash[p] -= bestCost;
      const newH = (ctx.houses[bestSpace] += 1);
      if (bestIsHotel) {
        ctx.bankHotels -= 1;
        ctx.bankHouses += 4;
      } else {
        ctx.bankHouses -= 1;
      }
      if (newH >= 2) {
        const rent = SPACE_RENTS[bestSpace * 6 + newH];
        if (rent > ctx.tableMaxDanger) ctx.tableMaxDanger = rent;
      }
    }
  }

  // 3. Unmortgage stations or surplus non-monopoly deeds when cash rich
  if (ctx.cash[p] > reserve + 260) {
    for (let i = 0; i < 4; i += 1) {
      const id = GROUP_SPACE_LIST[8][i];
      if (ctx.owner[id] === p && ctx.mortgaged[id]) {
        const cost = SPACE_UNMORTGAGE[id];
        if (ctx.cash[p] - cost >= reserve + 120) {
          ctx.cash[p] -= cost;
          ctx.mortgaged[id] = 0;
        }
      }
    }
  }
}

function maybeExecuteBotTrade(ctx: SimContext, p: number): void {
  // Fast lightweight check for mutually-beneficial 1-for-1 monopoly-completing swaps
  if (ctx.unownedCount > 18 || ctx.tradeOpenness[p] < 0.2) return;

  // Find a colour group where p is 1 short
  for (let gA = 0; gA < 8; gA += 1) {
    const sizeA = GROUP_SIZE[gA];
    if (ctx.groupOwned[p * GROUP_COUNT + gA] !== sizeA - 1) continue;
    if (groupHasAnyBuilding(ctx, gA)) continue;

    // Identify who holds the missing space
    let missingId = -1;
    let holder = -1;
    const idsA = GROUP_SPACE_LIST[gA];
    for (let i = 0; i < idsA.length; i += 1) {
      const id = idsA[i];
      if (ctx.owner[id] !== p) {
        missingId = id;
        holder = ctx.owner[id];
        break;
      }
    }
    if (holder < 0 || holder === p || ctx.bankrupt[holder]) continue;

    const avgOpen = (ctx.tradeOpenness[p] + ctx.tradeOpenness[holder]) * 0.5;
    if (nextRand(ctx) > avgOpen * 0.22) continue;

    // Look for a colour group gB where holder is 1 short and p holds the missing piece
    for (let gB = 0; gB < 8; gB += 1) {
      if (gB === gA) continue;
      const sizeB = GROUP_SIZE[gB];
      if (ctx.groupOwned[holder * GROUP_COUNT + gB] !== sizeB - 1) continue;
      if (groupHasAnyBuilding(ctx, gB)) continue;

      let giveId = -1;
      const idsB = GROUP_SPACE_LIST[gB];
      for (let i = 0; i < idsB.length; i += 1) {
        if (ctx.owner[idsB[i]] === p) {
          giveId = idsB[i];
          break;
        }
      }
      if (giveId < 0) continue;

      // Compute simple cash balancer (fair difference in group power + mortgaged transfer fees)
      const valA = SPACE_PRICE[missingId] * (0.9 + 0.35 * GROUP_STRATEGIC_MULT[gA]);
      const valB = SPACE_PRICE[giveId] * (0.9 + 0.35 * GROUP_STRATEGIC_MULT[gB]);
      const pPays = ((valA - valB) * 0.6) | 0; // positive = p pays holder

      const feeForP = ctx.mortgaged[missingId] ? SPACE_TRANSFER_FEE[missingId] : 0;
      const feeForH = ctx.mortgaged[giveId] ? SPACE_TRANSFER_FEE[giveId] : 0;
      if (ctx.cash[p] - pPays - feeForP < 50 || ctx.cash[holder] + pPays - feeForH < 50) {
        continue;
      }

      // Execute swap
      ctx.owner[missingId] = p;
      ctx.groupOwned[holder * GROUP_COUNT + gA] -= 1;
      ctx.groupOwned[p * GROUP_COUNT + gA] += 1;

      ctx.owner[giveId] = holder;
      ctx.groupOwned[p * GROUP_COUNT + gB] -= 1;
      ctx.groupOwned[holder * GROUP_COUNT + gB] += 1;

      ctx.cash[p] -= pPays + feeForP;
      ctx.cash[holder] += pPays - feeForH;
      return;
    }
  }
}

// ─── Deck Draw & Landing Resolution ──────────────────────────────────────────

function drawCard(ctx: SimContext, isChance: boolean): number {
  if (isChance) {
    if (ctx.chanceCursor >= ctx.chanceLen) {
      if (ctx.chanceDiscardLen > 0) {
        for (let i = 0; i < ctx.chanceDiscardLen; i += 1) {
          ctx.chanceDeck[i] = ctx.chanceDiscard[i];
        }
        ctx.chanceLen = ctx.chanceDiscardLen;
        ctx.chanceDiscardLen = 0;
        ctx.chanceCursor = 0;
        shufflePrefix(ctx, ctx.chanceDeck, ctx.chanceLen);
      } else {
        return -1;
      }
    }
    const card = ctx.chanceDeck[ctx.chanceCursor++];
    if (card !== CHANCE_GOOJF_IDX) {
      ctx.chanceDiscard[ctx.chanceDiscardLen++] = card;
    }
    return card;
  }

  if (ctx.ccCursor >= ctx.ccLen) {
    if (ctx.ccDiscardLen > 0) {
      for (let i = 0; i < ctx.ccDiscardLen; i += 1) {
        ctx.ccDeck[i] = ctx.ccDiscard[i];
      }
      ctx.ccLen = ctx.ccDiscardLen;
      ctx.ccDiscardLen = 0;
      ctx.ccCursor = 0;
      shufflePrefix(ctx, ctx.ccDeck, ctx.ccLen);
    } else {
      return -1;
    }
  }
  const card = ctx.ccDeck[ctx.ccCursor++];
  if (card !== CC_GOOJF_IDX) {
    ctx.ccDiscard[ctx.ccDiscardLen++] = card;
  }
  return card;
}

function resolveLanding(ctx: SimContext, p: number, diceRoll: number): void {
  let station2x = false;
  let utility10x = false;
  let activeRoll = diceRoll;

  for (let depth = 0; depth < 4; depth += 1) {
    if (ctx.bankrupt[p] || ctx.activeCount <= 1) return;
    const sq = ctx.pos[p];
    const kind = SPACE_KIND[sq];

    if (kind === KIND_GO_TO_JAIL) {
      sendToJail(ctx, p);
      return;
    }

    if (kind === KIND_TAX) {
      chargePlayer(ctx, p, SPACE_TAX[sq], -1);
      return;
    }

    if (kind === KIND_CHANCE || kind === KIND_CC) {
      const isChance = kind === KIND_CHANCE;
      const card = drawCard(ctx, isChance);
      if (card < 0) return;

      const eff = CARD_EFF_TYPE[card];
      const p1 = CARD_PARAM1[card];
      const p2 = CARD_PARAM2[card];

      switch (eff) {
        case EFF_GOOJF:
          ctx.goojf[p] += 1;
          if (isChance) ctx.goojfChanceOwner = p;
          else ctx.goojfCcOwner = p;
          return;
        case EFF_GO_TO_JAIL:
          sendToJail(ctx, p);
          return;
        case EFF_CASH:
          if (p1 >= 0) ctx.cash[p] += p1;
          else chargePlayer(ctx, p, -p1, -1);
          return;
        case EFF_FROM_EACH: {
          for (let op = 0; op < ctx.playerCount; op += 1) {
            if (op === p || ctx.bankrupt[op] || ctx.bankrupt[p] || ctx.activeCount <= 1) continue;
            chargePlayer(ctx, op, p1, p);
          }
          return;
        }
        case EFF_TO_EACH: {
          let owedTotal = 0;
          for (let op = 0; op < ctx.playerCount; op += 1) {
            if (op === p || ctx.bankrupt[op]) continue;
            owedTotal += p1;
          }
          if (ctx.cash[p] >= owedTotal) {
            ctx.cash[p] -= owedTotal;
            for (let op = 0; op < ctx.playerCount; op += 1) {
              if (op === p || ctx.bankrupt[op]) continue;
              ctx.cash[op] += p1;
            }
          } else {
            // Pay each sequentially; if insolvent, liquidate & pay remaining
            for (let op = 0; op < ctx.playerCount; op += 1) {
              if (op === p || ctx.bankrupt[op]) continue;
              if (!chargePlayer(ctx, p, p1, op)) return;
            }
          }
          return;
        }
        case EFF_REPAIRS: {
          let bill = 0;
          for (let i = 0; i < COLOUR_SPACE_IDS.length; i += 1) {
            const id = COLOUR_SPACE_IDS[i];
            if (ctx.owner[id] !== p) continue;
            const h = ctx.houses[id];
            if (h === 5) bill += p2;
            else if (h > 0) bill += h * p1;
          }
          chargePlayer(ctx, p, bill, -1);
          return;
        }
        case EFF_MOVE_TO: {
          const old = ctx.pos[p];
          if (p2 === 1 && (p1 === 0 || p1 < old)) {
            ctx.cash[p] += GO_SALARY;
          }
          ctx.pos[p] = p1;
          continue;
        }
        case EFF_MOVE_REL: {
          const dest = (ctx.pos[p] + p1 + 40) % 40;
          ctx.pos[p] = dest;
          continue; // From sq 36 -> CC sq 33 chains on next loop iteration!
        }
        case EFF_NEAREST_STATION_2X: {
          const old = ctx.pos[p];
          const dest = NEAREST_STATION[old];
          if (dest < old) ctx.cash[p] += GO_SALARY;
          ctx.pos[p] = dest;
          station2x = true;
          continue;
        }
        case EFF_NEAREST_UTILITY_10X: {
          const old = ctx.pos[p];
          const dest = NEAREST_UTILITY[old];
          if (dest < old) ctx.cash[p] += GO_SALARY;
          ctx.pos[p] = dest;
          utility10x = true;
          activeRoll = nextDie(ctx) + nextDie(ctx); // fresh roll per official rules!
          continue;
        }
      }
      return;
    }

    if (kind === KIND_PROPERTY || kind === KIND_STATION || kind === KIND_UTILITY) {
      const own = ctx.owner[sq];
      if (own < 0) {
        if (decideBuyProperty(ctx, p, sq)) {
          ctx.cash[p] -= SPACE_PRICE[sq];
          ctx.owner[sq] = p;
          ctx.mortgaged[sq] = 0;
          ctx.houses[sq] = 0;
          ctx.groupOwned[p * GROUP_COUNT + SPACE_GROUP[sq]] += 1;
          ctx.unownedCount -= 1;
        } else {
          runAuction(ctx, sq);
        }
        return;
      }
      if (own !== p && !ctx.mortgaged[sq]) {
        const rent = calcRentFast(ctx, sq, activeRoll, station2x, utility10x);
        if (rent > 0) {
          chargePlayer(ctx, p, rent, own);
        }
      }
      return;
    }

    // GO, Free Parking (£0), Just Visiting
    return;
  }
}

// ─── Single Rollout Execution ────────────────────────────────────────────────

function runSingleRollout(ctx: SimContext, maxTurns: number): { winner: number; turns: number } {
  const P = ctx.playerCount;
  let turnIdx = ctx.initStartPlayer;
  let turnsCompleted = 0;
  const maxStepTurns = maxTurns * Math.max(1, P);

  while (ctx.activeCount > 1 && turnsCompleted < maxStepTurns) {
    if (ctx.bankrupt[turnIdx]) {
      turnIdx = (turnIdx + 1) % P;
      continue;
    }

    const p = turnIdx;
    turnsCompleted += 1;

    // Optional lightweight trading & building/unmortgaging (legal even in Jail!)
    if (turnsCompleted > P && ctx.activeCount > 1) {
      maybeExecuteBotTrade(ctx, p);
    }
    manageAssets(ctx, p);

    // Handle Jail turn (official UK rules)
    if (ctx.inJail[p]) {
      const lethal = hasLethalMonopolies(ctx, p);
      // Early game: prefer leaving immediately; Late game: stay safely in Jail
      const wantsOut = !lethal
        ? (ctx.goojf[p] > 0 || ctx.cash[p] >= 120) && nextRand(ctx) < 0.72 + ctx.jailImpatience[p] * 0.28
        : ctx.jailImpatience[p] > 0.75 && nextRand(ctx) < (ctx.jailImpatience[p] - 0.5) * 0.6;

      if (wantsOut) {
        if (ctx.goojf[p] > 0 && consumeOneGoojf(ctx, p)) {
          ctx.inJail[p] = 0;
          ctx.jailTurns[p] = 0;
        } else if (ctx.cash[p] >= JAIL_FINE) {
          ctx.cash[p] -= JAIL_FINE;
          ctx.inJail[p] = 0;
          ctx.jailTurns[p] = 0;
        }
      }

      if (ctx.inJail[p]) {
        const d1 = nextDie(ctx);
        const d2 = nextDie(ctx);
        const total = d1 + d2;
        if (d1 === d2) {
          // Rolled doubles: leave Jail, move, NO extra turn
          ctx.inJail[p] = 0;
          ctx.jailTurns[p] = 0;
          ctx.doublesStreak[p] = 0;
          ctx.pos[p] = (JAIL_SPACE_ID + total) % 40;
          resolveLanding(ctx, p, total);
        } else if (ctx.jailTurns[p] >= 2) {
          // Turn 3 mandatory exit: pay £50 and move
          ctx.inJail[p] = 0;
          ctx.jailTurns[p] = 0;
          ctx.doublesStreak[p] = 0;
          if (chargePlayer(ctx, p, JAIL_FINE, -1)) {
            ctx.pos[p] = (JAIL_SPACE_ID + total) % 40;
            resolveLanding(ctx, p, total);
          }
        } else {
          ctx.jailTurns[p] += 1;
        }

        turnIdx = (turnIdx + 1) % P;
        continue;
      }
    }

    // Normal rolling (up to 3 rolls on doubles; 3rd double goes straight to Jail)
    let rollAgain = true;
    while (rollAgain && !ctx.bankrupt[p] && ctx.activeCount > 1) {
      rollAgain = false;
      const d1 = nextDie(ctx);
      const d2 = nextDie(ctx);
      const total = d1 + d2;
      const isDouble = d1 === d2;

      if (isDouble) {
        ctx.doublesStreak[p] += 1;
        if (ctx.doublesStreak[p] >= 3) {
          sendToJail(ctx, p);
          break;
        }
        rollAgain = true;
      } else {
        ctx.doublesStreak[p] = 0;
      }

      const raw = ctx.pos[p] + total;
      if (raw >= 40) {
        ctx.cash[p] += GO_SALARY;
        ctx.pos[p] = raw - 40;
      } else {
        ctx.pos[p] = raw;
      }

      resolveLanding(ctx, p, total);
      if (ctx.inJail[p]) break;
    }

    // Post-roll building opportunity if cash just jumped (e.g. landed on GO / big rent)
    if (!ctx.bankrupt[p] && ctx.activeCount > 1 && ctx.cash[p] >= 180) {
      manageAssets(ctx, p);
    }

    turnIdx = (turnIdx + 1) % P;
  }

  const rounds = turnsCompleted / Math.max(1, ctx.initActiveCount);

  if (ctx.activeCount === 1) {
    for (let i = 0; i < P; i += 1) {
      if (!ctx.bankrupt[i]) return { winner: i, turns: rounds };
    }
  }

  // Turn-cap tiebreaker: highest net worth wins (ties return -1 and split equally)
  let bestNw = -Infinity;
  let winner = -1;
  let tie = false;
  for (let i = 0; i < P; i += 1) {
    if (ctx.bankrupt[i]) {
      ctx.netWorthBuf[i] = -1;
      continue;
    }
    const nw = computePlayerNetWorth(ctx, i);
    ctx.netWorthBuf[i] = nw;
    if (nw > bestNw) {
      bestNw = nw;
      winner = i;
      tie = false;
    } else if (nw === bestNw) {
      tie = true;
    }
  }
  return { winner: tie ? -1 : winner, turns: rounds };
}

// ─── Expected Income Helper ──────────────────────────────────────────────────

function computeFastExpectedIncome(state: GameState, playerId: string): number {
  const activeOpponents = state.players.filter((pl) => !pl.bankrupt && pl.id !== playerId).length;
  if (activeOpponents === 0) return 0;

  let income = 0;
  for (let i = 0; i < OWNABLE_SPACE_IDS.length; i += 1) {
    const id = OWNABLE_SPACE_IDS[i];
    const own = state.ownership[id];
    if (!own || own.ownerId !== playerId || own.mortgaged) continue;

    let rent = 0;
    const kind = SPACE_KIND[id];
    if (kind === KIND_PROPERTY) {
      if (own.houses > 0) {
        rent = SPACE_RENTS[id * 6 + own.houses];
      } else {
        const g = GROUP_ORDER[SPACE_GROUP[id]];
        const hasMono = GROUP_SPACES[g].every((sid) => state.ownership[sid]?.ownerId === playerId);
        rent = hasMono ? SPACE_RENTS[id * 6] * 2 : SPACE_RENTS[id * 6];
      }
    } else if (kind === KIND_STATION) {
      const cnt = GROUP_SPACES.station.filter((sid) => state.ownership[sid]?.ownerId === playerId).length;
      rent = STATION_RENTS[Math.min(4, cnt) - 1];
    } else if (kind === KIND_UTILITY) {
      const cnt = GROUP_SPACES.utility.filter((sid) => state.ownership[sid]?.ownerId === playerId).length;
      rent = cnt >= 2 ? 70 : 28;
    }
    income += STEADY_STATE_PROBS[id] * rent * activeOpponents;
  }
  return Math.round(income * 10) / 10;
}

// ─── Internal Simulation Runner ──────────────────────────────────────────────

function buildSummary(
  state: GameState,
  completed: number,
  wins: Float64Array,
  bankruptcies: Float64Array,
  totalTurns: number,
  baseNetWorths: number[],
  baseIncomes: number[],
): SimulationSummary {
  const denom = Math.max(1, completed);
  const winStats: PlayerWinStats[] = [];
  let maxWinP = 0;

  for (let i = 0; i < state.players.length; i += 1) {
    const pl = state.players[i];
    const wp = pl.bankrupt ? 0 : wins[i] / denom;
    if (wp > maxWinP) maxWinP = wp;
    winStats.push({
      playerId: pl.id,
      winProbability: wp,
      netWorth: baseNetWorths[i],
      expectedIncomePerTurn: baseIncomes[i],
      bankruptcyRisk: pl.bankrupt ? 1 : clamp01(bankruptcies[i] / denom),
    });
  }

  // Exact normalisation guard so active players always sum to 1.0
  let wpSum = 0;
  let activeIndices = 0;
  for (let i = 0; i < winStats.length; i += 1) {
    if (!state.players[i].bankrupt) {
      wpSum += winStats[i].winProbability;
      activeIndices += 1;
    }
  }
  if (activeIndices > 0 && wpSum > 0 && Math.abs(wpSum - 1) > 1e-12) {
    for (let i = 0; i < winStats.length; i += 1) {
      if (!state.players[i].bankrupt) winStats[i].winProbability /= wpSum;
    }
  }

  const confidenceMargin =
    completed > 0
      ? 1.96 * Math.sqrt(Math.max(0, maxWinP * (1 - maxWinP)) / completed)
      : 0;

  return {
    iterations: completed,
    winStats,
    avgTurnsRemaining: completed > 0 ? Math.round((totalTurns / completed) * 10) / 10 : 0,
    confidenceMargin: Math.round(confidenceMargin * 10000) / 10000,
  };
}

function runSimulationCore(
  state: GameState,
  iterations: number,
  seed: number,
  maxTurns: number,
  onProgress?: (partial: SimulationSummary) => void,
  batchSize?: number,
  viewerIdx?: number,
  viewerWinFlags?: Float64Array,
): SimulationSummary {
  const P = state.players.length;
  const baseNetWorths = state.players.map((pl) => getPlayerNetWorth(state, pl.id));
  const baseIncomes = state.players.map((pl) => computeFastExpectedIncome(state, pl.id));

  const wins = new Float64Array(P);
  const bankruptcies = new Float64Array(P);

  // Edge case: 0 or 1 active players
  const activeIndices: number[] = [];
  for (let i = 0; i < P; i += 1) {
    if (!state.players[i].bankrupt) activeIndices.push(i);
  }
  if (activeIndices.length <= 1 || iterations <= 0) {
    if (activeIndices.length === 1) {
      wins[activeIndices[0]] = Math.max(1, iterations);
      if (viewerWinFlags && viewerIdx !== undefined) {
        viewerWinFlags.fill(activeIndices[0] === viewerIdx ? 1 : 0);
      }
    }
    const summary = buildSummary(
      state,
      Math.max(1, iterations),
      wins,
      bankruptcies,
      0,
      baseNetWorths,
      baseIncomes,
    );
    if (onProgress) onProgress(summary);
    return summary;
  }

  const ctx = createSimContext(state);
  let totalTurns = 0;
  const emitStep = batchSize && batchSize > 0 ? batchSize : 0;

  for (let iter = 0; iter < iterations; iter += 1) {
    resetRollout(ctx, hashSeed(seed, iter));
    const { winner, turns } = runSingleRollout(ctx, maxTurns);
    totalTurns += turns;

    if (winner >= 0) {
      wins[winner] += 1;
      if (viewerWinFlags && viewerIdx !== undefined) {
        viewerWinFlags[iter] = winner === viewerIdx ? 1 : 0;
      }
    } else {
      // Exact net-worth tie split
      let bestNw = -Infinity;
      let tiedCount = 0;
      for (let i = 0; i < P; i += 1) {
        if (!ctx.bankrupt[i] && ctx.netWorthBuf[i] > bestNw) bestNw = ctx.netWorthBuf[i];
      }
      for (let i = 0; i < P; i += 1) {
        if (!ctx.bankrupt[i] && ctx.netWorthBuf[i] === bestNw) tiedCount += 1;
      }
      const share = tiedCount > 0 ? 1 / tiedCount : 0;
      for (let i = 0; i < P; i += 1) {
        if (!ctx.bankrupt[i] && ctx.netWorthBuf[i] === bestNw) wins[i] += share;
      }
      if (viewerWinFlags && viewerIdx !== undefined) {
        viewerWinFlags[iter] =
          !ctx.bankrupt[viewerIdx] && ctx.netWorthBuf[viewerIdx] === bestNw ? share : 0;
      }
    }

    for (let i = 0; i < P; i += 1) {
      if (ctx.bankrupt[i]) bankruptcies[i] += 1;
    }

    if (onProgress && emitStep > 0 && (iter + 1) % emitStep === 0 && iter + 1 < iterations) {
      onProgress(
        buildSummary(state, iter + 1, wins, bankruptcies, totalTurns, baseNetWorths, baseIncomes),
      );
    }
  }

  return buildSummary(state, iterations, wins, bankruptcies, totalTurns, baseNetWorths, baseIncomes);
}

// ─── Public Exported API ─────────────────────────────────────────────────────

/**
 * Fast seeded Monte Carlo full-game win-probability simulator using
 * Official British (London) Classic Monopoly rules.
 */
export function runSimulation(
  state: GameState,
  options?: SimulationOptions,
): SimulationSummary {
  const iterations = Math.max(1, Math.floor(options?.iterations ?? 2500));
  const seed = (options?.seed ?? 0x51a9c3d7) >>> 0;
  const maxTurns = Math.max(20, Math.floor(options?.maxTurns ?? 160));
  return runSimulationCore(
    state,
    iterations,
    seed,
    maxTurns,
    options?.onProgress,
    options?.batchSize,
  );
}

/**
 * Paired Common Random Numbers (CRN) counterfactual comparison.
 * Runs identical seed/iteration streams against `baseState` and `altState`
 * to drastically lower the variance of `delta = altWinProb - baseWinProb`.
 */
export function evaluateCounterfactual(
  baseState: GameState,
  altState: GameState,
  viewerId: string,
  options?: CounterfactualOptions,
): CounterfactualResult {
  const iterations = Math.max(1, Math.floor(options?.iterations ?? 1200));
  const seed = (options?.seed ?? 0x7c1d4b93) >>> 0;
  const maxTurns = Math.max(20, Math.floor(options?.maxTurns ?? 160));

  const baseIdx = baseState.players.findIndex((pl) => pl.id === viewerId);
  const altIdx = altState.players.findIndex((pl) => pl.id === viewerId);

  if (baseIdx < 0 && altIdx < 0) {
    return { baseWinProb: 0, altWinProb: 0, delta: 0, confidenceMargin: 0 };
  }

  const baseFlags = new Float64Array(iterations);
  const altFlags = new Float64Array(iterations);

  const baseSum = runSimulationCore(
    baseState,
    iterations,
    seed,
    maxTurns,
    undefined,
    undefined,
    Math.max(0, baseIdx),
    baseFlags,
  );
  const altSum = runSimulationCore(
    altState,
    iterations,
    seed,
    maxTurns,
    undefined,
    undefined,
    Math.max(0, altIdx),
    altFlags,
  );

  const baseWinProb = baseIdx >= 0 ? baseSum.winStats[baseIdx].winProbability : 0;
  const altWinProb = altIdx >= 0 ? altSum.winStats[altIdx].winProbability : 0;
  const delta = altWinProb - baseWinProb;

  // Paired CRN 95% confidence interval margin on the difference
  let meanD = 0;
  for (let i = 0; i < iterations; i += 1) {
    meanD += altFlags[i] - baseFlags[i];
  }
  meanD /= iterations;

  let varSum = 0;
  for (let i = 0; i < iterations; i += 1) {
    const diff = altFlags[i] - baseFlags[i] - meanD;
    varSum += diff * diff;
  }
  const variance = iterations > 1 ? varSum / (iterations - 1) : 0;
  const se = Math.sqrt(variance / iterations);
  const confidenceMargin = Math.round(1.96 * se * 10000) / 10000;

  return {
    baseWinProb,
    altWinProb,
    delta,
    confidenceMargin,
  };
}

/**
 * Ultra-fast synchronous heuristic win-probability estimate (<2ms)
 * for instant initial UI render before the Web Worker finishes.
 */
export function estimateQuickWinStats(state: GameState): PlayerWinStats[] {
  const P = state.players.length;
  if (P === 0) return [];

  const netWorths = state.players.map((pl) => getPlayerNetWorth(state, pl.id));
  const incomes = state.players.map((pl) => computeFastExpectedIncome(state, pl.id));

  const activeIndices: number[] = [];
  for (let i = 0; i < P; i += 1) {
    if (!state.players[i].bankrupt) activeIndices.push(i);
  }

  if (activeIndices.length <= 1) {
    return state.players.map((pl, i) => ({
      playerId: pl.id,
      winProbability: pl.bankrupt ? 0 : 1,
      netWorth: netWorths[i],
      expectedIncomePerTurn: incomes[i],
      bankruptcyRisk: pl.bankrupt ? 1 : 0,
    }));
  }

  // Score each active player from net worth, expected rent power, monopolies, and cash cushion
  const scores = new Float64Array(P);
  let maxScore = -Infinity;

  for (const idx of activeIndices) {
    const pl = state.players[idx];
    let monoBonus = 0;
    let builtBonus = 0;
    let stationCount = 0;

    for (let g = 0; g < 8; g += 1) {
      const ids = GROUP_SPACE_LIST[g];
      let owned = 0;
      let totalH = 0;
      for (const id of ids) {
        const own = state.ownership[id];
        if (own?.ownerId === pl.id) {
          owned += 1;
          totalH += own.houses;
        }
      }
      if (owned === ids.length) {
        monoBonus += 420 * GROUP_STRATEGIC_MULT[g];
        builtBonus += totalH * 140 * GROUP_STRATEGIC_MULT[g];
      } else if (owned === ids.length - 1) {
        monoBonus += 110 * GROUP_STRATEGIC_MULT[g];
      }
    }

    for (const id of GROUP_SPACE_LIST[8]) {
      if (state.ownership[id]?.ownerId === pl.id) stationCount += 1;
    }

    const cashPenalty = pl.cash < 100 ? (100 - pl.cash) * 1.2 : 0;
    const score =
      Math.max(1, netWorths[idx]) * 0.72 +
      incomes[idx] * 9.5 +
      monoBonus +
      builtBonus +
      stationCount * stationCount * 35 +
      pl.goojfCards * 30 -
      cashPenalty;

    scores[idx] = Math.max(10, score);
    if (scores[idx] > maxScore) maxScore = scores[idx];
  }

  // Smooth power scaling calibrated so even starting position = equal odds
  const weights = new Float64Array(P);
  let weightSum = 0;
  for (const idx of activeIndices) {
    const norm = scores[idx] / Math.max(1, maxScore);
    const w = Math.pow(norm, 2.15);
    weights[idx] = w;
    weightSum += w;
  }

  const maxIncome = Math.max(1, ...incomes);
  const avgNw =
    activeIndices.reduce((acc, idx) => acc + netWorths[idx], 0) / activeIndices.length;

  return state.players.map((pl, i) => {
    if (pl.bankrupt) {
      return {
        playerId: pl.id,
        winProbability: 0,
        netWorth: 0,
        expectedIncomePerTurn: 0,
        bankruptcyRisk: 1,
      };
    }
    const wp = weightSum > 0 ? weights[i] / weightSum : 1 / activeIndices.length;
    const liquidityFactor = pl.cash < 80 ? 0.35 : pl.cash < 200 ? 0.14 : 0;
    const nwRatio = avgNw > 0 ? netWorths[i] / avgNw : 1;
    const risk = clamp01(1 - wp - 0.15 * Math.min(1, incomes[i] / maxIncome) + liquidityFactor + (nwRatio < 0.7 ? 0.2 : 0));
    return {
      playerId: pl.id,
      winProbability: wp,
      netWorth: netWorths[i],
      expectedIncomePerTurn: incomes[i],
      bankruptcyRisk: Math.round(risk * 1000) / 1000,
    };
  });
}
