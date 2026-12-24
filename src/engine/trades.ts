import {
  BANK_TOTAL_HOUSES,
  COLOUR_GROUPS,
  GROUP_LABELS,
  GROUP_SPACES,
  UK_BOARD,
  getSpace,
  isColourGroup,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../data/ukBoard.ts';
import type {
  ColourGroup,
  GameState,
  MarkovResult,
  MathBreakdownItem,
  PlayerState,
  ProactiveTradeSuggestion,
  PropertyOwnership,
  TradeEvaluation,
  TradeOffer,
  TradeProposal,
  TradeSideBreakdown,
} from '../types/game.ts';
import { computeMarkov } from './markov.ts';
import { estimateTradeAcceptance } from './psychology.ts';
import {
  bankSupply,
  countOwnedInGroup,
  getPlayerNetWorth,
  groupHasBuildings,
  ownsFullGroup,
} from './rules.ts';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo5(value: number): number {
  return Math.round(value / 5) * 5;
}

function roundUpTo10(value: number): number {
  return Math.ceil(value / 10) * 10;
}

function getPlayer(state: GameState, playerId: string): PlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

function ownershipMapAfterProposal(
  ownership: Record<number, PropertyOwnership>,
  proposal: TradeProposal,
): Record<number, PropertyOwnership> {
  const next: Record<number, PropertyOwnership> = { ...ownership };

  for (const spaceId of proposal.offering.propertyIds) {
    const existing = next[spaceId];
    if (!existing || existing.ownerId !== proposal.fromPlayerId) continue;
    const choice = proposal.mortgagedChoices?.[spaceId] ?? 'keep_mortgaged';
    next[spaceId] = {
      ownerId: proposal.toPlayerId,
      houses: 0,
      mortgaged: existing.mortgaged ? choice === 'keep_mortgaged' : false,
    };
  }

  for (const spaceId of proposal.requesting.propertyIds) {
    const existing = next[spaceId];
    if (!existing || existing.ownerId !== proposal.toPlayerId) continue;
    const choice = proposal.mortgagedChoices?.[spaceId] ?? 'keep_mortgaged';
    next[spaceId] = {
      ownerId: proposal.fromPlayerId,
      houses: 0,
      mortgaged: existing.mortgaged ? choice === 'keep_mortgaged' : false,
    };
  }

  return next;
}

function ownsGroupInMap(
  ownership: Record<number, PropertyOwnership>,
  playerId: string,
  group: ColourGroup,
): boolean {
  return GROUP_SPACES[group].every((id) => ownership[id]?.ownerId === playerId);
}

function countGroupInMap(
  ownership: Record<number, PropertyOwnership>,
  playerId: string,
  group: ColourGroup | 'station' | 'utility',
): number {
  return GROUP_SPACES[group].filter((id) => ownership[id]?.ownerId === playerId).length;
}

/**
 * Expected annualised monopoly power of a colour group (GBP strategic premium
 * over bare deed face values), weighted by Markov landing heat, house-cost
 * efficiency, and active bank housing scarcity.
 */
function computeMonopolyStrategicValue(
  group: ColourGroup,
  markov: MarkovResult,
  ownerCash: number,
  housesLeft: number,
  activeOpponentCount: number,
): { bonus: number; scarcityBonus: number } {
  const ids = GROUP_SPACES[group];
  const opponents = Math.max(1, activeOpponentCount);
  let threeHouseRentPerTurn = 0;
  let totalHouseCostFor3 = 0;

  for (const id of ids) {
    const space = getSpace(id);
    const p = markov.probabilities[id] ?? 0.025;
    const r3 = space.rents ? space.rents[3] : (space.price ?? 0) * 2;
    threeHouseRentPerTurn += p * r3 * opponents;
    totalHouseCostFor3 += (space.houseCost ?? 100) * 3;
  }

  // Capital efficiency factor: Orange/Light Blue/Red dominate ROI per £ spent on houses
  const efficiency = totalHouseCostFor3 > 0 ? threeHouseRentPerTurn / (totalHouseCostFor3 / 300) : 100;
  // Ability to actually build soon (cash relative to 1 house on each street)
  const oneRoundBuildCost = ids.reduce((acc, id) => acc + (getSpace(id).houseCost ?? 100), 0);
  const buildReadiness = clamp(0.45 + 0.55 * (ownerCash / Math.max(1, oneRoundBuildCost * 2)), 0.45, 1.08);

  // Base monopoly completion premium in GBP
  const baseBonus = Math.round(clamp(160 + threeHouseRentPerTurn * 3.1 + efficiency * 1.15, 180, 920) * buildReadiness);

  // Housing-scarcity denial bonus: low house-cost sets become extra deadly when bank houses are scarce
  const avgHouseCost = totalHouseCostFor3 / (ids.length * 3);
  const scarcityPressure = clamp((BANK_TOTAL_HOUSES - housesLeft) / BANK_TOTAL_HOUSES, 0, 1);
  const lowCostEdge = avgHouseCost <= 50 ? 1.35 : avgHouseCost <= 100 ? 1.15 : avgHouseCost <= 150 ? 0.8 : 0.45;
  const scarcityBonus = Math.round(scarcityPressure * 130 * lowCostEdge * (housesLeft <= 12 ? 1.25 : 0.7));

  return { bonus: baseBonus, scarcityBonus };
}

/**
 * Net prestige score of properties gained minus given (for psychology modelling).
 * Positive means the recipient gains prestige-heavy deeds (Mayfair, Park Lane, Greens, Stations).
 */
function computePrestigeDelta(receivedIds: number[], givenIds: number[]): number {
  const scoreSpace = (spaceId: number): number => {
    const s = getSpace(spaceId);
    if (s.group === 'dark_blue') return 140;
    if (s.group === 'green') return 85;
    if (s.group === 'station') return 65;
    if (s.group === 'yellow' || s.group === 'red') return 35;
    if (s.group === 'orange') return 25;
    if (s.group === 'brown' || s.group === 'light_blue') return -10;
    return 0;
  };
  let total = 0;
  for (const id of receivedIds) total += scoreSpace(id);
  for (const id of givenIds) total -= scoreSpace(id);
  return total;
}

/**
 * Compute optimal Get Out of Jail Free card value in GBP, strictly bounded in [0, 50].
 * A GOOJF card can never exceed £50 because paying the official fine always exits Jail.
 */
export function computeOptimalGoojfValue(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): number {
  const player = getPlayer(state, playerId);
  if (!player || player.bankrupt) return 0;

  const mk = markov ?? computeMarkov(state);

  // Measure opponent rent danger across board
  let opponentThreatPerTurn = 0;
  let unownedCount = 0;
  for (const space of UK_BOARD) {
    if (space.kind !== 'property' && space.kind !== 'station' && space.kind !== 'utility') continue;
    const own = state.ownership[space.id];
    if (!own) {
      unownedCount += 1;
      continue;
    }
    if (own.ownerId === playerId || own.mortgaged) continue;
    const prob = mk.probabilities[space.id] ?? 0.025;
    let rent = 0;
    if (space.kind === 'property' && space.rents && space.group) {
      rent = own.houses > 0
        ? space.rents[own.houses]
        : ownsFullGroup(state, own.ownerId, space.group)
          ? space.rents[0] * 2
          : space.rents[0];
    } else if (space.kind === 'station' && space.stationRents) {
      const cnt = countOwnedInGroup(state, own.ownerId, 'station');
      rent = space.stationRents[Math.min(Math.max(cnt, 1), 4) - 1];
    } else if (space.kind === 'utility') {
      const cnt = countOwnedInGroup(state, own.ownerId, 'utility');
      rent = cnt >= 2 ? 70 : 28;
    }
    opponentThreatPerTurn += prob * rent;
  }

  // Liquidity squeeze makes avoiding a £50 cash outflow much more valuable
  const liquidityFactor = player.cash < 150 ? 1.0 : player.cash < 350 ? 0.85 : player.cash < 700 ? 0.65 : 0.45;
  // Early game (many unowned properties) increases option value of escaping quickly
  const earlyGameBonus = unownedCount > 10 ? 6 : unownedCount > 4 ? 3 : 0;
  // High opponent danger increases option value of saving cash for turn-3 exit
  const threatBonus = clamp(opponentThreatPerTurn * 0.28, 0, 18);

  const raw = 24 + liquidityFactor * 14 + earlyGameBonus + threatBonus;
  return Math.round(clamp(raw, 0, 50));
}

/**
 * Official UK mortgaged property transfer recommendation:
 * - 'unmortgage_now': pay 55% of face value once (mortgage + 10% rounded up).
 * - 'keep_mortgaged': pay 10% of mortgage (5% of face) now + 55% later = 60% total.
 */
export function recommendMortgagedChoice(
  state: GameState,
  spaceId: number,
  recipientCash: number,
): {
  choice: 'unmortgage_now' | 'keep_mortgaged';
  costNow: number;
  totalCostIfLater: number;
  savings: number;
  reason: string;
} {
  const space = getSpace(spaceId);
  const own = state.ownership[space.id];
  if (!own || !own.mortgaged) {
    return {
      choice: 'keep_mortgaged',
      costNow: 0,
      totalCostIfLater: 0,
      savings: 0,
      reason: `${space.shortName} is not mortgaged — no transfer fee applies.`,
    };
  }

  const costNow = unmortgageCost(space); // mortgage + ceil(m/10) = 55%
  const transferFee = mortgageTransferFee(space); // ceil(m/10) = 5% (10% of mortgage)
  const totalCostIfLater = transferFee + costNow; // 60%
  const savings = transferFee;

  if (recipientCash < costNow) {
    return {
      choice: 'keep_mortgaged',
      costNow,
      totalCostIfLater,
      savings,
      reason: `Cannot afford £${costNow} to lift now — pay the £${transferFee} (10%) transfer fee instead (costs £${savings} extra later).`,
    };
  }

  const bufferAfter = recipientCash - costNow;
  const isColourDeed = isColourGroup(space.group);

  if (bufferAfter >= 160 || (isColourDeed && bufferAfter >= 75)) {
    return {
      choice: 'unmortgage_now',
      costNow,
      totalCostIfLater,
      savings,
      reason: `Pay £${costNow} now (55%) to avoid the £${transferFee} double-interest fee later (saves £${savings}, £${bufferAfter} left).`,
    };
  }

  return {
    choice: 'keep_mortgaged',
    costNow,
    totalCostIfLater,
    savings,
    reason: `Lifting now leaves only £${bufferAfter} cash. Pay £${transferFee} (10%) now to stay liquid; unmortgage later for £${costNow} (£${totalCostIfLater} total).`,
  };
}

/**
 * Analytic win-probability estimator across all active players for fast trade scoring.
 * Reflects equity, cash liquidity, completed colour monopolies, and Markov rent power.
 */
function estimateWinProbabilities(
  state: GameState,
  ownership: Record<number, PropertyOwnership>,
  cashOverrides: Record<string, number>,
  markov: MarkovResult,
): Record<string, number> {
  const active = state.players.filter((p) => !p.bankrupt);
  const result: Record<string, number> = {};
  if (active.length === 0) return result;
  if (active.length === 1) {
    result[active[0].id] = 1;
    return result;
  }

  const supply = bankSupply(state);
  const scores: Array<{ id: string; score: number }> = [];

  for (const player of active) {
    const cash = cashOverrides[player.id] ?? player.cash;
    let equity = cash * 1.05; // Slight cash liquidity premium
    let monopolyPower = 0;

    for (const [idStr, own] of Object.entries(ownership)) {
      if (own.ownerId !== player.id) continue;
      const space = getSpace(Number(idStr));
      const price = space.price ?? 0;
      equity += own.mortgaged ? price - mortgageValue(space) : price;
      if (own.houses > 0 && space.houseCost) {
        equity += own.houses * space.houseCost;
      }
    }

    const stationCount = countGroupInMap(ownership, player.id, 'station');
    if (stationCount >= 3) {
      monopolyPower += stationCount === 4 ? 320 : 140;
    } else if (stationCount === 2) {
      monopolyPower += 45;
    }

    for (const group of COLOUR_GROUPS) {
      if (ownsGroupInMap(ownership, player.id, group)) {
        const { bonus, scarcityBonus } = computeMonopolyStrategicValue(
          group,
          markov,
          Math.max(0, cash),
          supply.housesLeft,
          active.length - 1,
        );
        monopolyPower += bonus + scarcityBonus;
      } else {
        const owned = countGroupInMap(ownership, player.id, group);
        const total = GROUP_SPACES[group].length;
        if (owned === total - 1 && total >= 3) {
          monopolyPower += 75;
        }
      }
    }

    const totalPower = Math.max(80, equity + monopolyPower * 1.15 + player.goojfCards * 30);
    // Sharper exponent mirrors Monopoly's snowballing winner-take-all dynamics
    scores.push({ id: player.id, score: Math.pow(totalPower / 1000, 1.85) });
  }

  const sumScores = scores.reduce((acc, s) => acc + s.score, 0) || 1;
  for (const s of scores) {
    result[s.id] = s.score / sumScores;
  }
  return result;
}

interface PackageValuation {
  breakdown: TradeSideBreakdown;
  netGainVsNoTrade: number;
  monopoliesLost: ColourGroup[];
  immediateMortgageCashCost: number;
}

function evaluateSideMetrics(
  state: GameState,
  postOwnership: Record<number, PropertyOwnership>,
  player: PlayerState,
  other: PlayerState,
  receivedOffer: TradeOffer,
  givenOffer: TradeOffer,
  mortgagedChoices: Record<number, 'unmortgage_now' | 'keep_mortgaged'> | undefined,
  markov: MarkovResult,
  activeOpponentCount: number,
  housesLeft: number,
): PackageValuation {
  let propertyFaceValue = 0;
  let mortgagedAdjustment = 0;
  let immediateMortgageCashCost = 0;

  for (const spaceId of receivedOffer.propertyIds) {
    const space = getSpace(spaceId);
    const own = state.ownership[spaceId];
    propertyFaceValue += space.price ?? 0;

    if (own?.mortgaged) {
      const choice = mortgagedChoices?.[spaceId] ?? 'keep_mortgaged';
      const unm = unmortgageCost(space); // 55%
      const fee = mortgageTransferFee(space); // 5% (10% of mortgage)
      if (choice === 'unmortgage_now') {
        mortgagedAdjustment -= unm;
        immediateMortgageCashCost += unm;
      } else {
        // 10% transfer fee now + 55% unmortgage later = 60%
        mortgagedAdjustment -= fee + unm;
        immediateMortgageCashCost += fee;
      }
    }
  }

  // Equity value of properties surrendered (in status quo before trade)
  let surrenderedEquity = 0;
  for (const spaceId of givenOffer.propertyIds) {
    const space = getSpace(spaceId);
    const own = state.ownership[spaceId];
    const price = space.price ?? 0;
    surrenderedEquity += own?.mortgaged ? price - mortgageValue(space) : price;
  }

  const goojfUnit = computeOptimalGoojfValue(state, player.id, markov);
  const goojfValue = receivedOffer.goojfCards * goojfUnit;
  const goojfSurrendered = givenOffer.goojfCards * goojfUnit;

  // Monopolies gained & lost
  const monopoliesGained: ColourGroup[] = [];
  const monopoliesLost: ColourGroup[] = [];
  let monopolyBonus = 0;
  let scarcityValue = 0;
  let blockingPenalty = 0;

  for (const group of COLOUR_GROUPS) {
    const hadBefore = ownsGroupInMap(state.ownership, player.id, group);
    const hasAfter = ownsGroupInMap(postOwnership, player.id, group);
    const otherHadBefore = ownsGroupInMap(state.ownership, other.id, group);
    const otherHasAfter = ownsGroupInMap(postOwnership, other.id, group);

    if (!hadBefore && hasAfter) {
      monopoliesGained.push(group);
      const val = computeMonopolyStrategicValue(
        group,
        markov,
        Math.max(0, player.cash + receivedOffer.cash - givenOffer.cash - immediateMortgageCashCost),
        housesLeft,
        activeOpponentCount,
      );
      monopolyBonus += val.bonus;
      scarcityValue += val.scarcityBonus;
    } else if (hadBefore && !hasAfter) {
      monopoliesLost.push(group);
      const val = computeMonopolyStrategicValue(
        group,
        markov,
        Math.max(0, player.cash),
        housesLeft,
        activeOpponentCount,
      );
      monopolyBonus -= val.bonus;
      scarcityValue -= val.scarcityBonus;
    }

    // If this player handed `other` a new monopoly, apply blocking & scarcity penalty
    if (!otherHadBefore && otherHasAfter) {
      const rivalVal = computeMonopolyStrategicValue(
        group,
        markov,
        Math.max(0, other.cash + givenOffer.cash - receivedOffer.cash),
        housesLeft,
        activeOpponentCount,
      );
      // Blocker loss is heavily meaningful (38% of rival's unlocked monopoly strength)
      blockingPenalty -= Math.round(rivalVal.bonus * 0.38);
      scarcityValue -= Math.round(rivalVal.scarcityBonus * 0.45);
    } else if (
      !otherHadBefore &&
      !otherHasAfter &&
      countGroupInMap(postOwnership, other.id, group) === GROUP_SPACES[group].length - 1 &&
      countGroupInMap(state.ownership, other.id, group) < countGroupInMap(postOwnership, other.id, group)
    ) {
      // Partial blocker leak (giving rival 2/3 of a set)
      blockingPenalty -= 45;
    }
  }

  // Station & utility synergy bonuses
  const stBefore = countGroupInMap(state.ownership, player.id, 'station');
  const stAfter = countGroupInMap(postOwnership, player.id, 'station');
  if (stAfter !== stBefore) {
    const stationCurve = [0, 0, 55, 165, 340];
    monopolyBonus += stationCurve[Math.min(stAfter, 4)] - stationCurve[Math.min(stBefore, 4)];
  }
  const utBefore = countGroupInMap(state.ownership, player.id, 'utility');
  const utAfter = countGroupInMap(postOwnership, player.id, 'utility');
  if (utAfter !== utBefore) {
    monopolyBonus += (utAfter >= 2 ? 60 : 0) - (utBefore >= 2 ? 60 : 0);
  }

  const effectiveValue =
    receivedOffer.cash +
    propertyFaceValue +
    mortgagedAdjustment +
    goojfValue +
    monopolyBonus +
    blockingPenalty +
    scarcityValue;

  const netGainVsNoTrade = effectiveValue - (givenOffer.cash + surrenderedEquity + goojfSurrendered);

  return {
    breakdown: {
      cash: receivedOffer.cash,
      propertyFaceValue,
      mortgagedAdjustment,
      goojfValue,
      monopolyBonus,
      blockingPenalty,
      scarcityValue,
      effectiveValue,
      monopoliesGained,
      winProbDelta: 0, // Filled in after full table win-prob comparison
    },
    netGainVsNoTrade,
    monopoliesLost,
    immediateMortgageCashCost,
  };
}

function getLastPlacePlayerId(state: GameState): string | null {
  const active = state.players.filter((p) => !p.bankrupt);
  if (active.length <= 2) return null;
  let worst = active[0];
  let worstNW = getPlayerNetWorth(state, worst.id);
  for (let i = 1; i < active.length; i += 1) {
    const nw = getPlayerNetWorth(state, active[i].id);
    if (nw < worstNW) {
      worst = active[i];
      worstNW = nw;
    }
  }
  return worst.id;
}

/**
 * Compute exact Win-Win Cash Sweetener Frontier for a trade proposal.
 * Signed cash convention:
 * - Positive = `from` pays `to`
 * - Negative = `to` pays `from`
 */
export function computeWinWinFrontier(
  state: GameState,
  proposal: TradeProposal,
  markov?: MarkovResult,
): {
  minCash: number;
  maxCash: number;
  fairSplitCash: number;
  recommendedCash: number;
  exists: boolean;
} {
  const from = getPlayer(state, proposal.fromPlayerId);
  const to = getPlayer(state, proposal.toPlayerId);
  if (!from || !to || from.bankrupt || to.bankrupt || from.id === to.id) {
    return { minCash: 0, maxCash: 0, fairSplitCash: 0, recommendedCash: 0, exists: false };
  }

  const mk = markov ?? computeMarkov(state);
  const supply = bankSupply(state);
  const activeOpponentCount = Math.max(1, state.players.filter((p) => !p.bankrupt).length - 1);

  const zeroProposal: TradeProposal = {
    ...proposal,
    offering: { ...proposal.offering, cash: 0 },
    requesting: { ...proposal.requesting, cash: 0 },
  };
  const postOwnership = ownershipMapAfterProposal(state.ownership, zeroProposal);

  const fromNoCash = evaluateSideMetrics(
    state,
    postOwnership,
    from,
    to,
    zeroProposal.requesting,
    zeroProposal.offering,
    proposal.mortgagedChoices,
    mk,
    activeOpponentCount,
    supply.housesLeft,
  ).netGainVsNoTrade;

  const toNoCash = evaluateSideMetrics(
    state,
    postOwnership,
    to,
    from,
    zeroProposal.offering,
    zeroProposal.requesting,
    proposal.mortgagedChoices,
    mk,
    activeOpponentCount,
    supply.housesLeft,
  ).netGainVsNoTrade;

  // from wins iff fromNoCash - c >= 0  => c <= fromNoCash
  // to wins   iff toNoCash   + c >= 0  => c >= -toNoCash
  const minCash = Math.round(-toNoCash);
  const maxCash = Math.round(fromNoCash);
  const exists = minCash <= maxCash;
  const fairSplitCash = roundTo5((minCash + maxCash) / 2);

  if (!exists) {
    return { minCash, maxCash, fairSplitCash, recommendedCash: fairSplitCash, exists: false };
  }

  // Clamp feasible recommendation to available player cash reserves
  const maxFromCanPay = Math.max(0, from.cash);
  const maxToCanPay = Math.max(0, to.cash);
  const lowBound = Math.max(minCash, -maxToCanPay);
  const highBound = Math.min(maxCash, maxFromCanPay);

  if (lowBound > highBound) {
    const clampedFair = Math.round(clamp(fairSplitCash, -maxToCanPay, maxFromCanPay));
    return { minCash, maxCash, fairSplitCash, recommendedCash: clampedFair, exists: true };
  }

  if (state.playStyle === 'friendly') {
    const friendlyTarget = Math.round(clamp(fairSplitCash, lowBound, highBound));
    return { minCash, maxCash, fairSplitCash, recommendedCash: friendlyTarget, exists: true };
  }

  // In winmax mode, search along the frontier to maximise surplus × acceptance probability
  const prestigeForTo = computePrestigeDelta(proposal.offering.propertyIds, proposal.requesting.propertyIds);
  const preWin = estimateWinProbabilities(state, state.ownership, {}, mk);
  const fromWinPre = preWin[from.id] ?? 0.25;

  let bestCash = Math.round(clamp(fairSplitCash, lowBound, highBound));
  let bestScore = -Infinity;
  const steps = 12;
  for (let i = 0; i <= steps; i += 1) {
    const candidate = roundTo5(lowBound + ((highBound - lowBound) * i) / steps);
    const fromGain = fromNoCash - candidate;
    const toGain = toNoCash + candidate;
    const acc = estimateTradeAcceptance(
      to,
      toGain,
      candidate,
      prestigeForTo,
      fromWinPre,
      state.playStyle,
    );
    const score = fromGain * acc.probability;
    if (score > bestScore) {
      bestScore = score;
      bestCash = candidate;
    }
  }

  return {
    minCash,
    maxCash,
    fairSplitCash,
    recommendedCash: Math.round(clamp(bestCash, lowBound, highBound)),
    exists: true,
  };
}

/**
 * Full game-theoretic + psychology-aware evaluation of an Official UK Monopoly trade.
 */
export function evaluateTrade(
  state: GameState,
  proposal: TradeProposal,
  markov?: MarkovResult,
): TradeEvaluation {
  const from = getPlayer(state, proposal.fromPlayerId);
  const to = getPlayer(state, proposal.toPlayerId);
  if (!from || !to || from.bankrupt || to.bankrupt || from.id === to.id) {
    const empty: TradeSideBreakdown = {
      cash: 0,
      propertyFaceValue: 0,
      mortgagedAdjustment: 0,
      goojfValue: 0,
      monopolyBonus: 0,
      blockingPenalty: 0,
      scarcityValue: 0,
      effectiveValue: 0,
      monopoliesGained: [],
      winProbDelta: 0,
    };
    return {
      fromBreakdown: empty,
      toBreakdown: empty,
      netAdvantageFrom: 0,
      netWinProbDeltaFrom: 0,
      netWinProbDeltaTo: 0,
      acceptanceProbability: 0,
      verdict: 'decline',
      summary: 'Select two distinct active players to evaluate a trade.',
      warnings: ['Invalid trade participants.'],
      mathBreakdown: [],
    };
  }

  const mk = markov ?? computeMarkov(state);
  const supply = bankSupply(state);
  const activePlayers = state.players.filter((p) => !p.bankrupt);
  const activeOpponentCount = Math.max(1, activePlayers.length - 1);
  const warnings: string[] = [];

  // Official UK rule check: no buildings allowed on involved colour groups
  const allProps = [...proposal.offering.propertyIds, ...proposal.requesting.propertyIds];
  const checkedGroups = new Set<ColourGroup>();
  for (const spaceId of allProps) {
    const sp = getSpace(spaceId);
    if (isColourGroup(sp.group) && !checkedGroups.has(sp.group)) {
      checkedGroups.add(sp.group);
      if (groupHasBuildings(state, sp.group)) {
        warnings.push(`Illegal under UK rules: sell all buildings on ${GROUP_LABELS[sp.group]} before trading.`);
      }
    }
  }

  // Mortgaged 10% transfer fee warnings
  for (const spaceId of allProps) {
    const own = state.ownership[spaceId];
    if (!own?.mortgaged) continue;
    const sp = getSpace(spaceId);
    const choice = proposal.mortgagedChoices?.[spaceId] ?? 'keep_mortgaged';
    if (choice === 'keep_mortgaged') {
      const fee = mortgageTransferFee(sp);
      const unm = unmortgageCost(sp);
      warnings.push(
        `${sp.shortName} is mortgaged: keeping it costs £${fee} (10%) now + £${unm} later (£${fee + unm} total, 60% of face vs 55% now).`,
      );
    }
  }

  const postOwnership = ownershipMapAfterProposal(state.ownership, proposal);

  const fromSide = evaluateSideMetrics(
    state,
    postOwnership,
    from,
    to,
    proposal.requesting,
    proposal.offering,
    proposal.mortgagedChoices,
    mk,
    activeOpponentCount,
    supply.housesLeft,
  );

  const toSide = evaluateSideMetrics(
    state,
    postOwnership,
    to,
    from,
    proposal.offering,
    proposal.requesting,
    proposal.mortgagedChoices,
    mk,
    activeOpponentCount,
    supply.housesLeft,
  );

  // Cash flows after exact UK mortgaged transfer choices
  const fromCashAfter =
    from.cash + proposal.requesting.cash - proposal.offering.cash - fromSide.immediateMortgageCashCost;
  const toCashAfter =
    to.cash + proposal.offering.cash - proposal.requesting.cash - toSide.immediateMortgageCashCost;

  if (fromCashAfter < 0) {
    warnings.push(`${from.name} would be £${Math.abs(fromCashAfter)} short after cash & mortgage transfer fees.`);
  }
  if (toCashAfter < 0) {
    warnings.push(`${to.name} would be £${Math.abs(toCashAfter)} short after cash & mortgage transfer fees.`);
  }

  const preWin = estimateWinProbabilities(state, state.ownership, {}, mk);
  const postWin = estimateWinProbabilities(
    state,
    postOwnership,
    { [from.id]: fromCashAfter, [to.id]: toCashAfter },
    mk,
  );

  const netWinProbDeltaFrom = (postWin[from.id] ?? 0) - (preWin[from.id] ?? 0);
  const netWinProbDeltaTo = (postWin[to.id] ?? 0) - (preWin[to.id] ?? 0);
  fromSide.breakdown.winProbDelta = netWinProbDeltaFrom;
  toSide.breakdown.winProbDelta = netWinProbDeltaTo;

  const netAdvantageFrom = Math.round(fromSide.netGainVsNoTrade);
  const netAdvantageTo = Math.round(toSide.netGainVsNoTrade);

  // Kingmaker / Embargo / Friendly-mode warnings
  const toWinPost = postWin[to.id] ?? 0;
  const fromWinPost = postWin[from.id] ?? 0;
  if (activePlayers.length >= 3 && toWinPost >= 0.48 && netWinProbDeltaTo >= 0.08) {
    warnings.push(
      `Kingmaker risk: this pushes ${to.name}'s win odds to ${Math.round(toWinPost * 100)}% (+${Math.round(netWinProbDeltaTo * 100)}pp).`,
    );
  }
  if (activePlayers.length >= 3 && fromWinPost >= 0.48 && netWinProbDeltaFrom >= 0.04) {
    warnings.push(
      `Embargo risk: hitting ${Math.round(fromWinPost * 100)}% win odds may make rivals refuse future deals.`,
    );
  }
  if (state.playStyle === 'friendly') {
    const lastPlaceId = getLastPlacePlayerId(state);
    if (lastPlaceId === to.id && (netAdvantageTo < -40 || netAdvantageFrom - netAdvantageTo > 220)) {
      warnings.push(`Friendly mode alert: this deal looks harsh on ${to.name} (currently in last place).`);
    }
  }

  // Psychology-adjusted acceptance probability for `to`
  const netCashToTo = proposal.offering.cash - proposal.requesting.cash;
  const prestigeForTo = computePrestigeDelta(proposal.offering.propertyIds, proposal.requesting.propertyIds);
  const psychAcc = estimateTradeAcceptance(
    to,
    netAdvantageTo,
    netCashToTo,
    prestigeForTo,
    preWin[from.id] ?? 0.25,
    state.playStyle,
  );

  // Verdict classification for `from`
  let verdict: TradeEvaluation['verdict'];
  if (netAdvantageFrom >= 170 && netWinProbDeltaFrom >= 0.03) {
    verdict = 'smash_accept';
  } else if (netAdvantageFrom >= 60 && netWinProbDeltaFrom >= 0.005) {
    verdict = 'strong_yes';
  } else if (netAdvantageFrom >= -30 && netWinProbDeltaFrom >= -0.015) {
    verdict = 'fair';
  } else if (netAdvantageFrom >= -130) {
    verdict = 'slightly_worse';
  } else {
    verdict = 'decline';
  }

  const fromWpLabel = `${netWinProbDeltaFrom >= 0 ? '+' : ''}${(netWinProbDeltaFrom * 100).toFixed(1)}pp`;
  const toWpLabel = `${netWinProbDeltaTo >= 0 ? '+' : ''}${(netWinProbDeltaTo * 100).toFixed(1)}pp`;
  const accPct = Math.round(psychAcc.probability * 100);

  let summary: string;
  if (verdict === 'smash_accept') {
    summary = `Huge win for ${from.name} (${fromWpLabel} win odds, +£${netAdvantageFrom} net EV) — ${accPct}% chance ${to.name} accepts.`;
  } else if (verdict === 'strong_yes') {
    summary = `Strong deal for ${from.name} (${fromWpLabel} win odds, +£${netAdvantageFrom} net EV); ${accPct}% acceptance odds.`;
  } else if (verdict === 'fair') {
    summary = `Balanced trade (${fromWpLabel} for ${from.name}, ${toWpLabel} for ${to.name}) with ${accPct}% acceptance odds.`;
  } else if (verdict === 'slightly_worse') {
    summary = `Slightly favours ${to.name} (${netAdvantageFrom >= 0 ? '+' : '-'}£${Math.abs(netAdvantageFrom)} for ${from.name}); trim cash or seek a better blocker.`;
  } else {
    summary = `Walk away — ${from.name} loses ~£${Math.abs(netAdvantageFrom)} EV (${fromWpLabel} win odds).`;
  }

  const mathBreakdown: MathBreakdownItem[] = [
    {
      label: `${from.name} Net EV`,
      value: `${netAdvantageFrom >= 0 ? '+' : '-'}£${Math.abs(netAdvantageFrom)}`,
      detail: `Win odds ${fromWpLabel}`,
      tone: netAdvantageFrom >= 50 ? 'positive' : netAdvantageFrom < -30 ? 'negative' : 'neutral',
    },
    {
      label: `${to.name} Net EV`,
      value: `${netAdvantageTo >= 0 ? '+' : '-'}£${Math.abs(netAdvantageTo)}`,
      detail: `Win odds ${toWpLabel}`,
      tone: netAdvantageTo >= 0 ? 'positive' : 'warning',
    },
    {
      label: 'Acceptance Odds',
      value: `${accPct}%`,
      detail: psychAcc.cue,
      tone: psychAcc.probability >= 0.6 ? 'positive' : psychAcc.probability >= 0.35 ? 'warning' : 'negative',
    },
  ];

  if (fromSide.breakdown.monopolyBonus !== 0 || toSide.breakdown.monopolyBonus !== 0) {
    mathBreakdown.push({
      label: 'Monopoly Value',
      value: `£${fromSide.breakdown.monopolyBonus} vs £${toSide.breakdown.monopolyBonus}`,
      detail:
        [
          fromSide.breakdown.monopoliesGained.length
            ? `${from.name}: ${fromSide.breakdown.monopoliesGained.map((g) => GROUP_LABELS[g]).join(', ')}`
            : '',
          toSide.breakdown.monopoliesGained.length
            ? `${to.name}: ${toSide.breakdown.monopoliesGained.map((g) => GROUP_LABELS[g]).join(', ')}`
            : '',
        ]
          .filter(Boolean)
          .join(' • ') || 'Station/utility synergy shift',
      tone: fromSide.breakdown.monopolyBonus >= toSide.breakdown.monopolyBonus ? 'positive' : 'warning',
    });
  }

  if (fromSide.breakdown.blockingPenalty !== 0 || toSide.breakdown.blockingPenalty !== 0) {
    mathBreakdown.push({
      label: 'Blocking Penalty',
      value: `${fromSide.breakdown.blockingPenalty} / ${toSide.breakdown.blockingPenalty}`,
      detail: 'Value lost by unlocking a rival monopoly',
      tone: fromSide.breakdown.blockingPenalty < 0 ? 'negative' : 'neutral',
    });
  }

  if (fromSide.breakdown.mortgagedAdjustment !== 0 || toSide.breakdown.mortgagedAdjustment !== 0) {
    mathBreakdown.push({
      label: 'Mortgage Transfer',
      value: `£${fromSide.breakdown.mortgagedAdjustment} / £${toSide.breakdown.mortgagedAdjustment}`,
      detail: 'Official UK: 55% unmortgage now vs 10% + 55% (60%) later',
      tone: 'warning',
    });
  }

  if (fromSide.breakdown.scarcityValue !== 0 || toSide.breakdown.scarcityValue !== 0) {
    mathBreakdown.push({
      label: 'Housing Scarcity',
      value: `${fromSide.breakdown.scarcityValue >= 0 ? '+' : ''}£${fromSide.breakdown.scarcityValue}`,
      detail: `${supply.housesLeft} green houses left in Bank`,
      tone: fromSide.breakdown.scarcityValue >= 0 ? 'positive' : 'warning',
    });
  }

  if (proposal.offering.goojfCards > 0 || proposal.requesting.goojfCards > 0) {
    const unit = computeOptimalGoojfValue(state, from.id, mk);
    mathBreakdown.push({
      label: 'GOOJF Valuation',
      value: `£${unit} each`,
      detail: 'Strictly capped at £50 (official Jail fine ceiling)',
      tone: 'neutral',
    });
  }

  return {
    fromBreakdown: fromSide.breakdown,
    toBreakdown: toSide.breakdown,
    netAdvantageFrom,
    netWinProbDeltaFrom,
    netWinProbDeltaTo,
    acceptanceProbability: psychAcc.probability,
    verdict,
    summary,
    warnings,
    mathBreakdown,
  };
}

function getTradableProperties(state: GameState, playerId: string): number[] {
  const ids: number[] = [];
  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId !== playerId) continue;
    const spaceId = Number(idStr);
    const space = getSpace(spaceId);
    if (isColourGroup(space.group) && groupHasBuildings(state, space.group)) continue;
    ids.push(spaceId);
  }
  return ids;
}

function wouldCompleteColourMonopoly(
  state: GameState,
  playerId: string,
  receivingIds: number[],
  givingIds: number[],
): boolean {
  const receiveSet = new Set(receivingIds);
  const giveSet = new Set(givingIds);

  for (const group of COLOUR_GROUPS) {
    if (ownsFullGroup(state, playerId, group)) continue;
    const groupIds = GROUP_SPACES[group];
    const gainsOne = groupIds.some((id) => receiveSet.has(id));
    if (!gainsOne) continue;
    const complete = groupIds.every((id) => {
      if (giveSet.has(id)) return false;
      return state.ownership[id]?.ownerId === playerId || receiveSet.has(id);
    });
    if (complete) return true;
  }
  return false;
}

function buildMortgageChoicesForProposal(
  state: GameState,
  fromId: string,
  toId: string,
  offeringIds: number[],
  requestingIds: number[],
): Record<number, 'unmortgage_now' | 'keep_mortgaged'> {
  const fromPlayer = getPlayer(state, fromId);
  const toPlayer = getPlayer(state, toId);
  const choices: Record<number, 'unmortgage_now' | 'keep_mortgaged'> = {};
  let fromBudget = fromPlayer?.cash ?? 0;
  let toBudget = toPlayer?.cash ?? 0;

  for (const id of requestingIds) {
    if (!state.ownership[id]?.mortgaged) continue;
    const rec = recommendMortgagedChoice(state, id, fromBudget);
    choices[id] = rec.choice;
    fromBudget -= rec.choice === 'unmortgage_now' ? unmortgageCost(getSpace(id)) : mortgageTransferFee(getSpace(id));
  }
  for (const id of offeringIds) {
    if (!state.ownership[id]?.mortgaged) continue;
    const rec = recommendMortgagedChoice(state, id, toBudget);
    choices[id] = rec.choice;
    toBudget -= rec.choice === 'unmortgage_now' ? unmortgageCost(getSpace(id)) : mortgageTransferFee(getSpace(id));
  }
  return choices;
}

/**
 * Scan legal 1-for-1, 2-for-1, 1-for-2, and cash buyout monopoly-creating trades
 * across all opponents and return the Top N ranked by win-prob gain × acceptance probability.
 * In 'friendly' mode, penalises lopsided deals that hurt whoever is in last place.
 */
export function findTopTrades(
  state: GameState,
  viewerId: string,
  limit = 3,
  markov?: MarkovResult,
): ProactiveTradeSuggestion[] {
  const viewer = getPlayer(state, viewerId);
  if (!viewer || viewer.bankrupt) return [];

  const mk = markov ?? computeMarkov(state);
  const opponents = state.players.filter((p) => !p.bankrupt && p.id !== viewerId);
  if (opponents.length === 0) return [];

  const viewerProps = getTradableProperties(state, viewerId);
  const lastPlaceId = state.playStyle === 'friendly' ? getLastPlacePlayerId(state) : null;
  const candidates: ProactiveTradeSuggestion[] = [];
  const seenKeys = new Set<string>();

  const considerCandidate = (opp: PlayerState, offeringIds: number[], requestingIds: number[]) => {
    const key = `${opp.id}|${[...offeringIds].sort((a, b) => a - b).join(',')}|${[...requestingIds].sort((a, b) => a - b).join(',')}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const viewerCompletes = wouldCompleteColourMonopoly(state, viewerId, requestingIds, offeringIds);
    const oppCompletes = wouldCompleteColourMonopoly(state, opp.id, offeringIds, requestingIds);
    if (!viewerCompletes && !oppCompletes) return;

    const mortgagedChoices = buildMortgageChoicesForProposal(state, viewerId, opp.id, offeringIds, requestingIds);

    const baseProposal: TradeProposal = {
      id: `sug_${key}`,
      fromPlayerId: viewerId,
      toPlayerId: opp.id,
      offering: { cash: 0, propertyIds: offeringIds, goojfCards: 0 },
      requesting: { cash: 0, propertyIds: requestingIds, goojfCards: 0 },
      mortgagedChoices,
    };

    const frontier = computeWinWinFrontier(state, baseProposal, mk);
    const signedCash = frontier.exists
      ? roundTo5(frontier.recommendedCash)
      : roundUpTo10(Math.max(0, Math.min(viewer.cash, frontier.minCash)));

    const offerCash = signedCash > 0 ? Math.min(viewer.cash, signedCash) : 0;
    const reqCash = signedCash < 0 ? Math.min(opp.cash, Math.abs(signedCash)) : 0;

    const proposal: TradeProposal = {
      ...baseProposal,
      offering: { ...baseProposal.offering, cash: offerCash },
      requesting: { ...baseProposal.requesting, cash: reqCash },
    };

    const evaluation = evaluateTrade(state, proposal, mk);
    // Skip clearly bad deals for the viewer or impossible acceptance
    if (evaluation.netAdvantageFrom < -15 && evaluation.netWinProbDeltaFrom <= 0) return;
    if (evaluation.acceptanceProbability < 0.18) return;

    const wpGain = Math.max(0.001, evaluation.netWinProbDeltaFrom);
    let score = wpGain * evaluation.acceptanceProbability * 1000;
    // Slight bonus for positive EV & clean win-win frontier
    score += Math.max(0, evaluation.netAdvantageFrom) * 0.18 * evaluation.acceptanceProbability;
    if (frontier.exists) score += 12;

    // Friendly mode: strongly penalise lopsided deals that crush last place
    if (lastPlaceId && opp.id === lastPlaceId) {
      if (evaluation.netWinProbDeltaTo < -0.025 || evaluation.netAdvantageFrom > 180) {
        score *= 0.25;
      }
    }

    const viewerGroups = evaluation.fromBreakdown.monopoliesGained.map((g) => GROUP_LABELS[g]);
    const oppGroups = evaluation.toBreakdown.monopoliesGained.map((g) => GROUP_LABELS[g]);
    const giveNames = offeringIds.map((id) => getSpace(id).shortName).join(' + ');
    const getNames = requestingIds.map((id) => getSpace(id).shortName).join(' + ');

    const headline = viewerGroups.length
      ? `Complete ${viewerGroups.join('/')} with ${opp.name}`
      : `Unlock ${oppGroups.join('/')} trade with ${opp.name}`;

    const giveText = giveNames ? `${giveNames}${offerCash > 0 ? ` + £${offerCash}` : ''}` : `£${offerCash}`;
    const getText = `${getNames}${reqCash > 0 ? ` + £${reqCash}` : ''}`;
    const rationale = `Offer ${giveText} for ${getText} — ${(evaluation.netWinProbDeltaFrom * 100 >= 0 ? '+' : '')}${(evaluation.netWinProbDeltaFrom * 100).toFixed(1)}pp win odds, ${Math.round(evaluation.acceptanceProbability * 100)}% accept odds.`;

    candidates.push({
      id: proposal.id,
      proposal,
      evaluation,
      headline,
      rationale,
      score,
    });
  };

  for (const opp of opponents) {
    const oppProps = getTradableProperties(state, opp.id);
    if (oppProps.length === 0) continue;

    // 1) Pure cash buyouts for a viewer monopoly-completing deed
    for (const r of oppProps) {
      if (wouldCompleteColourMonopoly(state, viewerId, [r], [])) {
        considerCandidate(opp, [], [r]);
      }
    }

    // 2) 1-for-1 swaps
    for (const o of viewerProps) {
      for (const r of oppProps) {
        considerCandidate(opp, [o], [r]);
      }
    }

    // Limit 2-for-1 / 1-for-2 scans to keep latency sub-10ms even late game
    const viewerSlice = viewerProps.slice(0, 8);
    const oppSlice = oppProps.slice(0, 8);

    // 3) 2-for-1 swaps (offer 2, get 1)
    for (let i = 0; i < viewerSlice.length; i += 1) {
      for (let j = i + 1; j < viewerSlice.length; j += 1) {
        for (const r of oppSlice) {
          if (wouldCompleteColourMonopoly(state, viewerId, [r], [viewerSlice[i], viewerSlice[j]])) {
            considerCandidate(opp, [viewerSlice[i], viewerSlice[j]], [r]);
          }
        }
      }
    }

    // 4) 1-for-2 swaps (offer 1, get 2)
    for (const o of viewerSlice) {
      for (let i = 0; i < oppSlice.length; i += 1) {
        for (let j = i + 1; j < oppSlice.length; j += 1) {
          if (
            wouldCompleteColourMonopoly(state, viewerId, [oppSlice[i], oppSlice[j]], [o]) ||
            wouldCompleteColourMonopoly(state, opp.id, [o], [oppSlice[i], oppSlice[j]])
          ) {
            considerCandidate(opp, [o], [oppSlice[i], oppSlice[j]]);
          }
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, Math.max(0, limit));
}
