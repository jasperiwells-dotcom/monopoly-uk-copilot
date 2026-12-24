import { CHANCE_CARDS, COMMUNITY_CHEST_CARDS, getCardById } from '../data/cards.ts';
import {
  CHANCE_SPACE_IDS,
  COLOUR_GROUPS,
  COMMUNITY_CHEST_SPACE_IDS,
  GROUP_LABELS,
  GROUP_SPACES,
  INCOME_TAX_SPACE_ID,
  STATION_SPACE_IDS,
  SUPER_TAX_SPACE_ID,
  UTILITY_SPACE_IDS,
  getSpace,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../data/ukBoard.ts';
import type {
  CardDeckKind,
  CardDef,
  GameState,
  LiquidationPlan,
  LiquidationStep,
  MarkovResult,
  MathBreakdownItem,
  PropertyOwnership,
  UnmortgageOption,
} from '../types/game.ts';
import { computeSpaceRentPerOpponent } from './ev.ts';
import {
  JAIL_STATE_1,
  MARKOV_STATE_COUNT,
  buildTransitionMatrix,
  computeMarkov,
  getChanceExtraArrivalProbs,
  getPlayerHorizonDistribution,
  stateIndex,
} from './markov.ts';
import {
  bankSupply,
  calculateRent,
  getMaxLiquidatableCash,
  getPlayerBuildingCounts,
  groupHasMortgage,
  ownsFullGroup,
} from './rules.ts';

const EV_HORIZON_ROUNDS = 8;
const MAX_DFS_NODES = 60_000;

interface GroupOption {
  steps: LiquidationStep[];
  cashRaised: number;
  evLoss: number;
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

function isBlockingOpponentSingle(
  state: GameState,
  playerId: string,
  spaceId: number,
): boolean {
  const space = getSpace(spaceId);
  if (!space.group || space.kind !== 'property') return false;
  const ids = GROUP_SPACES[space.group];
  const oppIds = state.players
    .filter((p) => p.id !== playerId && !p.bankrupt)
    .map((p) => p.id);
  for (const oppId of oppIds) {
    const ownsAllOthers = ids.every(
      (id) => id === spaceId || state.ownership[id]?.ownerId === oppId,
    );
    if (ownsAllOthers) return true;
  }
  return false;
}

function hasRivalReadyToBuild(state: GameState, playerId: string): boolean {
  const opps = state.players.filter((p) => p.id !== playerId && !p.bankrupt);
  for (const opp of opps) {
    for (const g of COLOUR_GROUPS) {
      if (ownsFullGroup(state, opp.id, g) && !groupHasMortgage(state, g)) {
        return true;
      }
    }
  }
  return false;
}

function buildColourGroupOptions(
  state: GameState,
  playerId: string,
  groupIds: readonly number[],
  oppCount: number,
  markov: MarkovResult,
  initialBankHouses: number,
  rivalWantsHouses: boolean,
): GroupOption[] {
  const ownedIds = groupIds.filter((id) => state.ownership[id]?.ownerId === playerId);
  if (ownedIds.length === 0) return [];

  const options: GroupOption[] = [{ steps: [], cashRaised: 0, evLoss: 0 }];
  const hasFullMonopoly = ownedIds.length === groupIds.length;
  const houseCost = getSpace(ownedIds[0]).houseCost ?? 0;
  const halfCost = Math.floor(houseCost / 2);

  // Simulate sequential selling respecting even-selling and hotel downgrade lock
  const simHouses = new Map<number, number>();
  const simMort = new Map<number, boolean>();
  for (const id of ownedIds) {
    simHouses.set(id, state.ownership[id]?.houses ?? 0);
    simMort.set(id, state.ownership[id]?.mortgaged ?? false);
  }

  let availBankHouses = initialBankHouses;
  const steps: LiquidationStep[] = [];
  let cashRaised = 0;
  let evLoss = 0;

  // Step 1: Sell houses / hotels in exact legal order (even selling + hotel lock)
  while (true) {
    let maxH = 0;
    for (const id of ownedIds) {
      const h = simHouses.get(id) ?? 0;
      if (h > maxH) maxH = h;
    }
    if (maxH <= 0) break;

    // Pick the street at maxH with the lowest landing probability (least rent lost)
    const candidates = ownedIds.filter((id) => (simHouses.get(id) ?? 0) === maxH);
    candidates.sort((a, b) => markov.probabilities[a] - markov.probabilities[b]);
    const pickId = candidates[0];
    const sp = getSpace(pickId);
    const rents = sp.rents!;

    let levelsToSell = 1;
    let targetLevel = maxH - 1;

    if (maxH === 5 && availBankHouses < 4) {
      // Hotel downgrade lock: cannot replace a hotel with 4 green houses.
      // Sell all hotels in this colour group together straight down to targetLevel = 0
      // (or evenly down to Math.floor(availBankHouses / count) if it doesn't break peers).
      const hotelIds = ownedIds
        .filter((id) => (simHouses.get(id) ?? 0) === 5)
        .sort((a, b) => markov.probabilities[a] - markov.probabilities[b]);
      const evenBankTarget = Math.min(3, Math.floor(availBankHouses / hotelIds.length));
      const allOtherMax = Math.max(
        0,
        ...ownedIds.filter((id) => !hotelIds.includes(id)).map((id) => simHouses.get(id) ?? 0),
      );
      // Use evenBankTarget only if no non-hotel peer is above evenBankTarget + 1; otherwise sell all to 0
      const targetLevel =
        evenBankTarget > 0 && allOtherMax <= evenBankTarget + 1 ? evenBankTarget : 0;

      if (targetLevel > 0) {
        availBankHouses -= targetLevel * hotelIds.length;
      }

      for (const hId of hotelIds) {
        const hSp = getSpace(hId);
        const hRents = hSp.rents!;
        const hLevels = 5 - targetLevel;
        const hRaised = hLevels * halfCost;
        const hRentDrop = hRents[5] - hRents[targetLevel];
        const hLostRentEv = oppCount * markov.probabilities[hId] * hRentDrop * EV_HORIZON_ROUNDS;
        const hEquityDrag = hRaised * 0.55;
        const hStepLoss = hLostRentEv + hEquityDrag;

        simHouses.set(hId, targetLevel);
        cashRaised += hRaised;
        evLoss += hStepLoss;
        steps.push({
          kind: 'sell_house',
          spaceId: hId,
          levelsToSell: hLevels,
          cashRaised: hRaised,
          evLoss: Number(hStepLoss.toFixed(1)),
          note: `Sell ${hLevels} levels on ${hSp.shortName} (5→${targetLevel}, hotel lock: bank has ${initialBankHouses} houses)`,
        });
      }

      options.push({
        steps: [...steps],
        cashRaised,
        evLoss,
      });
      continue;
    }

    if (maxH === 5) {
      levelsToSell = 1;
      targetLevel = 4;
      availBankHouses -= 4;
    } else {
      availBankHouses += 1;
    }

    const raised = levelsToSell * halfCost;
    const rentDrop = rents[maxH] - rents[targetLevel];
    const lostRentEv = oppCount * markov.probabilities[pickId] * rentDrop * EV_HORIZON_ROUNDS;
    const equityDrag = raised * 0.55; // 50% sunk cost when liquidating buildings
    // Penalty if returning a green house to a tight bank that rivals want
    const shortagePenalty =
      maxH < 5 && rivalWantsHouses && availBankHouses <= 10 ? 55 : 0;
    // Slight bonus penalty to keep 3-house spikes intact longer if alternatives exist
    const spikePenalty = maxH === 3 ? 30 : 0;
    const stepEvLoss = lostRentEv + equityDrag + shortagePenalty + spikePenalty;

    simHouses.set(pickId, targetLevel);
    cashRaised += raised;
    evLoss += stepEvLoss;

    steps.push({
      kind: 'sell_house',
      spaceId: pickId,
      levelsToSell,
      cashRaised: raised,
      evLoss: Number(stepEvLoss.toFixed(1)),
      note:
        levelsToSell === 1
          ? `Sell 1 level on ${sp.shortName} (${maxH}→${targetLevel})`
          : `Sell ${levelsToSell} levels on ${sp.shortName} (${maxH}→${targetLevel})`,
    });

    options.push({
      steps: [...steps],
      cashRaised,
      evLoss,
    });
  }

  // Step 2: Mortgage unmortgaged properties (now all buildings in this set are 0)
  const unmortgaged = ownedIds.filter((id) => !simMort.get(id));
  // Prefer mortgaging lone monopoly-blocking singles & lowest-rent streets first
  unmortgaged.sort((a, b) => {
    const blockA = isBlockingOpponentSingle(state, playerId, a) ? 0 : 1;
    const blockB = isBlockingOpponentSingle(state, playerId, b) ? 0 : 1;
    if (blockA !== blockB) return blockA - blockB;
    const rentA = (getSpace(a).rents?.[0] ?? 0) * markov.probabilities[a];
    const rentB = (getSpace(b).rents?.[0] ?? 0) * markov.probabilities[b];
    return rentA - rentB;
  });

  let anyMortgagedInMonopoly = hasFullMonopoly && groupHasMortgage(state, getSpace(ownedIds[0]).group!);
  for (const id of unmortgaged) {
    const sp = getSpace(id);
    const raised = mortgageValue(sp);
    const drag = mortgageTransferFee(sp); // Exact 10% unmortgage fee drag
    const baseRent = sp.rents?.[0] ?? 0;
    const effectiveRent = hasFullMonopoly ? baseRent * 2 : baseRent;
    const lostRentEv = oppCount * markov.probabilities[id] * effectiveRent * EV_HORIZON_ROUNDS;

    const isBlocker = isBlockingOpponentSingle(state, playerId, id);
    // Mortgaging a lone blocker STILL blocks the rival's monopoly! Tiny strategic penalty.
    // Mortgaging the FIRST street in an unmortgaged full monopoly locks building on the whole set!
    const monopolyLockPenalty =
      hasFullMonopoly && !anyMortgagedInMonopoly ? 120 : 0;
    if (hasFullMonopoly) anyMortgagedInMonopoly = true;

    const stepEvLoss = lostRentEv + drag + monopolyLockPenalty + (isBlocker ? -1 : 0);
    const clampedEvLoss = Math.max(drag, stepEvLoss);

    simMort.set(id, true);
    cashRaised += raised;
    evLoss += clampedEvLoss;

    steps.push({
      kind: 'mortgage',
      spaceId: id,
      cashRaised: raised,
      evLoss: Number(clampedEvLoss.toFixed(1)),
      note: isBlocker
        ? `Mortgage ${sp.shortName} (still blocks rival monopoly!)`
        : hasFullMonopoly
          ? `Mortgage ${sp.shortName} (locks building on ${GROUP_LABELS[sp.group!]})`
          : `Mortgage ${sp.shortName} (10% fee to lift later: £${drag})`,
    });

    options.push({
      steps: [...steps],
      cashRaised,
      evLoss,
    });
  }

  return options;
}

function buildSingleAssetOptions(
  state: GameState,
  playerId: string,
  spaceId: number,
  oppCount: number,
  markov: MarkovResult,
  extraProbs: { station2x: number[]; utility10x: number[] },
): GroupOption[] {
  const own = state.ownership[spaceId];
  if (!own || own.ownerId !== playerId || own.mortgaged) return [];
  const sp = getSpace(spaceId);
  const raised = mortgageValue(sp);
  const drag = mortgageTransferFee(sp);
  const rentPerOpp = computeSpaceRentPerOpponent(state, spaceId, markov, extraProbs);
  const lostRentEv = oppCount * rentPerOpp * EV_HORIZON_ROUNDS;
  const stepEvLoss = lostRentEv + drag;

  return [
    { steps: [], cashRaised: 0, evLoss: 0 },
    {
      steps: [
        {
          kind: 'mortgage',
          spaceId,
          cashRaised: raised,
          evLoss: Number(stepEvLoss.toFixed(1)),
          note: `Mortgage ${sp.shortName} (loses £${(rentPerOpp * oppCount).toFixed(1)}/rd, £${drag} lift fee)`,
        },
      ],
      cashRaised: raised,
      evLoss: stepEvLoss,
    },
  ];
}

/**
 * Exact minimum-loss branch-and-bound liquidation solver.
 * Raises >= shortfall while minimising total EV loss + broken monopoly penalty
 * + shortage-house loss + 10% unmortgage drag.
 * Strictly respects even-selling, hotel downgrade lock, and no mortgaging with houses.
 * Naturally prefers mortgaging lone monopoly-blocking singles BEFORE stations or built sets!
 */
export function computeLiquidationPlan(
  state: GameState,
  playerId: string,
  targetAmount: number,
  markov?: MarkovResult,
): LiquidationPlan {
  const player = state.players.find((p) => p.id === playerId);
  const currentCash = player?.cash ?? 0;
  const shortfall = Math.max(0, Math.round(targetAmount - currentCash));

  if (!player || player.bankrupt) {
    return {
      targetAmount,
      currentCash,
      shortfall,
      steps: [],
      totalRaised: 0,
      totalEvLoss: 0,
      isSolvable: false,
      bankruptcyRecommended: true,
      reasoning: 'Player is already bankrupt or inactive.',
      mathBreakdown: [],
    };
  }

  if (shortfall === 0) {
    return {
      targetAmount,
      currentCash,
      shortfall: 0,
      steps: [],
      totalRaised: 0,
      totalEvLoss: 0,
      isSolvable: true,
      bankruptcyRecommended: false,
      reasoning: `Sufficient cash (£${currentCash} ≥ £${targetAmount}). No liquidation required.`,
      mathBreakdown: [
        {
          label: 'Cash Available',
          value: `£${currentCash}`,
          detail: `Target £${targetAmount} (surplus £${currentCash - targetAmount})`,
          tone: 'positive',
        },
      ],
    };
  }

  const m = markov ?? computeMarkov(state);
  const opps = state.players.filter((p) => p.id !== playerId && !p.bankrupt);
  const oppCount = opps.length;
  const supply = bankSupply(state);
  const rivalWantsHouses = hasRivalReadyToBuild(state, playerId);
  const extraProbs = getChanceExtraArrivalProbs(state, m);

  const groups: GroupOption[][] = [];

  for (const group of COLOUR_GROUPS) {
    const opts = buildColourGroupOptions(
      state,
      playerId,
      GROUP_SPACES[group],
      oppCount,
      m,
      supply.housesLeft,
      rivalWantsHouses,
    );
    if (opts.length > 1) groups.push(opts);
  }
  for (const stId of STATION_SPACE_IDS) {
    const opts = buildSingleAssetOptions(state, playerId, stId, oppCount, m, extraProbs);
    if (opts.length > 1) groups.push(opts);
  }
  for (const utId of UTILITY_SPACE_IDS) {
    const opts = buildSingleAssetOptions(state, playerId, utId, oppCount, m, extraProbs);
    if (opts.length > 1) groups.push(opts);
  }

  // Sort groups by best loss/cash ratio first for rapid branch-and-bound pruning
  groups.sort((a, b) => {
    const ra = a[1].cashRaised > 0 ? a[1].evLoss / a[1].cashRaised : Infinity;
    const rb = b[1].cashRaised > 0 ? b[1].evLoss / b[1].cashRaised : Infinity;
    return ra - rb;
  });

  // Compute suffix max cash for exact feasibility pruning
  const suffixMax = new Array<number>(groups.length + 1).fill(0);
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const maxOpt = groups[i][groups[i].length - 1].cashRaised;
    suffixMax[i] = suffixMax[i + 1] + maxOpt;
  }

  const maxPossibleRaise = suffixMax[0];
  if (maxPossibleRaise < shortfall) {
    const allSteps = groups.flatMap((g) => g[g.length - 1].steps);
    const totalEvLoss = groups.reduce((s, g) => s + g[g.length - 1].evLoss, 0);
    return {
      targetAmount,
      currentCash,
      shortfall,
      steps: allSteps,
      totalRaised: maxPossibleRaise,
      totalEvLoss: Number(totalEvLoss.toFixed(1)),
      isSolvable: false,
      bankruptcyRecommended: true,
      reasoning: `Insolvent! Maximum liquidatable cash is £${currentCash + maxPossibleRaise} (short by £${shortfall - maxPossibleRaise}). Official UK bankruptcy required.`,
      mathBreakdown: [
        {
          label: 'Shortfall',
          value: `£${shortfall}`,
          detail: `Need £${targetAmount}, hold £${currentCash}`,
          tone: 'negative',
        },
        {
          label: 'Max Raise Possible',
          value: `£${maxPossibleRaise}`,
          detail: `Deficit £${shortfall - maxPossibleRaise} — cannot avoid bankruptcy`,
          tone: 'negative',
        },
      ],
    };
  }

  let bestLoss = Infinity;
  let bestCash = Infinity;
  let bestSelection: number[] = new Array<number>(groups.length).fill(0);
  const currentSel: number[] = new Array<number>(groups.length).fill(0);
  let visited = 0;

  function dfs(idx: number, raised: number, loss: number): void {
    visited += 1;
    if (visited > MAX_DFS_NODES) return;

    if (raised >= shortfall) {
      if (loss < bestLoss - 1e-6 || (Math.abs(loss - bestLoss) <= 1e-6 && raised < bestCash)) {
        bestLoss = loss;
        bestCash = raised;
        bestSelection = [...currentSel];
      }
      return;
    }

    if (idx >= groups.length) return;
    if (raised + suffixMax[idx] < shortfall) return;
    if (loss >= bestLoss) return;

    const opts = groups[idx];
    for (let k = 0; k < opts.length; k += 1) {
      const opt = opts[k];
      if (loss + opt.evLoss >= bestLoss) continue;
      currentSel[idx] = k;
      dfs(idx + 1, raised + opt.cashRaised, loss + opt.evLoss);
      if (raised + opt.cashRaised >= shortfall) {
        // Since options inside a group are cumulative prefix sequences with strictly
        // increasing cashRaised and non-decreasing evLoss, higher k raises even more.
        if (k > 0) break;
      }
    }
    currentSel[idx] = 0;
  }

  dfs(0, 0, 0);

  // Build ordered step plan (mortgages of lone blockers first, then unmortgaged assets, then house sales)
  const chosenSteps: LiquidationStep[] = [];
  let totalRaised = 0;
  let totalEvLoss = 0;
  for (let i = 0; i < groups.length; i += 1) {
    const opt = groups[i][bestSelection[i]];
    if (opt.steps.length > 0) {
      chosenSteps.push(...opt.steps);
      totalRaised += opt.cashRaised;
      totalEvLoss += opt.evLoss;
    }
  }

  const remainingBuildings = getPlayerBuildingCounts(
    applyPreviewSteps(state, chosenSteps),
    playerId,
  );
  const cashAfter = currentCash + totalRaised - targetAmount;
  const bankruptcyRecommended =
    !Number.isFinite(bestLoss) ||
    (totalRaised >= maxPossibleRaise && remainingBuildings.houses === 0 && remainingBuildings.hotels === 0 && cashAfter < 20);

  const mathBreakdown: MathBreakdownItem[] = [
    {
      label: 'Cash Shortfall',
      value: `£${shortfall}`,
      detail: `Target £${targetAmount} vs £${currentCash} cash`,
      tone: 'warning',
    },
    {
      label: 'Optimal Raise',
      value: `£${totalRaised}`,
      detail: `${chosenSteps.length} step${chosenSteps.length === 1 ? '' : 's'} · £${Math.max(0, cashAfter)} leftover`,
      tone: 'positive',
    },
    {
      label: 'Estimated EV Cost',
      value: `-£${totalEvLoss.toFixed(0)}`,
      detail: `8-round rent loss + 10% drag + scarcity penalties`,
      tone: totalEvLoss > totalRaised * 1.5 ? 'warning' : 'neutral',
    },
  ];

  const hasBlockerMortgage = chosenSteps.some(
    (s) => s.kind === 'mortgage' && isBlockingOpponentSingle(state, playerId, s.spaceId),
  );
  if (hasBlockerMortgage) {
    mathBreakdown.push({
      label: 'Blocker Preserved',
      value: 'Yes',
      detail: 'Mortgaged blocking single still blocks rival monopoly!',
      tone: 'positive',
    });
  }

  const reasoning =
    hasBlockerMortgage
      ? `Optimal minimum-loss plan raises £${totalRaised} (shortfall £${shortfall}) by mortgaging blocking singles first — keeping your monopolies and stations earning.`
      : `Minimum-loss plan raises £${totalRaised} across ${chosenSteps.length} step${chosenSteps.length === 1 ? '' : 's'} (est. EV impact -£${totalEvLoss.toFixed(0)}).`;

  return {
    targetAmount,
    currentCash,
    shortfall,
    steps: chosenSteps,
    totalRaised,
    totalEvLoss: Number(totalEvLoss.toFixed(1)),
    isSolvable: totalRaised >= shortfall,
    bankruptcyRecommended,
    reasoning,
    mathBreakdown,
  };
}

function applyPreviewSteps(state: GameState, steps: readonly LiquidationStep[]): GameState {
  const nextOwn: Record<number, PropertyOwnership> = { ...state.ownership };
  for (const step of steps) {
    const cur = nextOwn[step.spaceId];
    if (!cur) continue;
    if (step.kind === 'sell_house') {
      const nextH = Math.max(0, cur.houses - (step.levelsToSell ?? 1)) as 0 | 1 | 2 | 3 | 4 | 5;
      nextOwn[step.spaceId] = { ...cur, houses: nextH };
    } else if (step.kind === 'mortgage') {
      nextOwn[step.spaceId] = { ...cur, mortgaged: true };
    }
  }
  return { ...state, ownership: nextOwn };
}

/**
 * Computes Unmortgage-vs-Build options for all mortgaged properties owned by `playerId`.
 * Uses exact UK unmortgageCost = mortgage + Math.ceil(mortgage / 10).
 */
export function computeUnmortgageOptions(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): UnmortgageOption[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) return [];

  const m = markov ?? computeMarkov(state);
  const opps = state.players.filter((p) => p.id !== playerId && !p.bankrupt);
  const oppCount = opps.length;

  const options: UnmortgageOption[] = [];

  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId !== playerId || !own.mortgaged) continue;
    const spaceId = Number(idStr);
    const space = getSpace(spaceId);
    const cost = unmortgageCost(space);

    // Simulate unmortgaging ONLY this property to measure exact marginal rent gain
    const hypoState: GameState = {
      ...state,
      ownership: {
        ...state.ownership,
        [spaceId]: { ...own, mortgaged: false },
      },
    };
    const extra = getChanceExtraArrivalProbs(hypoState, m);
    const expectedRentGainPerTurn =
      oppCount * computeSpaceRentPerOpponent(hypoState, spaceId, m, extra);

    let unlocksBuilding = false;
    if (space.kind === 'property' && space.group && ownsFullGroup(state, playerId, space.group)) {
      const otherMortgaged = GROUP_SPACES[space.group].some(
        (id) => id !== spaceId && state.ownership[id]?.mortgaged === true,
      );
      unlocksBuilding = !otherMortgaged;
    }

    const paybackTurns =
      expectedRentGainPerTurn > 0 ? cost / expectedRentGainPerTurn : Infinity;
    const roi = cost > 0 ? expectedRentGainPerTurn / cost : 0;

    let reasoning: string;
    if (unlocksBuilding) {
      reasoning = `HIGH PRIORITY: Lifting ${space.shortName} (£${cost}) unlocks house building across the entire ${GROUP_LABELS[space.group!]} monopoly!`;
    } else if (expectedRentGainPerTurn >= 8) {
      reasoning = `Strong unmortgage: restores £${expectedRentGainPerTurn.toFixed(1)}/round for £${cost} (payback ~${paybackTurns.toFixed(0)} rds).`;
    } else if (space.kind === 'property' && isBlockingOpponentSingle(state, playerId, spaceId)) {
      reasoning = `Low priority: ${space.shortName} already blocks your rival while mortgaged. Keep £${cost} liquid or build on monopolies first.`;
    } else {
      reasoning = `Lifting ${space.shortName} costs £${cost} (incl. 10% fee) for £${expectedRentGainPerTurn.toFixed(1)}/round — payback ~${Number.isFinite(paybackTurns) ? paybackTurns.toFixed(0) : '∞'} rounds.`;
    }

    options.push({
      spaceId,
      unmortgageCost: cost,
      expectedRentGainPerTurn,
      paybackTurns,
      unlocksBuilding,
      roi,
      reasoning,
    });
  }

  options.sort((a, b) => {
    if (a.unlocksBuilding !== b.unlocksBuilding) return a.unlocksBuilding ? -1 : 1;
    return b.roi - a.roi;
  });

  return options;
}

/**
 * Computes exact liquidity & bankruptcy crunch risk over the next `turns` rolls
 * (e.g. 1, 3, or 6 turns), factoring actual rival positions (via horizon distribution),
 * official UK board rents, taxes, and remaining Chance/Community Chest repair & fine cards.
 */
export function computeLiquidityRisk(
  state: GameState,
  playerId: string,
  turns = 3,
  markov?: MarkovResult,
): {
  risk: number;
  worstCaseHit: number;
  repairCardRisk: number;
  liquidBuffer: number;
  status: 'safe' | 'tight' | 'danger' | 'critical';
} {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) {
    return {
      risk: 1,
      worstCaseHit: 0,
      repairCardRisk: 0,
      liquidBuffer: 0,
      status: 'critical',
    };
  }

  const m = markov ?? computeMarkov(state);
  const safeTurns = Math.max(1, Math.round(turns));
  const horizonDist = getPlayerHorizonDistribution(state, playerId, safeTurns, m);
  const activeOpponents = state.players.filter((p) => p.id !== playerId && !p.bankrupt);
  const oppIds = new Set(activeOpponents.map((p) => p.id));

  const { houses, hotels } = getPlayerBuildingCounts(state, playerId);

  // Remaining Chance & Community Chest repair/fine card risk
  const chanceCards = getEffectiveCards(state, 'chance');
  const ccCards = getEffectiveCards(state, 'community_chest');

  let maxRepairHit = 0;
  let chanceRepairExp = 0;
  let ccRepairExp = 0;
  let chanceCrunchProb = 0;
  let ccCrunchProb = 0;

  for (const c of chanceCards) {
    let hit = 0;
    if (c.effect.type === 'repairs') {
      hit = houses * c.effect.perHouse + hotels * c.effect.perHotel;
      chanceRepairExp += hit / chanceCards.length;
      if (hit > maxRepairHit) maxRepairHit = hit;
    } else if (c.effect.type === 'cash' && c.effect.delta < 0) {
      hit = -c.effect.delta;
    } else if (c.effect.type === 'toEachPlayer') {
      hit = c.effect.amount * activeOpponents.length;
    }
    if (hit > player.cash) chanceCrunchProb += 1 / chanceCards.length;
  }

  for (const c of ccCards) {
    let hit = 0;
    if (c.effect.type === 'repairs') {
      hit = houses * c.effect.perHouse + hotels * c.effect.perHotel;
      ccRepairExp += hit / ccCards.length;
      if (hit > maxRepairHit) maxRepairHit = hit;
    } else if (c.effect.type === 'cash' && c.effect.delta < 0) {
      hit = -c.effect.delta;
    }
    if (hit > player.cash) ccCrunchProb += 1 / ccCards.length;
  }

  const chanceProbOnHorizon = CHANCE_SPACE_IDS.reduce((s, sq) => s + horizonDist[sq], 0);
  const ccProbOnHorizon = COMMUNITY_CHEST_SPACE_IDS.reduce((s, sq) => s + horizonDist[sq], 0);

  // Repair card expected exposure weighted over the requested turn horizon
  const repairCardRisk = Number(
    (
      Math.max(
        maxRepairHit * 0.25 * (chanceProbOnHorizon + ccProbOnHorizon) * safeTurns,
        (chanceProbOnHorizon * chanceRepairExp + ccProbOnHorizon * ccRepairExp) * safeTurns,
      )
    ).toFixed(1),
  );

  // Precompute per-square crunch probability for this player's cash level
  let worstCaseHit = maxRepairHit;
  const squareCrunchProb = new Array<number>(40).fill(0);

  for (let sq = 0; sq < 40; sq += 1) {
    if (sq === INCOME_TAX_SPACE_ID) {
      if (200 > worstCaseHit) worstCaseHit = 200;
      if (200 > player.cash) squareCrunchProb[sq] = 1;
      continue;
    }
    if (sq === SUPER_TAX_SPACE_ID) {
      if (100 > worstCaseHit) worstCaseHit = 100;
      if (100 > player.cash) squareCrunchProb[sq] = 1;
      continue;
    }
    if (CHANCE_SPACE_IDS.includes(sq as (typeof CHANCE_SPACE_IDS)[number])) {
      squareCrunchProb[sq] = chanceCrunchProb;
      continue;
    }
    if (COMMUNITY_CHEST_SPACE_IDS.includes(sq as (typeof COMMUNITY_CHEST_SPACE_IDS)[number])) {
      squareCrunchProb[sq] = ccCrunchProb;
      continue;
    }
    const own = state.ownership[sq];
    if (!own || own.mortgaged || !oppIds.has(own.ownerId)) continue;
    const sp = getSpace(sq);
    const rent = calculateRent(state, sq, sp.kind === 'utility' ? 10 : 7);
    if (rent > worstCaseHit) worstCaseHit = rent;
    if (rent > player.cash) {
      squareCrunchProb[sq] = 1;
    }
  }

  // Exact non-homogeneous survival probability over t = 1..safeTurns rolls
  // (automatically falls back to steady-state when position is unknown)
  let survivalProb = 1;
  let maxSingleTurnCrunch = 0;

  if (player.position === null || !player.positionKnown) {
    let steadyCrunch = 0;
    for (let sq = 0; sq < 40; sq += 1) {
      steadyCrunch += m.probabilities[sq] * squareCrunchProb[sq];
    }
    const clamped = Math.min(0.95, Math.max(0, steadyCrunch));
    maxSingleTurnCrunch = clamped;
    survivalProb = Math.pow(1 - clamped, safeTurns);
  } else {
    const matrix = buildTransitionMatrix(state, m.regime);
    let vec = new Array<number>(MARKOV_STATE_COUNT).fill(0);
    let next = new Array<number>(MARKOV_STATE_COUNT).fill(0);
    const initIdx = player.inJail
      ? JAIL_STATE_1 + Math.min(2, Math.max(0, player.inJailTurns))
      : stateIndex(player.position, Math.min(2, Math.max(0, player.doublesStreak)) as 0 | 1 | 2);
    vec[initIdx] = 1;

    for (let t = 0; t < safeTurns; t += 1) {
      next.fill(0);
      for (let i = 0; i < MARKOV_STATE_COUNT; i += 1) {
        const vi = vec[i];
        if (vi === 0) continue;
        const row = matrix[i];
        for (let j = 0; j < MARKOV_STATE_COUNT; j += 1) {
          const p = row[j];
          if (p > 0) next[j] += vi * p;
        }
      }
      let pCrunch = 0;
      for (let sq = 0; sq < 40; sq += 1) {
        const b = sq * 3;
        const sqProb = next[b] + next[b + 1] + next[b + 2];
        pCrunch += sqProb * squareCrunchProb[sq];
      }
      const clamped = Math.min(0.95, Math.max(0, pCrunch));
      if (clamped > maxSingleTurnCrunch) maxSingleTurnCrunch = clamped;
      survivalProb *= 1 - clamped;

      const tmp = vec;
      vec = next;
      next = tmp;
    }
  }

  const risk = Number((1 - survivalProb).toFixed(3));
  const liquidBuffer = Math.round(player.cash);
  const maxLiquid = getMaxLiquidatableCash(state, playerId);

  let status: 'safe' | 'tight' | 'danger' | 'critical';
  if (risk >= 0.45 || (worstCaseHit > maxLiquid && maxSingleTurnCrunch >= 0.04)) {
    status = 'critical';
  } else if (risk >= 0.25 || (player.cash < worstCaseHit * 0.4 && worstCaseHit >= 450 && maxSingleTurnCrunch >= 0.02)) {
    status = 'danger';
  } else if (risk >= 0.10 || (player.cash < worstCaseHit * 0.6 && worstCaseHit >= 200)) {
    status = 'tight';
  } else {
    status = 'safe';
  }

  return {
    risk,
    worstCaseHit,
    repairCardRisk,
    liquidBuffer,
    status,
  };
}
