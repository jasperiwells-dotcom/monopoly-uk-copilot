import {
  CHANCE_CARDS,
  COMMUNITY_CHEST_CARDS,
  getCardById,
} from '../data/cards.ts';
import {
  CHANCE_SPACE_IDS,
  COMMUNITY_CHEST_SPACE_IDS,
  GO_TO_JAIL_SPACE_ID,
  JAIL_SPACE_ID,
  STATION_SPACE_IDS,
  UTILITY_SPACE_IDS,
  getNearestStation,
  getNearestUtility,
  getSpace,
} from '../data/ukBoard.ts';
import type {
  CardDeckKind,
  CardDef,
  GameState,
  MarkovResult,
} from '../types/game.ts';
import { calculateRent } from './rules.ts';

/**
 * 123-state exact UK Monopoly Markov chain:
 * - States 0..119: (square 0..39) × (doublesStreak 0..2), indexed as square * 3 + doublesStreak
 * - State 120: In Jail, turn 1 (about to take Jail roll/decision attempt 1)
 * - State 121: In Jail, turn 2 (failed attempt 1)
 * - State 122: In Jail, turn 3 (failed attempt 2 — must exit on this turn)
 */
export const MARKOV_STATE_COUNT = 123;
export const JAIL_STATE_1 = 120;
export const JAIL_STATE_2 = 121;
export const JAIL_STATE_3 = 122;

const CHANCE_SET = new Set<number>(CHANCE_SPACE_IDS);
const CC_SET = new Set<number>(COMMUNITY_CHEST_SPACE_IDS);

const DICE_OUTCOMES: ReadonlyArray<{ sum: number; isDouble: boolean; prob: number }> = (() => {
  const outcomes: Array<{ sum: number; isDouble: boolean; prob: number }> = [];
  for (let d1 = 1; d1 <= 6; d1 += 1) {
    for (let d2 = 1; d2 <= 6; d2 += 1) {
      outcomes.push({ sum: d1 + d2, isDouble: d1 === d2, prob: 1 / 36 });
    }
  }
  return outcomes;
})();

const POWER_ITER_TOL = 1e-12;
const POWER_ITER_MAX = 4000;

export function stateIndex(square: number, doublesStreak: 0 | 1 | 2): number {
  const sq = ((square % 40) + 40) % 40;
  return sq * 3 + doublesStreak;
}

function getEffectiveDeckCards(state: GameState | undefined, deck: CardDeckKind): readonly CardDef[] {
  const fallback = deck === 'chance' ? CHANCE_CARDS : COMMUNITY_CHEST_CARDS;
  if (!state) return fallback;
  const remainingIds = state.decks[deck]?.remaining;
  if (!remainingIds || remainingIds.length === 0) return fallback;
  const resolved: CardDef[] = [];
  for (const id of remainingIds) {
    const card = getCardById(id);
    if (card) resolved.push(card);
  }
  return resolved.length > 0 ? resolved : fallback;
}

/**
 * Automatically selects the Jail stay regime based on board danger.
 * Switches to 'long_stay' when dangerous monopolies with >= 2 houses exist
 * (or heavy overall development >= 6 houses).
 */
export function selectRegime(state?: GameState): 'short_stay' | 'long_stay' {
  if (!state) return 'short_stay';
  let highBuiltCount = 0;
  let totalHouses = 0;
  for (const own of Object.values(state.ownership)) {
    if (own.houses >= 2) highBuiltCount += 1;
    totalHouses += own.houses;
  }
  if (highBuiltCount >= 1 || totalHouses >= 6) {
    return 'long_stay';
  }
  return 'short_stay';
}

function addTarget(row: number[], targetIdx: number, prob: number): void {
  if (prob > 0) {
    row[targetIdx] += prob;
  }
}

function distributeDeckEffect(
  row: number[],
  landingSq: number,
  nextDoubles: 0 | 1 | 2,
  weight: number,
  deck: CardDeckKind,
  chanceCards: readonly CardDef[],
  ccCards: readonly CardDef[],
  depth: number,
): void {
  if (weight <= 0) return;
  const cards = deck === 'chance' ? chanceCards : ccCards;
  const perCard = weight / cards.length;

  for (const card of cards) {
    const eff = card.effect;
    if (eff.type === 'goToJail') {
      addTarget(row, JAIL_STATE_1, perCard);
    } else if (eff.type === 'moveTo') {
      resolveSquare(row, eff.spaceId, nextDoubles, perCard, chanceCards, ccCards, depth + 1);
    } else if (eff.type === 'moveRelative') {
      const destSq = ((landingSq + eff.delta) % 40 + 40) % 40;
      // Handles chained Chance 36 "Go back 3 spaces" -> Community Chest 33
      resolveSquare(row, destSq, nextDoubles, perCard, chanceCards, ccCards, depth + 1);
    } else if (eff.type === 'nearestStation2x') {
      const st = getNearestStation(landingSq);
      addTarget(row, stateIndex(st, nextDoubles), perCard);
    } else if (eff.type === 'nearestUtility10x') {
      const ut = getNearestUtility(landingSq);
      addTarget(row, stateIndex(ut, nextDoubles), perCard);
    } else {
      // Cash, repairs, birthday, chairman, GOOJF: pawn stays on the drawn square
      addTarget(row, stateIndex(landingSq, nextDoubles), perCard);
    }
  }
}

function resolveSquare(
  row: number[],
  sq: number,
  nextDoubles: 0 | 1 | 2,
  weight: number,
  chanceCards: readonly CardDef[],
  ccCards: readonly CardDef[],
  depth = 0,
): void {
  if (weight <= 0) return;
  const pos = ((sq % 40) + 40) % 40;

  if (pos === GO_TO_JAIL_SPACE_ID) {
    addTarget(row, JAIL_STATE_1, weight);
    return;
  }

  // Guard against degenerate custom cycles while allowing Chance -> CC chains
  if (depth < 3) {
    if (CHANCE_SET.has(pos)) {
      distributeDeckEffect(row, pos, nextDoubles, weight, 'chance', chanceCards, ccCards, depth);
      return;
    }
    if (CC_SET.has(pos)) {
      distributeDeckEffect(row, pos, nextDoubles, weight, 'community_chest', chanceCards, ccCards, depth);
      return;
    }
  }

  addTarget(row, stateIndex(pos, nextDoubles), weight);
}

/**
 * Builds the exact 123×123 row-stochastic transition matrix for the UK Monopoly Markov chain.
 * Uses remaining cards from `state.decks` (with held GOOJF outside the deck -> 15 cards left).
 * Falls back to full 16-card decks when remaining is empty or state is omitted.
 */
export function buildTransitionMatrix(
  state?: GameState,
  regime?: 'short_stay' | 'long_stay',
): number[][] {
  const effectiveRegime = regime ?? selectRegime(state);
  const chanceCards = getEffectiveDeckCards(state, 'chance');
  const ccCards = getEffectiveDeckCards(state, 'community_chest');

  const matrix: number[][] = Array.from(
    { length: MARKOV_STATE_COUNT },
    () => new Array<number>(MARKOV_STATE_COUNT).fill(0),
  );

  // Normal states: (square 0..39 × doublesStreak 0..2)
  for (let sq = 0; sq < 40; sq += 1) {
    for (let d = 0; d < 3; d += 1) {
      const idx = sq * 3 + d;
      const row = matrix[idx];

      // Square 30 (Go To Jail) is immediately sent to Jail state 120
      if (sq === GO_TO_JAIL_SPACE_ID) {
        row[JAIL_STATE_1] = 1;
        continue;
      }

      for (const out of DICE_OUTCOMES) {
        // Triple doubles: go directly to Jail, do not pass GO, do not collect £200
        if (out.isDouble && d === 2) {
          addTarget(row, JAIL_STATE_1, out.prob);
          continue;
        }
        const nextDoubles = (out.isDouble ? d + 1 : 0) as 0 | 1 | 2;
        const landingSq = (sq + out.sum) % 40;
        resolveSquare(row, landingSq, nextDoubles, out.prob, chanceCards, ccCards, 0);
      }
    }
  }

  // Jail states: 120 (turn 1), 121 (turn 2), 122 (turn 3)
  if (effectiveRegime === 'short_stay') {
    // Pay £50 (or use GOOJF) before rolling on Turn 1; roll normally from sq 10.
    // Rolling doubles after paying out DOES grant a follow-up roll (doublesStreak = 1).
    for (const jState of [JAIL_STATE_1, JAIL_STATE_2, JAIL_STATE_3]) {
      const row = matrix[jState];
      for (const out of DICE_OUTCOMES) {
        const nextDoubles = (out.isDouble ? 1 : 0) as 0 | 1 | 2;
        resolveSquare(row, JAIL_SPACE_ID + out.sum, nextDoubles, out.prob, chanceCards, ccCards, 0);
      }
    }
  } else {
    // Long stay: attempt to roll doubles up to 3 turns.
    // Official UK rule: rolling doubles to leave Jail ends the turn (doublesStreak = 0).
    for (const [jState, nextJailState] of [
      [JAIL_STATE_1, JAIL_STATE_2],
      [JAIL_STATE_2, JAIL_STATE_3],
    ] as const) {
      const row = matrix[jState];
      for (const out of DICE_OUTCOMES) {
        if (out.isDouble) {
          resolveSquare(row, JAIL_SPACE_ID + out.sum, 0, out.prob, chanceCards, ccCards, 0);
        } else {
          addTarget(row, nextJailState, out.prob);
        }
      }
    }

    // Turn 3 in Jail: double exits free, non-double forces £50 fine and moves.
    // Either way, turn ends immediately (doublesStreak = 0).
    const row3 = matrix[JAIL_STATE_3];
    for (const out of DICE_OUTCOMES) {
      resolveSquare(row3, JAIL_SPACE_ID + out.sum, 0, out.prob, chanceCards, ccCards, 0);
    }
  }

  return matrix;
}

function projectTo40(vec123: readonly number[]): number[] {
  const out = new Array<number>(40).fill(0);
  for (let sq = 0; sq < 40; sq += 1) {
    const base = sq * 3;
    out[sq] = vec123[base] + vec123[base + 1] + vec123[base + 2];
  }
  // Combine all 3 Jail states into square 10 (Jail / Just Visiting)
  out[JAIL_SPACE_ID] += vec123[JAIL_STATE_1] + vec123[JAIL_STATE_2] + vec123[JAIL_STATE_3];
  return out;
}

interface SparseRow {
  indices: number[];
  probs: number[];
}

function toSparse(matrix: readonly number[][]): SparseRow[] {
  return matrix.map((row) => {
    const indices: number[] = [];
    const probs: number[] = [];
    for (let j = 0; j < row.length; j += 1) {
      const p = row[j];
      if (p > 0) {
        indices.push(j);
        probs.push(p);
      }
    }
    return { indices, probs };
  });
}

function solveStationary(matrix: readonly number[][]): number[] {
  const n = matrix.length;
  const sparse = toSparse(matrix);
  let vec = new Array<number>(n).fill(1 / n);
  let next = new Array<number>(n).fill(0);

  for (let iter = 0; iter < POWER_ITER_MAX; iter += 1) {
    next.fill(0);
    for (let i = 0; i < n; i += 1) {
      const vi = vec[i];
      if (vi === 0) continue;
      const { indices, probs } = sparse[i];
      for (let k = 0; k < indices.length; k += 1) {
        next[indices[k]] += vi * probs[k];
      }
    }

    // Renormalise strictly to prevent floating-point drift
    let sum = 0;
    for (let j = 0; j < n; j += 1) sum += next[j];
    const inv = sum > 0 ? 1 / sum : 1;
    let diff = 0;
    for (let j = 0; j < n; j += 1) {
      const nv = next[j] * inv;
      diff += Math.abs(nv - vec[j]);
      next[j] = nv;
    }

    const tmp = vec;
    vec = next;
    next = tmp;

    if (diff < POWER_ITER_TOL) {
      break;
    }
  }

  return vec;
}

function computeNextRollDistribution(
  spaceId: number,
  inJail: boolean,
  inJailTurns: 0 | 1 | 2 | 3,
  chanceCards: readonly CardDef[],
  ccCards: readonly CardDef[],
  regime: 'short_stay' | 'long_stay',
): number[] {
  const row123 = new Array<number>(MARKOV_STATE_COUNT).fill(0);

  if (inJail) {
    if (regime === 'short_stay' || inJailTurns >= 2) {
      // Pay £50 / GOOJF on short stay, or Turn 3 forced exit -> full 2d6 from Jail
      for (const out of DICE_OUTCOMES) {
        const nextDoubles = (regime === 'short_stay' && out.isDouble ? 1 : 0) as 0 | 1 | 2;
        resolveSquare(row123, JAIL_SPACE_ID + out.sum, nextDoubles, out.prob, chanceCards, ccCards, 0);
      }
    } else {
      // Long stay, attempt 1 or 2: 30/36 remain in Jail, 6/36 exit on doubles
      const nextJail = inJailTurns === 0 ? JAIL_STATE_2 : JAIL_STATE_3;
      for (const out of DICE_OUTCOMES) {
        if (out.isDouble) {
          resolveSquare(row123, JAIL_SPACE_ID + out.sum, 0, out.prob, chanceCards, ccCards, 0);
        } else {
          addTarget(row123, nextJail, out.prob);
        }
      }
    }
  } else {
    const startSq = ((spaceId % 40) + 40) % 40;
    if (startSq === GO_TO_JAIL_SPACE_ID) {
      row123[JAIL_STATE_1] = 1;
    } else {
      for (const out of DICE_OUTCOMES) {
        const nextDoubles = (out.isDouble ? 1 : 0) as 0 | 1 | 2;
        resolveSquare(row123, (startSq + out.sum) % 40, nextDoubles, out.prob, chanceCards, ccCards, 0);
      }
    }
  }

  return projectTo40(row123);
}

/**
 * Computes the exact UK Monopoly 123-state Markov stationary distribution
 * with dynamic card-depletion and automatic or overridden Jail regime.
 */
export function computeMarkov(
  state?: GameState,
  regimeOverride?: 'short_stay' | 'long_stay',
): MarkovResult {
  const regime = regimeOverride ?? selectRegime(state);
  const chanceCards = getEffectiveDeckCards(state, 'chance');
  const ccCards = getEffectiveDeckCards(state, 'community_chest');

  const matrix = buildTransitionMatrix(state, regime);
  const pi = solveStationary(matrix);
  const probabilities = projectTo40(pi);

  // Expected probability per roll of being sent to Jail from outside Jail
  let expectedJailEntryRate = 0;
  for (let i = 0; i < JAIL_STATE_1; i += 1) {
    expectedJailEntryRate += pi[i] * matrix[i][JAIL_STATE_1];
  }

  return {
    probabilities,
    regime,
    expectedJailEntryRate,
    nextRollFrom: (spaceId: number, inJail: boolean, inJailTurns: 0 | 1 | 2 | 3) =>
      computeNextRollDistribution(spaceId, inJail, inJailTurns, chanceCards, ccCards, regime),
  };
}

/**
 * Returns the exact 40-element 1-roll landing probability distribution for a player.
 * Automatically falls back to steady-state probabilities if player position is unknown.
 */
export function getPlayerLandingDistribution(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number[] {
  const m = markov ?? computeMarkov(state);
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) {
    return new Array<number>(40).fill(0);
  }
  if (player.position === null || !player.positionKnown) {
    return [...m.probabilities];
  }
  return m.nextRollFrom(player.position, player.inJail, player.inJailTurns);
}

/**
 * Returns the exact n-turn average visit distribution (sums to 1.0) for a player
 * using forward propagation on the 123-state Markov chain.
 * Automatically falls back to steady-state probabilities if player position is unknown.
 */
export function getPlayerHorizonDistribution(
  state: GameState,
  playerId: string,
  turns: number,
  markov?: MarkovResult,
): number[] {
  const m = markov ?? computeMarkov(state);
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt || turns <= 0) {
    return new Array<number>(40).fill(0);
  }
  if (player.position === null || !player.positionKnown) {
    return [...m.probabilities];
  }

  const matrix = buildTransitionMatrix(state, m.regime);
  const sparse = toSparse(matrix);
  const safeTurns = Math.max(1, Math.min(200, Math.round(turns)));

  let vec = new Array<number>(MARKOV_STATE_COUNT).fill(0);
  let next = new Array<number>(MARKOV_STATE_COUNT).fill(0);
  const acc = new Array<number>(MARKOV_STATE_COUNT).fill(0);

  const initIdx = player.inJail
    ? JAIL_STATE_1 + Math.min(2, Math.max(0, player.inJailTurns))
    : stateIndex(player.position, Math.min(2, Math.max(0, player.doublesStreak)) as 0 | 1 | 2);
  vec[initIdx] = 1;

  for (let t = 0; t < safeTurns; t += 1) {
    next.fill(0);
    for (let i = 0; i < MARKOV_STATE_COUNT; i += 1) {
      const vi = vec[i];
      if (vi === 0) continue;
      const { indices, probs } = sparse[i];
      for (let k = 0; k < indices.length; k += 1) {
        next[indices[k]] += vi * probs[k];
      }
    }
    for (let j = 0; j < MARKOV_STATE_COUNT; j += 1) {
      acc[j] += next[j];
    }
    const tmp = vec;
    vec = next;
    next = tmp;
  }

  for (let j = 0; j < MARKOV_STATE_COUNT; j += 1) {
    acc[j] /= safeTurns;
  }

  return projectTo40(acc);
}

/**
 * Conditional draw probabilities from the remaining Chance deck for the
 * multiplier cards (Nearest Station ×2 and Nearest Utility 10×).
 */
export function getChanceMultiplierBonus(state: GameState): {
  station2xProb: number;
  utility10xProb: number;
} {
  const cards = getEffectiveDeckCards(state, 'chance');
  let stationCount = 0;
  let utilityCount = 0;
  for (const card of cards) {
    if (card.effect.type === 'nearestStation2x') stationCount += 1;
    else if (card.effect.type === 'nearestUtility10x') utilityCount += 1;
  }
  const total = cards.length;
  return {
    station2xProb: total > 0 ? stationCount / total : 0,
    utility10xProb: total > 0 ? utilityCount / total : 0,
  };
}

/**
 * Computes exact per-roll probabilities of arriving on each station via Chance
 * "Nearest Station (×2)" and each utility via Chance "Nearest Utility (10×)".
 * Accounts for raw landing probability on Chance squares 7, 22, 36 and remaining deck.
 */
export function getChanceExtraArrivalProbs(
  state: GameState,
  markov?: MarkovResult,
): { station2x: number[]; utility10x: number[] } {
  const m = markov ?? computeMarkov(state);
  const { station2xProb, utility10xProb } = getChanceMultiplierBonus(state);

  const station2x = new Array<number>(40).fill(0);
  const utility10x = new Array<number>(40).fill(0);

  // Convert stationary Chance-square mass (which includes players who drew a
  // non-movement card and stayed on the Chance square) back to exact raw
  // Chance-landing rate by dividing by (1 - stayProb) — wait: no!
  // A player lands on a Chance square and draws a card; the stationary mass
  // at sq c ALREADY equals (raw landing rate at c) * (stayProb), NOT raw landing rate!
  // So raw landing rate on c = stationary[c] / stayProb (when stayProb > 0).
  const chanceCards = getEffectiveDeckCards(state, 'chance');
  let stayCount = 0;
  for (const card of chanceCards) {
    const t = card.effect.type;
    if (
      t !== 'goToJail' &&
      t !== 'moveTo' &&
      t !== 'moveRelative' &&
      t !== 'nearestStation2x' &&
      t !== 'nearestUtility10x'
    ) {
      stayCount += 1;
    }
  }
  const stayProb = chanceCards.length > 0 ? stayCount / chanceCards.length : 0;

  for (const cSq of CHANCE_SPACE_IDS) {
    const rawLandingProb = stayProb > 0 ? m.probabilities[cSq] / stayProb : 0;
    const nearestSt = getNearestStation(cSq);
    const nearestUt = getNearestUtility(cSq);
    station2x[nearestSt] += rawLandingProb * station2xProb;
    utility10x[nearestUt] += rawLandingProb * utility10xProb;
  }

  return { station2x, utility10x };
}

/**
 * Exact raw per-roll expected Chance landing probability on squares 7, 22, 36.
 */
export function getChanceDrawRatePerRoll(state: GameState, markov?: MarkovResult): number {
  const m = markov ?? computeMarkov(state);
  const chanceCards = getEffectiveDeckCards(state, 'chance');
  let stayCount = 0;
  for (const card of chanceCards) {
    const t = card.effect.type;
    if (
      t !== 'goToJail' &&
      t !== 'moveTo' &&
      t !== 'moveRelative' &&
      t !== 'nearestStation2x' &&
      t !== 'nearestUtility10x'
    ) {
      stayCount += 1;
    }
  }
  const stayProb = chanceCards.length > 0 ? stayCount / chanceCards.length : 0;
  if (stayProb <= 0) return 0;
  let sum = 0;
  for (const sq of CHANCE_SPACE_IDS) {
    sum += m.probabilities[sq] / stayProb;
  }
  return sum;
}

/**
 * Exact raw per-roll expected Community Chest landing probability on squares 2, 17, 33
 * (including chained arrivals from Chance 36 -> CC 33).
 */
export function getCommunityChestDrawRatePerRoll(state: GameState, markov?: MarkovResult): number {
  const m = markov ?? computeMarkov(state);
  const ccCards = getEffectiveDeckCards(state, 'community_chest');
  let stayCount = 0;
  for (const card of ccCards) {
    const t = card.effect.type;
    if (t !== 'goToJail' && t !== 'moveTo') {
      stayCount += 1;
    }
  }
  const stayProb = ccCards.length > 0 ? stayCount / ccCards.length : 0;
  if (stayProb <= 0) return 0;
  let sum = 0;
  for (const sq of COMMUNITY_CHEST_SPACE_IDS) {
    sum += m.probabilities[sq] / stayProb;
  }
  return sum;
}

/**
 * Computes a 40-element vector of expected £ rent loss per roll for `viewerId`
 * at each board square, accounting for official UK rents (incl. 2× monopoly,
 * stations 1–4, utilities 4×/10× with E[2d6]=7, and Chance 2×/10× multipliers).
 * Drives the board SVG threat heatmap.
 */
export function getThreatMap(
  state: GameState,
  viewerId: string,
  markov?: MarkovResult,
): number[] {
  const m = markov ?? computeMarkov(state);
  const threat = new Array<number>(40).fill(0);
  const activeOpponents = new Set(
    state.players.filter((p) => p.id !== viewerId && !p.bankrupt).map((p) => p.id),
  );
  if (activeOpponents.size === 0) return threat;

  const extra = getChanceExtraArrivalProbs(state, m);

  for (let sq = 0; sq < 40; sq += 1) {
    const own = state.ownership[sq];
    if (!own || own.mortgaged || !activeOpponents.has(own.ownerId)) continue;

    const space = getSpace(sq);
    const normalRent = calculateRent(state, sq, 7);
    let expected = m.probabilities[sq] * normalRent;

    if (space.kind === 'station' && STATION_SPACE_IDS.includes(sq as (typeof STATION_SPACE_IDS)[number])) {
      // Chance arrival already contributes normalRent via m.probabilities[sq]; add the extra 1× rent.
      expected += extra.station2x[sq] * normalRent;
    } else if (space.kind === 'utility' && UTILITY_SPACE_IDS.includes(sq as (typeof UTILITY_SPACE_IDS)[number])) {
      // Chance utility card charges 10× roll (E = £70) instead of normalRent (£28 or £70).
      const extraRent = Math.max(0, 70 - normalRent);
      expected += extra.utility10x[sq] * extraRent;
    }

    threat[sq] = expected;
  }

  return threat;
}
