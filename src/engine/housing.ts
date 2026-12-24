import {
  COLOUR_GROUPS,
  GROUP_LABELS,
  GROUP_SPACES,
  getSpace,
} from '../data/ukBoard.ts';
import type {
  BuildRecommendation,
  ColourGroup,
  GameState,
  MarkovResult,
  MathBreakdownItem,
} from '../types/game.ts';
import { computeRecommendedCashReserve } from './ev.ts';
import { computeMarkov, getPlayerLandingDistribution } from './markov.ts';
import {
  bankSupply,
  calculateRent,
  groupHasMortgage,
  ownsFullGroup,
} from './rules.ts';

const PRIORITY_RANK: Record<BuildRecommendation['priority'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  avoid: 4,
};

const HIGH_ROI_DENIAL_GROUPS: ReadonlySet<ColourGroup> = new Set([
  'orange',
  'red',
  'dark_blue',
  'yellow',
  'pink',
  'light_blue',
]);

/**
 * Exact 32-house / 12-hotel bank scarcity report with hotel downgrade lock awareness.
 */
export function computeHousingShortageStatus(state: GameState): {
  housesLeft: number;
  hotelsLeft: number;
  isCritical: boolean;
  isExhausted: boolean;
  warning?: string;
} {
  const { housesLeft, hotelsLeft, hotelsInUse } = bankSupply(state);
  const isExhausted = housesLeft === 0;
  const isCritical = housesLeft <= 8;

  let warning: string | undefined;
  if (isExhausted) {
    warning =
      hotelsInUse > 0
        ? 'Bank has 0 green houses left! Total housing freeze active — and hotel downgrades to 4 houses are locked.'
        : 'Bank has 0 green houses left! Total housing freeze active — rivals cannot build until someone sells or upgrades.';
  } else if (housesLeft < 4 && hotelsInUse > 0) {
    warning = `Only ${housesLeft} green house${housesLeft === 1 ? '' : 's'} left. Hotel downgrade lock active: hotels cannot drop to 4 houses.`;
  } else if (isCritical) {
    warning = `Housing shortage: only ${housesLeft} green house${housesLeft === 1 ? '' : 's'} left. Avoid upgrading to hotels if rivals can weaponise the returned houses.`;
  } else if (hotelsLeft === 0) {
    warning = 'All 12 red hotels are built. Further upgrades beyond 4 houses are blocked.';
  }

  return {
    housesLeft,
    hotelsLeft,
    isCritical,
    isExhausted,
    warning,
  };
}

interface RivalBuildThreat {
  playerId: string;
  playerName: string;
  group: ColourGroup;
  isComplete: boolean;
  hasLiquidity: boolean;
  bestMarginalRentGain: number;
  houseCost: number;
}

function getRivalBuildThreats(
  state: GameState,
  playerId: string,
  markov: MarkovResult,
): RivalBuildThreat[] {
  const threats: RivalBuildThreat[] = [];
  const activeOpponents = state.players.filter((p) => p.id !== playerId && !p.bankrupt);

  for (const opp of activeOpponents) {
    for (const group of COLOUR_GROUPS) {
      const ids = GROUP_SPACES[group];
      const oppOwned = ids.filter((id) => state.ownership[id]?.ownerId === opp.id);
      if (oppOwned.length < ids.length - 1) continue;

      const isComplete = oppOwned.length === ids.length && !groupHasMortgage(state, group);
      const isNearComplete = oppOwned.length === ids.length - 1 && ids.some((id) => !state.ownership[id]);

      if (!isComplete && !isNearComplete) continue;

      // Estimate best marginal rent gain per round if rival buys green houses
      let bestGain = 0;
      let houseCost = 100;
      for (const id of ids) {
        const sp = getSpace(id);
        if (!sp.rents || !sp.houseCost) continue;
        houseCost = sp.houseCost;
        const cur = state.ownership[id]?.houses ?? 0;
        if (cur >= 4) continue;
        const gain = markov.probabilities[id] * (sp.rents[cur + 1] - sp.rents[cur]);
        if (gain > bestGain) bestGain = gain;
      }

      if (bestGain > 0 || isComplete) {
        threats.push({
          playerId: opp.id,
          playerName: opp.name,
          group,
          isComplete,
          hasLiquidity: opp.cash >= houseCost,
          bestMarginalRentGain: bestGain,
          houseCost,
        });
      }
    }
  }

  return threats.sort((a, b) => {
    if (a.isComplete !== b.isComplete) return a.isComplete ? -1 : 1;
    if (a.hasLiquidity !== b.hasLiquidity) return a.hasLiquidity ? -1 : 1;
    return b.bestMarginalRentGain - a.bestMarginalRentGain;
  });
}

/**
 * Computes marginal build recommendations sorted best-first under EXACT
 * 32-house / 12-hotel scarcity and official UK even-building rules.
 * Explicitly flags dangerous hotel upgrades that return 4 green houses
 * for rivals to weaponise (`priority: 'avoid'`).
 */
export function computeBuildRecommendations(
  state: GameState,
  playerId: string,
  markov?: MarkovResult,
): BuildRecommendation[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.bankrupt) return [];

  const m = markov ?? computeMarkov(state);
  const opponents = state.players.filter((p) => p.id !== playerId && !p.bankrupt);
  const oppCount = opponents.length;
  const supply = bankSupply(state);
  const reserve = computeRecommendedCashReserve(state, playerId, m);
  const rivalThreats = getRivalBuildThreats(state, playerId, m);

  const dangerousRivalMonopolies = rivalThreats.filter(
    (t) =>
      t.isComplete ||
      (HIGH_ROI_DENIAL_GROUPS.has(t.group) && t.hasLiquidity),
  );
  const hasCompleteRivalThreat = rivalThreats.some((t) => t.isComplete);

  const dangerProbs =
    player.positionKnown && player.position !== null && !player.inJail
      ? getPlayerLandingDistribution(state, playerId, m)
      : null;

  // Compute exact 1-roll kill-zone exposure (built-up / high-rent rival squares ahead of YOU)
  let killZoneProb = 0;
  let worstKillHit = 0;
  if (dangerProbs) {
    for (let sq = 0; sq < 40; sq += 1) {
      const prob = dangerProbs[sq];
      if (prob <= 0) continue;
      const ownSq = state.ownership[sq];
      if (!ownSq || ownSq.ownerId === playerId || ownSq.mortgaged) continue;
      const rent = calculateRent(state, sq, 7);
      if (rent >= 100) {
        killZoneProb += prob;
        if (rent > worstKillHit) worstKillHit = rent;
      }
    }
  }

  // Precompute 1-roll landing distributions for active opponents with known positions
  const opponentNextRoll = opponents
    .filter((o) => o.positionKnown && o.position !== null)
    .map((o) => ({
      player: o,
      probs: getPlayerLandingDistribution(state, o.id, m),
    }));

  const recommendations: Array<{ rec: BuildRecommendation; effectiveRoi: number }> = [];

  for (const group of COLOUR_GROUPS) {
    if (!ownsFullGroup(state, playerId, group)) continue;
    if (groupHasMortgage(state, group)) continue;

    const ids = GROUP_SPACES[group];
    const minHouses = Math.min(...ids.map((id) => state.ownership[id]?.houses ?? 0));

    for (const id of ids) {
      const space = getSpace(id);
      const own = state.ownership[id];
      if (!own || !space.rents || !space.houseCost) continue;
      if (own.houses >= 5) continue;
      // Strict even-building rule: only least-developed streets in the set are buildable now
      if (own.houses > minHouses) continue;

      const fromHouses = own.houses;
      const toHouses = fromHouses + 1;
      const isHotelUpgrade = fromHouses === 4;

      // Strict bank supply check
      if (isHotelUpgrade && supply.hotelsLeft < 1) continue;
      if (!isHotelUpgrade && supply.housesLeft < 1) continue;

      const cost = space.houseCost;
      const rentDelta = space.rents[toHouses] - space.rents[fromHouses];
      const expectedRentGainPerTurn = oppCount * m.probabilities[id] * rentDelta;
      const paybackTurns =
        expectedRentGainPerTurn > 0 ? cost / expectedRentGainPerTurn : Infinity;
      const roiRatio = cost > 0 ? expectedRentGainPerTurn / cost : 0;
      const cashAfter = player.cash - cost;
      const canAfford = cashAfter >= 0;

      // Kill-zone guard: warn before converting liquid cash into 50%-liquid houses right ahead of big rival rents
      const enteringKillZone =
        killZoneProb >= 0.22 && worstKillHit > cashAfter && cashAfter >= 0;
      const safetyBufferOk = cashAfter >= reserve && !enteringKillZone;

      // Discounted 1-roll opponent ambush bonus (strictly a timing / tie-break edge,
      // never large enough to distort clearly superior long-run monopolies!)
      let ambushExpectedGain = 0;
      let ambushProbTotal = 0;
      let topAmbushName: string | null = null;
      let topAmbushProb = 0;
      let ambushIsKnockout = false;
      const newRent = space.rents[toHouses];
      for (const entry of opponentNextRoll) {
        const pHit = entry.probs[id];
        if (pHit <= 0.001) continue;
        ambushProbTotal += pHit;
        const isKo = entry.player.cash < newRent;
        ambushExpectedGain += pHit * rentDelta * (isKo ? 1.35 : 1.0);
        if (pHit > topAmbushProb) {
          topAmbushProb = pHit;
          topAmbushName = entry.player.name;
          ambushIsKnockout = isKo;
        }
      }
      // Amortize the 1-roll timing bonus over ~12 rounds so permanent ROI dominates long-run
      const ambushBonusPerRound = ambushExpectedGain * 0.12;

      // Housing-shortage denial value (locking the last green houses)
      let denialBonusPerRound = 0;
      let triggersHousingFreeze = false;
      if (!isHotelUpgrade && supply.housesLeft <= 12 && dangerousRivalMonopolies.length > 0) {
        const topThreat = dangerousRivalMonopolies[0];
        const scarcityMultiplier =
          supply.housesLeft <= 1
            ? 2.2
            : supply.housesLeft <= 4
              ? 1.5
              : supply.housesLeft <= 8
                ? 0.9
                : 0.45;
        denialBonusPerRound = topThreat.bestMarginalRentGain * scarcityMultiplier * (topThreat.isComplete ? 1.0 : 0.55);
        triggersHousingFreeze = supply.housesLeft <= 4;
      }

      // DANGEROUS HOTEL UPGRADE: upgrading returns 4 green houses to the Bank!
      const returnsHousesToThreat =
        isHotelUpgrade &&
        supply.housesLeft <= 6 &&
        dangerousRivalMonopolies.length > 0;

      const effectiveRoi =
        roiRatio + (cost > 0 ? (denialBonusPerRound + ambushBonusPerRound) / cost : 0);
      const isThreeHouseSpike = toHouses === 3;
      const ambushNote =
        topAmbushName && topAmbushProb >= 0.08
          ? ` ${topAmbushName} is 1 roll away (${(topAmbushProb * 100).toFixed(0)}%${ambushIsKnockout ? ' KO risk' : ''})!`
          : '';
      const killZoneNote = enteringKillZone
        ? ` — hold cash: ${(killZoneProb * 100).toFixed(0)}% kill-zone risk next roll (up to £${worstKillHit})`
        : '';

      let priority: BuildRecommendation['priority'];
      let reasoning: string;

      if (returnsHousesToThreat) {
        const threat = dangerousRivalMonopolies[0];
        priority = 'avoid';
        reasoning = `HOLD at 4 houses! Upgrading ${space.name} to a hotel returns 4 green houses to the bank (only ${supply.housesLeft} left), letting ${threat.playerName} build on ${GROUP_LABELS[threat.group]}!`;
      } else if (triggersHousingFreeze && hasCompleteRivalThreat && canAfford) {
        const threat = rivalThreats.find((t) => t.isComplete)!;
        priority = 'critical';
        reasoning = `LOCK THE SHORTAGE! Taking a green house on ${space.name} leaves ${supply.housesLeft - 1} in the bank and starves ${threat.playerName}'s ${GROUP_LABELS[threat.group]} monopoly.${ambushNote}`;
      } else if (!canAfford) {
        priority = 'low';
        reasoning = `Save £${cost - player.cash} more to build on ${space.name} (${fromHouses}→${toHouses}, +£${rentDelta} rent, payback ${Number.isFinite(paybackTurns) ? paybackTurns.toFixed(1) : '∞'} rounds).`;
      } else if ((isThreeHouseSpike && roiRatio >= 0.085) || roiRatio >= 0.115) {
        priority = safetyBufferOk ? 'critical' : 'high';
        reasoning = isThreeHouseSpike
          ? `Prime 3-house spike on ${space.name}: +£${rentDelta} rent for £${cost} (payback ~${paybackTurns.toFixed(1)} rounds)${killZoneNote || (safetyBufferOk ? '' : ' — tight cash buffer')}.${ambushNote}`
          : `Elite marginal ROI on ${space.name}: +£${expectedRentGainPerTurn.toFixed(1)}/round for £${cost} (payback ~${paybackTurns.toFixed(1)} rounds)${killZoneNote}.${ambushNote}`;
      } else if (roiRatio >= 0.07 || triggersHousingFreeze) {
        priority = safetyBufferOk ? 'high' : 'medium';
        reasoning = triggersHousingFreeze
          ? `High-priority scarcity build on ${space.name} (+£${rentDelta} rent, tightens bank to ${supply.housesLeft - 1} houses)${killZoneNote}.${ambushNote}`
          : `Strong build on ${space.name} (${fromHouses}→${toHouses}): +£${rentDelta} rent, payback ~${paybackTurns.toFixed(1)} rounds${killZoneNote}.${ambushNote}`;
      } else if (roiRatio >= 0.04) {
        priority = safetyBufferOk ? 'medium' : 'low';
        reasoning = `Solid build on ${space.name} (${fromHouses}→${toHouses}): +£${rentDelta} rent, payback ~${paybackTurns.toFixed(1)} rounds${killZoneNote}.${ambushNote}`;
      } else {
        priority = 'low';
        reasoning = `Low marginal return on ${space.name} (${fromHouses}→${toHouses}): +£${rentDelta} rent for £${cost} (payback ~${paybackTurns.toFixed(1)} rounds)${killZoneNote}.${ambushNote}`;
      }

      const mathBreakdown: MathBreakdownItem[] = [
        {
          label: 'Rent Jump',
          value: `£${space.rents[fromHouses]} → £${space.rents[toHouses]}`,
          detail: `+£${rentDelta} per landing (${(m.probabilities[id] * 100).toFixed(2)}% prob)`,
          tone: 'positive',
        },
        {
          label: 'Expected Gain / Round',
          value: `+£${expectedRentGainPerTurn.toFixed(1)}`,
          detail: `Payback ${Number.isFinite(paybackTurns) ? `${paybackTurns.toFixed(1)} rds` : 'N/A'} · ${(roiRatio * 100).toFixed(1)}% ROI/rd`,
          tone: roiRatio >= 0.08 ? 'positive' : 'neutral',
        },
        {
          label: 'Bank Supply Impact',
          value: isHotelUpgrade
            ? `+4 houses returned (${supply.housesLeft}→${supply.housesLeft + 4})`
            : `-1 house (${supply.housesLeft}→${supply.housesLeft - 1})`,
          detail: returnsHousesToThreat
            ? 'Arms rival monopoly!'
            : triggersHousingFreeze
              ? 'Deepens housing freeze'
              : `${supply.hotelsLeft} red hotels left`,
          tone: returnsHousesToThreat
            ? 'warning'
            : triggersHousingFreeze
              ? 'positive'
              : 'neutral',
        },
        {
          label: 'Cash After Build',
          value: `£${cashAfter}`,
          detail: `Suggested reserve £${reserve}`,
          tone: safetyBufferOk ? 'positive' : canAfford ? 'warning' : 'negative',
        },
      ];

      if (denialBonusPerRound > 0.5) {
        const threat = dangerousRivalMonopolies[0];
        mathBreakdown.push({
          label: 'Shortage Denial Value',
          value: `+£${denialBonusPerRound.toFixed(1)}/rd eq.`,
          detail: `Blocks ${threat.playerName}'s ${GROUP_LABELS[threat.group]}`,
          tone: 'positive',
        });
      }

      if (ambushProbTotal >= 0.08 && topAmbushName) {
        mathBreakdown.push({
          label: '1-Roll Ambush Timing',
          value: `${(ambushProbTotal * 100).toFixed(0)}% hit (+£${(ambushProbTotal * rentDelta).toFixed(0)} EV)`,
          detail: `${topAmbushName} closest (${(topAmbushProb * 100).toFixed(0)}%)${ambushIsKnockout ? ' · knockout shot!' : ''}`,
          tone: 'positive',
        });
      }

      if (enteringKillZone) {
        mathBreakdown.push({
          label: 'Next-Roll Kill Zone',
          value: `${(killZoneProb * 100).toFixed(0)}% hit risk`,
          detail: `Up to £${worstKillHit} ahead vs £${cashAfter} cash after build`,
          tone: 'warning',
        });
      }

      recommendations.push({
        effectiveRoi,
        rec: {
          spaceId: id,
          group,
          fromHouses,
          toHouses,
          cost,
          expectedRentGainPerTurn,
          paybackTurns,
          roiRatio,
          triggersHousingFreeze,
          cashAfter,
          safetyBufferOk,
          priority,
          reasoning,
          mathBreakdown,
        },
      });
    }
  }

  // Sort best-first: priority tier -> affordable first -> freeze trigger -> effective ROI descending
  recommendations.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.rec.priority] - PRIORITY_RANK[b.rec.priority];
    if (pDiff !== 0) return pDiff;
    const aAfford = a.rec.cashAfter >= 0 ? 1 : 0;
    const bAfford = b.rec.cashAfter >= 0 ? 1 : 0;
    if (aAfford !== bAfford) return bAfford - aAfford;
    if (a.rec.triggersHousingFreeze !== b.rec.triggersHousingFreeze) {
      return a.rec.triggersHousingFreeze ? -1 : 1;
    }
    return b.effectiveRoi - a.effectiveRoi;
  });

  return recommendations.map((item) => item.rec);
}
