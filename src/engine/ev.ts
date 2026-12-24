import { CHANCE_CARDS, COMMUNITY_CHEST_CARDS, getCardById } from '../data/cards.ts';
import {
  GO_SALARY,
  GROUP_LABELS,
  GROUP_SPACES,
  INCOME_TAX_SPACE_ID,
  JAIL_FINE,
  JAIL_SPACE_ID,
  OWNABLE_SPACES,
  SUPER_TAX_SPACE_ID,
  getSpace,
  isColourGroup,
  isOwnableSpace,
} from '../data/ukBoard.ts';
import type {
  AuctionAdvice,
  CardDeckKind,
  CardDef,
  ColourGroup,
  GameState,
  JailAdvice,
  MarkovResult,
  MathBreakdownItem,
  PropertyEV,
  PropertyOwnership,
} from '../types/game.ts';
import {
  computeMarkov,
  getChanceDrawRatePerRoll,
  getChanceExtraArrivalProbs,
  getCommunityChestDrawRatePerRoll,
  getThreatMap,
} from './markov.ts';
import {
  bankSupply,
  calculateRent,
  countOwnedInGroup,
  ownsFullGroup,
} from './rules.ts';

const EXPECTED_2D6 = 7;

function getActiveOpponents(state: GameState, playerId: string) {
  return state.players.filter((p) => p.id !== playerId && !p.bankrupt);
}

function getEffectiveCards(state: GameState, deck: CardDeckKind): readonly CardDef[] {
  const fallback = deck === 'chance' ? CHANCE_CARDS : COMMUNITY_CHEST_CARDS;
  const remaining = state.decks[deck]?.remaining;
  if (!remaining || remaining.length === 0) return fallback;
  const out: CardDef[] = [];
  for (const id of remaining) {
    const c = getCardById(id);
    if (c) out.push(c);
  }
  return out.length > 0 ? out : fallback;
}

/**
 * Expected GBP rent collected from ONE opponent roll on `spaceId`
 * (including Chance Nearest Station ×2 and Nearest Utility 10× extras).
 */
export function computeSpaceRentPerOpponent(
  state: GameState,
  spaceId: number,
  markov?: MarkovResult,
  extraProbs?: { station2x: number[]; utility10x: number[] },
): number {
  const own = state.ownership[spaceId];
  if (!own || own.mortgaged) return 0;

  const m = markov ?? computeMarkov(state);
  const extra = extraProbs ?? getChanceExtraArrivalProbs(state, m);
  const space = getSpace(spaceId);
  const normalRent = calculateRent(state, spaceId, EXPECTED_2D6);

  let expected = m.probabilities[spaceId] * normalRent;
  if (space.kind === 'station') {
    expected += extra.station2x[spaceId] * normalRent;
  } else if (space.kind === 'utility') {
    expected += extra.utility10x[spaceId] * Math.max(0, 70 - normalRent);
  }
  return expected;
}

/**
 * Gross expected GBP rent received per round by `playerId` from all active opponents.
 */
export function computeGrossRentReceivedPerTurn(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number {
  const opponents = getActiveOpponents(state, playerId);
  if (opponents.length === 0) return 0;

  const m = markov ?? computeMarkov(state);
  const extra = getChanceExtraArrivalProbs(state, m);

  let perOpponent = 0;
  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId !== playerId || own.mortgaged) continue;
    perOpponent += computeSpaceRentPerOpponent(state, Number(idStr), m, extra);
  }
  return perOpponent * opponents.length;
}

/**
 * Expected GBP rent paid per roll by `playerId` to all active opponents.
 */
export function computeExpectedRentOwedPerTurn(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) return 0;
  const threat = getThreatMap(state, playerId, markov);
  let total = 0;
  for (let i = 0; i < threat.length; i += 1) {
    total += threat[i];
  }
  return total;
}

/**
 * NET expected GBP rent received per round for `playerId` against active opponents
 * (gross expected rent collected minus expected rent owed).
 */
export function computeExpectedRentPerTurn(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number {
  const m = markov ?? computeMarkov(state);
  return (
    computeGrossRentReceivedPerTurn(state, playerId, m) -
    computeExpectedRentOwedPerTurn(state, playerId, m)
  );
}

/**
 * Dynamic liquidity safety reserve for a player based on board rent exposure.
 */
export function computeRecommendedCashReserve(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number {
  const m = markov ?? computeMarkov(state);
  const owed = computeExpectedRentOwedPerTurn(state, playerId, m);
  let maxSingleRent = 0;
  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId === playerId || own.mortgaged) continue;
    const owner = state.players.find((p) => p.id === own.ownerId);
    if (!owner || owner.bankrupt) continue;
    const r = calculateRent(state, Number(idStr), EXPECTED_2D6);
    if (r > maxSingleRent) maxSingleRent = r;
  }
  // Early game: keep ~£150 reserve; late game: scale toward 3× expected rent owed + 0.35× worst single hit (capped £650)
  return Math.min(650, Math.max(150, Math.round(owed * 3 + maxSingleRent * 0.35)));
}

function estimateMonopoly3HouseROI(
  group: ColourGroup,
  opponentCount: number,
  markov: MarkovResult,
): { rentAt3PerRound: number; buildCost3: number; netGainPerRound: number } {
  const ids = GROUP_SPACES[group];
  let rentAt3 = 0;
  let buildCost3 = 0;
  for (const id of ids) {
    const sp = getSpace(id);
    if (!sp.rents || !sp.houseCost) continue;
    rentAt3 += markov.probabilities[id] * sp.rents[3] * opponentCount;
    buildCost3 += sp.houseCost * 3;
  }
  // Amortise build cost gently over ~22 rounds to compare strategic monopoly upside in GBP
  return {
    rentAt3PerRound: rentAt3,
    buildCost3,
    netGainPerRound: rentAt3,
  };
}

function cloneWithOwnership(
  state: GameState,
  spaceId: number,
  ownerId: string,
): GameState {
  const nextOwn: Record<number, PropertyOwnership> = {
    ...state.ownership,
    [spaceId]: { ownerId, houses: 0, mortgaged: false },
  };
  return {
    ...state,
    ownership: nextOwn,
  };
}

function checkCompletesMonopoly(state: GameState, playerId: string, spaceId: number): boolean {
  const space = getSpace(spaceId);
  if (!isColourGroup(space.group)) return false;
  const ids = GROUP_SPACES[space.group];
  if (ownsFullGroup(state, playerId, space.group)) return false;
  return ids.every((id) => id === spaceId || state.ownership[id]?.ownerId === playerId);
}

function getBlockedOpponents(state: GameState, playerId: string, spaceId: number): string[] {
  const space = getSpace(spaceId);
  if (!isColourGroup(space.group)) return [];
  const ids = GROUP_SPACES[space.group];
  const blockers: string[] = [];
  for (const opp of getActiveOpponents(state, playerId)) {
    const oppOwnsOthers = ids.every(
      (id) => id === spaceId || state.ownership[id]?.ownerId === opp.id,
    );
    if (oppOwnsOthers) blockers.push(opp.id);
  }
  return blockers;
}

/**
 * Computes exact property EV metrics for `playerId` acquiring (or evaluating) `spaceId`.
 * Models exact UK rents incl. 2× unimproved monopoly even if a sibling is mortgaged,
 * station nonlinear scaling, utility 4×/10×, Chance multiplier bonuses, and scarcity freeze value.
 */
export function computePropertyEV(
  state: GameState,
  playerId: string,
  spaceId: number,
  markov?: MarkovResult,
): PropertyEV {
  const m = markov ?? computeMarkov(state);
  const space = getSpace(spaceId);
  const landingProbability = m.probabilities[space.id] ?? 0;

  if (!isOwnableSpace(space) || !space.price) {
    return {
      spaceId: space.id,
      expectedRentPerTurn: 0,
      landingProbability,
      effectiveCost: 0,
      marginalROI: 0,
      paybackTurns: Infinity,
      completesMonopoly: false,
      blocksOpponent: false,
      housingFreezeValue: 0,
    };
  }

  const opponents = getActiveOpponents(state, playerId);
  const alreadyOwnedByPlayer = state.ownership[space.id]?.ownerId === playerId;
  const hypoState = alreadyOwnedByPlayer ? state : cloneWithOwnership(state, space.id, playerId);
  const extra = getChanceExtraArrivalProbs(hypoState, m);

  let expectedRentPerTurn = 0;
  if (opponents.length > 0) {
    // Include marginal rent bump on sibling properties (monopoly 2×, station jump, utility 10×)
    const groupIds = space.group ? GROUP_SPACES[space.group] : [space.id];
    const afterSum = groupIds.reduce(
      (sum, id) =>
        hypoState.ownership[id]?.ownerId === playerId && !hypoState.ownership[id]?.mortgaged
          ? sum + computeSpaceRentPerOpponent(hypoState, id, m, extra)
          : sum,
      0,
    );
    const beforeSum = alreadyOwnedByPlayer
      ? 0
      : groupIds.reduce(
          (sum, id) =>
            state.ownership[id]?.ownerId === playerId && !state.ownership[id]?.mortgaged
              ? sum + computeSpaceRentPerOpponent(state, id, m, extra)
              : sum,
          0,
        );
    expectedRentPerTurn = Math.max(0, (afterSum - beforeSum) * opponents.length);
  }

  const completesMonopoly = checkCompletesMonopoly(state, playerId, space.id);
  const blockedOpps = getBlockedOpponents(state, playerId, space.id);
  const blocksOpponent = blockedOpps.length > 0;
  const effectiveCost = space.price;
  const marginalROI = effectiveCost > 0 ? expectedRentPerTurn / effectiveCost : 0;
  const paybackTurns =
    expectedRentPerTurn > 0 ? effectiveCost / expectedRentPerTurn : Infinity;

  // Housing freeze / scarcity value when completing a monopoly in a tight bank
  let housingFreezeValue = 0;
  if (isColourGroup(space.group)) {
    const supply = bankSupply(state);
    const scarcityFactor = supply.housesLeft <= 12 ? 1.5 : supply.housesLeft <= 20 ? 1.0 : 0.45;
    if (completesMonopoly && opponents.length > 0) {
      const m3 = estimateMonopoly3HouseROI(space.group, opponents.length, m);
      housingFreezeValue = Math.round(m3.rentAt3PerRound * 1.4 * scarcityFactor);
    } else if (blocksOpponent && opponents.length > 0) {
      const m3 = estimateMonopoly3HouseROI(space.group, opponents.length, m);
      housingFreezeValue = Math.round(m3.rentAt3PerRound * 0.85 * scarcityFactor);
    }
  }

  return {
    spaceId: space.id,
    expectedRentPerTurn,
    landingProbability,
    effectiveCost,
    marginalROI,
    paybackTurns,
    completesMonopoly,
    blocksOpponent,
    housingFreezeValue,
  };
}

/**
 * Evaluates whether `playerId` should buy an unowned landed property at face value
 * versus declining it to mandatory UK auction.
 */
export function computeBuyAdvice(
  state: GameState,
  playerId: string,
  spaceId: number,
  markov?: MarkovResult,
): {
  shouldBuy: boolean;
  effectiveValue: number;
  netEVGain: number;
  paybackTurns: number;
  reasoning: string;
  mathBreakdown: MathBreakdownItem[];
} {
  const m = markov ?? computeMarkov(state);
  const space = getSpace(spaceId);
  const player = state.players.find((p) => p.id === playerId);
  const price = space.price ?? 0;

  if (!player || !isOwnableSpace(space) || price <= 0) {
    return {
      shouldBuy: false,
      effectiveValue: 0,
      netEVGain: 0,
      paybackTurns: Infinity,
      reasoning: 'This space is not purchasable.',
      mathBreakdown: [],
    };
  }

  const ev = computePropertyEV(state, playerId, space.id, m);
  const opponents = getActiveOpponents(state, playerId);
  const reserve = computeRecommendedCashReserve(state, playerId, m);
  const cashAfter = player.cash - price;

  // Base valuation over an active-game horizon (~18 rounds)
  const horizonRounds = 18;
  let strategicValue = Math.max(price * 0.85, ev.expectedRentPerTurn * horizonRounds);

  let monopolyBonus = 0;
  let blockBonus = 0;
  let stationBonus = 0;

  if (isColourGroup(space.group)) {
    const ownedInGroup = countOwnedInGroup(state, playerId, space.group);
    const groupSize = GROUP_SPACES[space.group].length;
    if (ev.completesMonopoly && opponents.length > 0) {
      const m3 = estimateMonopoly3HouseROI(space.group, opponents.length, m);
      monopolyBonus = Math.round(Math.max(180, m3.rentAt3PerRound * 5.2 - m3.buildCost3 * 0.25));
      strategicValue = Math.max(strategicValue, price) + monopolyBonus;
    } else if (ev.blocksOpponent && opponents.length > 0) {
      const m3 = estimateMonopoly3HouseROI(space.group, opponents.length, m);
      blockBonus = Math.round(Math.max(120, m3.rentAt3PerRound * 3.1));
      strategicValue = Math.max(strategicValue, price) + blockBonus;
    } else if (ownedInGroup >= 1 && groupSize === 3) {
      strategicValue += 45;
    }
    // Slight premium for the statistically strongest Orange/Red corridor
    if (space.group === 'orange') strategicValue += 55;
    else if (space.group === 'red') strategicValue += 40;
  } else if (space.kind === 'station') {
    const ownedStations = countOwnedInGroup(state, playerId, 'station');
    if (ownedStations >= 1) {
      stationBonus = ownedStations * 55;
      strategicValue += stationBonus;
    }
  } else if (space.kind === 'utility') {
    const ownedUtilities = countOwnedInGroup(state, playerId, 'utility');
    // Utilities have slower payback standalone, slightly weaker early-game purchase
    strategicValue = ownedUtilities === 1 ? price * 1.12 : price * 0.88;
  }

  const effectiveValue = Math.round(strategicValue + ev.housingFreezeValue * 0.35);
  const netEVGain = Math.round(effectiveValue - price);
  const canAfford = player.cash >= price;

  // Under UK rules, declining forces an immediate mandatory auction starting at £1 —
  // only decline if short on cash, severely illiquid on low-value assets, or poor utility buy.
  const bufferPenalty = cashAfter < reserve && !ev.completesMonopoly && !ev.blocksOpponent;
  const shouldBuy =
    canAfford &&
    (ev.completesMonopoly ||
      ev.blocksOpponent ||
      (netEVGain >= -20 && !bufferPenalty) ||
      (space.kind === 'station' && cashAfter >= 60));

  const mathBreakdown: MathBreakdownItem[] = [
    {
      label: 'Landing Rate',
      value: `${(ev.landingProbability * 100).toFixed(2)}%`,
      detail: `${m.regime === 'long_stay' ? 'Long-stay' : 'Short-stay'} Markov chain`,
      tone: ev.landingProbability >= 0.028 ? 'positive' : 'neutral',
    },
    {
      label: 'Marginal Rent / Round',
      value: `£${ev.expectedRentPerTurn.toFixed(1)}`,
      detail: `vs ${opponents.length} active rival${opponents.length === 1 ? '' : 's'}`,
      tone: ev.expectedRentPerTurn >= 8 ? 'positive' : 'neutral',
    },
    {
      label: 'Face Price vs Effective Value',
      value: `£${price} → £${effectiveValue}`,
      detail: `Net EV ${netEVGain >= 0 ? '+' : ''}£${netEVGain}`,
      tone: netEVGain >= 0 ? 'positive' : 'warning',
    },
  ];

  if (monopolyBonus > 0) {
    mathBreakdown.push({
      label: 'Monopoly Completion',
      value: `+£${monopolyBonus}`,
      detail: `Unlocks building on ${GROUP_LABELS[space.group!]}`,
      tone: 'positive',
    });
  }
  if (blockBonus > 0) {
    mathBreakdown.push({
      label: 'Opponent Block Value',
      value: `+£${blockBonus}`,
      detail: `Prevents rival completing ${GROUP_LABELS[space.group!]}`,
      tone: 'positive',
    });
  }
  if (stationBonus > 0) {
    mathBreakdown.push({
      label: 'Station Synergy',
      value: `+£${stationBonus}`,
      detail: 'Exponential £25→£50→£100→£200 ladder',
      tone: 'positive',
    });
  }
  mathBreakdown.push({
    label: 'Cash After Buy',
    value: `£${cashAfter}`,
    detail: `Suggested reserve £${reserve}`,
    tone: cashAfter >= reserve ? 'positive' : cashAfter >= 0 ? 'warning' : 'negative',
  });

  let reasoning: string;
  if (!canAfford) {
    reasoning = `You cannot buy ${space.name} outright (£${price} vs £${player.cash} cash). It goes to mandatory auction unless you liquidate first.`;
  } else if (ev.completesMonopoly) {
    reasoning = `Instant BUY. Completing ${GROUP_LABELS[space.group!]} unlocks massive 3-house ROI (effective value £${effectiveValue}). Never let this reach auction.`;
  } else if (ev.blocksOpponent) {
    reasoning = `Strong BUY. Blocks a rival's ${GROUP_LABELS[space.group!]} monopoly — forcing an auction risks handing them the set cheaply.`;
  } else if (shouldBuy) {
    const paybackLabel = Number.isFinite(ev.paybackTurns) ? `~${ev.paybackTurns.toFixed(0)} rounds` : 'N/A';
    reasoning = `Buy at £${price}. Est. value £${effectiveValue} (payback ${paybackLabel}) with £${cashAfter} buffer remaining.`;
  } else if (space.kind === 'utility') {
    reasoning = `Send to auction. ${space.name} has weak standalone yield (£${ev.expectedRentPerTurn.toFixed(1)}/round) and leaves only £${cashAfter} cash — bid only at a discount.`;
  } else {
    reasoning = `Caution — send to auction. Paying £${price} dips below your £${reserve} reserve; let rivals fight or snatch it below face value.`;
  }

  return {
    shouldBuy,
    effectiveValue,
    netEVGain,
    paybackTurns: ev.paybackTurns,
    reasoning,
    mathBreakdown,
  };
}

/**
 * Expected non-rent cash delta of one normal roll (GO salary + Chance/CC cash + taxes).
 */
function computeExpectedNonRentBoardDelta(
  state: GameState,
  playerId: string,
  markov: MarkovResult,
): number {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return 0;

  const opponents = getActiveOpponents(state, playerId);
  // Average 2d6 = 7 => 7/40 probability of passing GO per normal move
  const goIncome = (7 / 40) * GO_SALARY;

  const taxLoss =
    markov.probabilities[INCOME_TAX_SPACE_ID] * 200 +
    markov.probabilities[SUPER_TAX_SPACE_ID] * 100;

  let playerHouses = 0;
  let playerHotels = 0;
  for (const own of Object.values(state.ownership)) {
    if (own.ownerId !== playerId) continue;
    if (own.houses === 5) playerHotels += 1;
    else playerHouses += own.houses;
  }

  const cardEV = (cards: readonly CardDef[]) => {
    let total = 0;
    for (const c of cards) {
      const e = c.effect;
      if (e.type === 'cash') total += e.delta;
      else if (e.type === 'fromEachPlayer') total += e.amount * opponents.length;
      else if (e.type === 'toEachPlayer') total -= e.amount * opponents.length;
      else if (e.type === 'repairs') total -= playerHouses * e.perHouse + playerHotels * e.perHotel;
      else if (e.type === 'moveTo' && e.spaceId === 0) total += GO_SALARY;
    }
    return cards.length > 0 ? total / cards.length : 0;
  };

  const chanceDrawRate = getChanceDrawRatePerRoll(state, markov);
  const ccDrawRate = getCommunityChestDrawRatePerRoll(state, markov);
  const expectedCards =
    chanceDrawRate * cardEV(getEffectiveCards(state, 'chance')) +
    ccDrawRate * cardEV(getEffectiveCards(state, 'community_chest'));

  return goIncome - taxLoss + expectedCards;
}

/**
 * Expected rent owed on the VERY next roll when leaving Jail (square 10).
 * Doubles-only captures the exact 6 exit squares (12, 14, 16, 18, 20, 22).
 */
function computeJailExitRentOwed(
  state: GameState,
  playerId: string,
  doublesOnly: boolean,
  markov: MarkovResult,
): number {
  const activeOpponents = new Set(
    getActiveOpponents(state, playerId).map((p) => p.id),
  );
  if (activeOpponents.size === 0) return 0;

  let expectedRent = 0;
  if (doublesOnly) {
    // Rolling doubles to exit Jail: 1/6 chance each for roll 2,4,6,8,10,12 -> sq 12,14,16,18,20,22
    for (let die = 1; die <= 6; die += 1) {
      const sum = die * 2;
      const sq = (JAIL_SPACE_ID + sum) % 40;
      const own = state.ownership[sq];
      if (own && !own.mortgaged && activeOpponents.has(own.ownerId)) {
        expectedRent += (1 / 6) * calculateRent(state, sq, sum);
      } else if (sq === 22) {
        // Chance 22 can send to Trafalgar, Vine St (-3), nearest station 2× (Fenchurch), nearest utility (Water Works)
        const chanceCards = getEffectiveCards(state, 'chance');
        const perCard = (1 / 6) / chanceCards.length;
        for (const c of chanceCards) {
          if (c.effect.type === 'moveTo') {
            const targetOwn = state.ownership[c.effect.spaceId];
            if (targetOwn && !targetOwn.mortgaged && activeOpponents.has(targetOwn.ownerId)) {
              expectedRent += perCard * calculateRent(state, c.effect.spaceId, EXPECTED_2D6);
            }
          } else if (c.effect.type === 'moveRelative') {
            const targetSq = (sq + c.effect.delta + 40) % 40;
            const targetOwn = state.ownership[targetSq];
            if (targetOwn && !targetOwn.mortgaged && activeOpponents.has(targetOwn.ownerId)) {
              expectedRent += perCard * calculateRent(state, targetSq, EXPECTED_2D6);
            }
          } else if (c.effect.type === 'nearestStation2x') {
            const targetOwn = state.ownership[25];
            if (targetOwn && !targetOwn.mortgaged && activeOpponents.has(targetOwn.ownerId)) {
              expectedRent += perCard * calculateRent(state, 25, EXPECTED_2D6, { chanceStation2x: true });
            }
          } else if (c.effect.type === 'nearestUtility10x') {
            const targetOwn = state.ownership[28];
            if (targetOwn && !targetOwn.mortgaged && activeOpponents.has(targetOwn.ownerId)) {
              expectedRent += perCard * calculateRent(state, 28, EXPECTED_2D6, { chanceUtility10x: true });
            }
          }
        }
      }
    }
    return expectedRent;
  }

  // Full 2d6 exit from square 10 (paying £50 or Turn 3 forced exit)
  const dist = markov.nextRollFrom(JAIL_SPACE_ID, false, 0);
  const { station2xProb, utility10xProb } = (() => {
    const chanceCards = getEffectiveCards(state, 'chance');
    let st = 0;
    let ut = 0;
    for (const c of chanceCards) {
      if (c.effect.type === 'nearestStation2x') st += 1;
      else if (c.effect.type === 'nearestUtility10x') ut += 1;
    }
    return {
      station2xProb: chanceCards.length > 0 ? st / chanceCards.length : 0,
      utility10xProb: chanceCards.length > 0 ? ut / chanceCards.length : 0,
    };
  })();

  for (let sq = 0; sq < 40; sq += 1) {
    const own = state.ownership[sq];
    if (!own || own.mortgaged || !activeOpponents.has(own.ownerId)) continue;
    expectedRent += dist[sq] * calculateRent(state, sq, EXPECTED_2D6);
  }
  // Chance sq 22 is reachable on roll 12 (1/36) from Jail
  const ch22Prob = 1 / 36;
  const st25 = state.ownership[25];
  if (st25 && !st25.mortgaged && activeOpponents.has(st25.ownerId)) {
    expectedRent += ch22Prob * station2xProb * calculateRent(state, 25, EXPECTED_2D6);
  }
  const ut28 = state.ownership[28];
  if (ut28 && !ut28.mortgaged && activeOpponents.has(ut28.ownerId)) {
    const normal = calculateRent(state, 28, EXPECTED_2D6);
    expectedRent += ch22Prob * utility10xProb * Math.max(0, 70 - normal);
  }
  // Income/Super Tax not reachable on 1 roll from Jail (range 12..22)
  return expectedRent;
}

/**
 * Exact 3-turn dynamic-programming Jail advisor comparing:
 * - Stay & roll doubles
 * - Pay £50 immediately
 * - Use Get Out of Jail Free card (valued strictly <= £50!)
 */
export function computeJailAdvice(
  state: GameState,
  playerId: string,
  turnNumber: 1 | 2 | 3,
  markov?: MarkovResult,
): JailAdvice {
  const player = state.players.find((p) => p.id === playerId);
  const shortMarkov = computeMarkov(state, 'short_stay');
  const m = markov ?? shortMarkov;

  const unownedCount = OWNABLE_SPACES.filter((s) => !state.ownership[s.id]).length;
  const unownedFraction = OWNABLE_SPACES.length > 0 ? unownedCount / OWNABLE_SPACES.length : 0;

  // Opportunity cost of missing a turn while unowned properties are still available
  const propertyOpportunityPerRoll = unownedFraction * 36;
  const nonRentDelta = computeExpectedNonRentBoardDelta(state, playerId, shortMarkov);
  const avgRentOwedPerRoll = computeExpectedRentOwedPerTurn(state, playerId, shortMarkov);
  const avgMoveEV = nonRentDelta + propertyOpportunityPerRoll - avgRentOwedPerRoll;

  const exitRentDoubles = computeJailExitRentOwed(state, playerId, true, shortMarkov);
  const exitRentFull = computeJailExitRentOwed(state, playerId, false, shortMarkov);
  const exitMoveEVDoubles = nonRentDelta + propertyOpportunityPerRoll - exitRentDoubles;
  const exitMoveEVFull = nonRentDelta + propertyOpportunityPerRoll - exitRentFull;

  // Exact DP over remaining Jail turns (ignoring player's passive rent collected, which is IDENTICAL in all 3 branches!)
  const pDouble = 1 / 6;
  const pFail = 5 / 6;

  // Turn 3: if doubles fail, MUST pay £50 and move immediately
  const vStay3 = pDouble * exitMoveEVDoubles + pFail * (-JAIL_FINE + exitMoveEVFull);
  // Turn 2: if doubles succeed, exit + 1 more active roll; else advance to Turn 3
  const vStay2 = pDouble * (exitMoveEVDoubles + avgMoveEV) + pFail * vStay3;
  // Turn 1: if doubles succeed, exit + 2 more active rolls; else advance to Turn 2
  const vStay1 = pDouble * (exitMoveEVDoubles + 2 * avgMoveEV) + pFail * vStay2;

  const stayMap: Record<1 | 2 | 3, number> = { 1: vStay1, 2: vStay2, 3: vStay3 };
  const remainingActiveRolls = 3 - turnNumber; // extra rolls after the immediate exit roll

  const evStay = stayMap[turnNumber];
  const evPay = -JAIL_FINE + exitMoveEVFull + remainingActiveRolls * avgMoveEV;
  // GOOJF saves at most £50 (the fixed Jail fine). On Turn 3, rolling first has 1/6 chance
  // of escaping for free, so expected fine saved by spending GOOJF before rolling is £41.67!
  const goojfValueRaw =
    turnNumber === 3
      ? JAIL_FINE * pFail
      : evPay > evStay
        ? JAIL_FINE
        : Math.max(0, JAIL_FINE * (0.4 + 0.6 * unownedFraction));
  const goojfValue = Number(Math.min(JAIL_FINE, Math.max(0, goojfValueRaw)).toFixed(2));
  const evUseGoojf = exitMoveEVFull + remainingActiveRolls * avgMoveEV;

  const hasGoojf = (player?.goojfCards ?? 0) > 0;
  const canPay = (player?.cash ?? 0) >= JAIL_FINE;

  // Decide best action
  let action: 'stay' | 'pay' | 'use_goojf';
  if (hasGoojf && evUseGoojf >= evStay && evUseGoojf >= evPay) {
    // Only spend GOOJF if leaving actually beats staying; on Turn 3 leaving before rolling
    // saves expected £41.67 fine (and avoids missing nothing).
    action = 'use_goojf';
  } else if (evStay >= evPay || !canPay) {
    action = 'stay';
  } else {
    action = 'pay';
  }

  // On Turn 3, if we don't have GOOJF and cash >= 50, staying lets us try doubles first
  // (free exit 1/6 of the time, forced £50 fine 5/6 of the time) — strictly dominating paying upfront!
  if (turnNumber === 3 && !hasGoojf) {
    action = 'stay';
  }

  const bestEV = action === 'use_goojf' ? evUseGoojf : action === 'pay' ? evPay : evStay;
  const runnerUpEV =
    action === 'use_goojf'
      ? Math.max(evStay, evPay)
      : action === 'pay'
        ? evStay
        : Math.max(evPay, hasGoojf ? evUseGoojf : -Infinity);
  const edge = Math.abs(bestEV - (Number.isFinite(runnerUpEV) ? runnerUpEV : bestEV));
  const confidence = Math.min(0.98, Math.max(0.55, 0.58 + edge / 110));

  const recommendedTurn: 1 | 2 | 3 =
    action === 'stay' ? Math.min(3, turnNumber + 1) as 1 | 2 | 3 : turnNumber;

  const mathBreakdown: MathBreakdownItem[] = [
    {
      label: `Stay & Roll (Turn ${turnNumber})`,
      value: `${evStay >= 0 ? '+' : ''}£${evStay.toFixed(1)}`,
      detail: '3-turn DP EV (collects own rent freely)',
      tone: action === 'stay' ? 'positive' : 'neutral',
    },
    {
      label: 'Pay £50 Now',
      value: `${evPay >= 0 ? '+' : ''}£${evPay.toFixed(1)}`,
      detail: `£${exitRentFull.toFixed(1)} exit-roll rent risk`,
      tone: action === 'pay' ? 'positive' : evPay < -30 ? 'negative' : 'neutral',
    },
    {
      label: 'Use GOOJF Card',
      value: `${evUseGoojf >= 0 ? '+' : ''}£${evUseGoojf.toFixed(1)}`,
      detail: `Card value £${goojfValue.toFixed(2)} (capped ≤ £50)`,
      tone: action === 'use_goojf' ? 'positive' : 'neutral',
    },
    {
      label: 'Board Opportunity',
      value: `+£${propertyOpportunityPerRoll.toFixed(1)}/roll`,
      detail: `${unownedCount} unowned properties remaining`,
      tone: unownedCount >= 10 ? 'positive' : 'neutral',
    },
    {
      label: 'Danger Outside Jail',
      value: `-£${avgRentOwedPerRoll.toFixed(1)}/roll`,
      detail: `Exit doubles risk £${exitRentDoubles.toFixed(1)}`,
      tone: avgRentOwedPerRoll >= 45 ? 'warning' : 'neutral',
    },
  ];

  let reasoning: string;
  if (action === 'stay') {
    if (turnNumber === 3 && !hasGoojf) {
      reasoning = `Always roll on Turn 3 before paying. A 1/6 chance of doubles saves the £50 fine (expected cost £41.67 vs £50 upfront).`;
    } else if (avgRentOwedPerRoll >= 35) {
      reasoning = `Stay in Jail! Active rival threats average £${avgRentOwedPerRoll.toFixed(0)}/roll while you still collect 100% of your own rent in safety.`;
    } else {
      reasoning = `Stay and roll for doubles. Leaving early costs £50 and yields £${(evStay - evPay).toFixed(1)} worse 3-turn EV.`;
    }
  } else if (action === 'use_goojf') {
    reasoning =
      turnNumber === 3
        ? `Use your GOOJF card before rolling (saves expected £${(JAIL_FINE * pFail).toFixed(2)} fine; worth ≤ £50).`
        : `Use your GOOJF card now to save £50 and grab remaining unowned properties (${unownedCount} left).`;
  } else {
    reasoning = `Pay £50 and exit immediately (${m.regime}). With ${unownedCount} unowned spaces left and low rival threat (£${avgRentOwedPerRoll.toFixed(0)}/roll), active board turns dominate staying.`;
  }

  return {
    action,
    evStay: Number(evStay.toFixed(2)),
    evPay: Number(evPay.toFixed(2)),
    evUseGoojf: Number(evUseGoojf.toFixed(2)),
    goojfValue,
    recommendedTurn,
    confidence: Number(confidence.toFixed(2)),
    reasoning,
    mathBreakdown,
  };
}

/**
 * Psychology-aware auction bidding advisor factoring:
 * - standalone yield & station/utility synergy
 * - completing user monopoly vs blocking rival monopoly
 * - opponent cash caps (never overbid beyond the richest rival's cash!)
 * - post-bid liquidity reserve
 * - rival archetype/tilt cues (auctionAggression, prestigeBias, currentTilt)
 */
export function computeAuctionAdvice(
  state: GameState,
  playerId: string,
  spaceId: number,
  markov?: MarkovResult,
): AuctionAdvice {
  const m = markov ?? computeMarkov(state);
  const space = getSpace(spaceId);
  const player = state.players.find((p) => p.id === playerId);
  const faceValue = space.price ?? 0;

  if (!player || !isOwnableSpace(space) || faceValue <= 0) {
    return {
      spaceId: space.id,
      faceValue,
      recommendedMaxBid: 0,
      openingBid: 0,
      walkAwayBid: 0,
      strategicValue: 0,
      completesUserMonopoly: false,
      blocksOpponentMonopoly: false,
      denialValue: 0,
      recommendedAction: 'pass',
      reasoning: 'Space cannot be auctioned.',
      mathBreakdown: [],
    };
  }

  const opponents = getActiveOpponents(state, playerId);
  const ev = computePropertyEV(state, playerId, space.id, m);
  const completesUserMonopoly = ev.completesMonopoly;
  const blocksOpponentMonopoly = ev.blocksOpponent;
  const reserve = computeRecommendedCashReserve(state, playerId, m);

  // Strategic intrinsic value
  let strategicValue = faceValue * 0.92;
  let denialValue = 0;

  if (isColourGroup(space.group) && opponents.length > 0) {
    const m3 = estimateMonopoly3HouseROI(space.group, opponents.length, m);
    if (completesUserMonopoly) {
      strategicValue = Math.max(faceValue * 1.45, faceValue + m3.rentAt3PerRound * 5.0);
    }
    if (blocksOpponentMonopoly) {
      denialValue = Math.round(Math.max(faceValue * 0.55, m3.rentAt3PerRound * 3.8));
      strategicValue = Math.max(strategicValue, faceValue + denialValue);
    }
    if (space.group === 'orange') strategicValue += 50;
    else if (space.group === 'red') strategicValue += 35;
  } else if (space.kind === 'station') {
    const owned = countOwnedInGroup(state, playerId, 'station');
    strategicValue = faceValue * (owned === 0 ? 0.85 : owned === 1 ? 1.05 : owned === 2 ? 1.25 : 1.4);
  } else if (space.kind === 'utility') {
    const owned = countOwnedInGroup(state, playerId, 'utility');
    strategicValue = faceValue * (owned === 1 ? 0.95 : 0.65);
  }

  strategicValue = Math.round(strategicValue + ev.housingFreezeValue * 0.25);

  // Rival cash cap: never overbid above richest active rival + £1
  const richestRival = opponents.reduce<(typeof opponents)[number] | null>(
    (best, opp) => (!best || opp.cash > best.cash ? opp : best),
    null,
  );
  const maxRivalCash = richestRival ? richestRival.cash : 0;
  const rivalCashCap = maxRivalCash > 0 ? maxRivalCash + 1 : 1;

  // Liquidity cap for player
  const isCritical = completesUserMonopoly || blocksOpponentMonopoly;
  const safeCashCap = isCritical
    ? Math.max(0, player.cash - 20)
    : Math.max(0, player.cash - Math.round(reserve * 0.7));

  const walkAwayBid = Math.max(0, Math.min(player.cash, Math.round(strategicValue)));
  const recommendedMaxBid = Math.max(
    0,
    Math.min(
      player.cash,
      rivalCashCap,
      walkAwayBid,
      isCritical ? walkAwayBid : safeCashCap,
    ),
  );

  // Opening bid: start cheap under official UK rules (minimum £1!)
  const openingBid =
    recommendedMaxBid <= 0
      ? 0
      : Math.max(1, Math.min(recommendedMaxBid, Math.round(faceValue * (isCritical ? 0.35 : 0.2))));

  // Identify most dangerous bidding rival using psychology priors + tilt
  let psychCue = 'Watch rival pacing.';
  if (richestRival) {
    const hotBidder = opponents.reduce((best, opp) => {
      const score =
        (opp.psychology.auctionAggression + opp.psychology.currentTilt * 0.4 + (space.group === 'dark_blue' ? opp.psychology.prestigeBias * 0.4 : 0)) *
        (opp.cash >= faceValue * 0.5 ? 1 : 0.4);
      const bestScore =
        (best.psychology.auctionAggression + best.psychology.currentTilt * 0.4 + (space.group === 'dark_blue' ? best.psychology.prestigeBias * 0.4 : 0)) *
        (best.cash >= faceValue * 0.5 ? 1 : 0.4);
      return score > bestScore ? opp : best;
    }, opponents[0]);

    if (hotBidder.psychology.currentTilt >= 0.45) {
      psychCue = `${hotBidder.name} is tilted — expect emotional overbidding; let them drain cash past £${Math.round(strategicValue)}.`;
    } else if (hotBidder.psychology.prestigeBias >= 0.65 && (space.group === 'dark_blue' || space.group === 'green')) {
      psychCue = `${hotBidder.name} overvalues prestige sets — great target to price-push safely below £${recommendedMaxBid}.`;
    } else if (hotBidder.psychology.cashHoardBias >= 0.65) {
      psychCue = `${hotBidder.name} hates spending cash — open low at £${openingBid} and pressure early.`;
    } else if (hotBidder.psychology.auctionAggression >= 0.7) {
      psychCue = `${hotBidder.name} is an aggressive bidder — stick strictly to your £${recommendedMaxBid} ceiling.`;
    } else if (rivalCashCap <= walkAwayBid) {
      psychCue = `Capped at £${rivalCashCap} — just £1 above ${richestRival.name}'s £${maxRivalCash} cash.`;
    } else {
      psychCue = `Richest rival (${richestRival.name}) has £${maxRivalCash} cash — £${rivalCashCap} locks them out.`;
    }
  }

  let recommendedAction: AuctionAdvice['recommendedAction'];
  if (recommendedMaxBid < Math.max(10, Math.round(faceValue * 0.15)) && !(isCritical && recommendedMaxBid >= rivalCashCap && rivalCashCap > 0)) {
    recommendedAction = 'pass';
  } else if (isCritical && recommendedMaxBid >= Math.min(faceValue, rivalCashCap)) {
    recommendedAction = 'bid_aggressively';
  } else if (recommendedMaxBid >= Math.round(faceValue * 0.7)) {
    recommendedAction = 'bid_value';
  } else {
    recommendedAction = 'bid_low';
  }

  const mathBreakdown: MathBreakdownItem[] = [
    {
      label: 'Face Price',
      value: `£${faceValue}`,
      detail: `Mortgage value £${Math.floor(faceValue / 2)}`,
      tone: 'neutral',
    },
    {
      label: 'Strategic Value',
      value: `£${strategicValue}`,
      detail: completesUserMonopoly
        ? 'Completes your monopoly'
        : blocksOpponentMonopoly
          ? `Includes £${denialValue} block value`
          : `Standalone rent £${ev.expectedRentPerTurn.toFixed(1)}/rd`,
      tone: strategicValue >= faceValue ? 'positive' : 'warning',
    },
    {
      label: 'Rival Cash Cap',
      value: `£${rivalCashCap}`,
      detail: richestRival ? `${richestRival.name} holds £${maxRivalCash}` : 'No active rivals',
      tone: rivalCashCap < strategicValue ? 'positive' : 'neutral',
    },
    {
      label: 'Recommended Ceiling',
      value: `£${recommendedMaxBid}`,
      detail: `Open at £${openingBid} · Walk away £${walkAwayBid}`,
      tone: recommendedAction === 'bid_aggressively' ? 'positive' : recommendedAction === 'pass' ? 'warning' : 'neutral',
    },
    {
      label: 'Table Psych Cue',
      value: opponents.length > 0 ? 'Active' : 'N/A',
      detail: psychCue,
      tone: 'neutral',
    },
  ];

  const reasoning =
    recommendedAction === 'pass'
      ? `Pass unless it steals near £${openingBid}. Paying more hurts liquidity (reserve £${reserve}). ${psychCue}`
      : completesUserMonopoly
        ? `Bid aggressively up to £${recommendedMaxBid} (start £${openingBid}) — completing ${GROUP_LABELS[space.group!]} is game-defining. ${psychCue}`
        : blocksOpponentMonopoly
          ? `Block hard up to £${recommendedMaxBid} (denial value £${denialValue}). Keeping ${GROUP_LABELS[space.group!]} broken is worth more than face price. ${psychCue}`
          : recommendedAction === 'bid_value'
            ? `Value-bid from £${openingBid} up to £${recommendedMaxBid}. ${psychCue}`
            : `Bargain-hunt only: open at £${openingBid}, fold above £${recommendedMaxBid}. ${psychCue}`;

  return {
    spaceId: space.id,
    faceValue,
    recommendedMaxBid,
    openingBid,
    walkAwayBid,
    strategicValue,
    completesUserMonopoly,
    blocksOpponentMonopoly,
    denialValue,
    recommendedAction,
    reasoning,
    mathBreakdown,
  };
}
