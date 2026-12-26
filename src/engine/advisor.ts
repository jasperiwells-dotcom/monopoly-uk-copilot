import { GROUP_LABELS, getSpace, isColourGroup, mortgageTransferFee, unmortgageCost } from '../data/ukBoard.ts';
import { getCardById } from '../data/cards.ts';
import type {
  AdvisorVerdict,
  GameState,
  MarkovResult,
  MathBreakdownItem,
  PlayerState,
  PlayerWinStats,
  TradeProposal,
} from '../types/game.ts';

export function tradeSuggestionKey(proposal: TradeProposal): string {
  const off = [...proposal.offering.propertyIds].sort((a, b) => a - b).join(',');
  const req = [...proposal.requesting.propertyIds].sort((a, b) => a - b).join(',');
  return `trade:${proposal.fromPlayerId}:${proposal.toPlayerId}:${off}:${req}`;
}
import {
  computeAuctionAdvice,
  computeBuyAdvice,
  computeExpectedRentPerTurn,
  computeJailAdvice,
} from './ev.ts';
import { computeBuildRecommendations } from './housing.ts';
import { computeLiquidationPlan, computeUnmortgageOptions } from './liquidation.ts';
import { computeMarkov, getThreatMap } from './markov.ts';
import { getCoachingCue } from './psychology.ts';
import {
  bankSupply,
  calculateRent,
  getMonopoliesForPlayer,
  getPlayerNetWorth,
} from './rules.ts';
import {
  computeOptimalGoojfValue,
  findTopTrades,
  recommendMortgagedChoice,
} from './trades.ts';

function getPlayer(state: GameState, playerId: string): PlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

function getWinProbForPlayer(
  winStats: PlayerWinStats[] | undefined,
  playerId: string,
): number | undefined {
  if (!winStats) return undefined;
  const entry = winStats.find((s) => s.playerId === playerId);
  return entry?.winProbability;
}

function formatPct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function findHighestRiskOpponent(
  state: GameState,
  viewerId: string,
): PlayerState | undefined {
  const opponents = state.players.filter((p) => !p.bankrupt && p.id !== viewerId);
  if (opponents.length === 0) return undefined;
  return opponents.reduce((best, curr) => {
    const bestScore = best.psychology.auctionAggression + best.psychology.currentTilt * 0.6;
    const currScore = curr.psychology.auctionAggression + curr.psychology.currentTilt * 0.6;
    return currScore > bestScore ? curr : best;
  });
}

function summarizeDeckOdds(state: GameState, deckKind: 'chance' | 'community_chest'): {
  total: number;
  positiveCashPct: number;
  negativeCashPct: number;
  movementPct: number;
  jailPct: number;
  goojfAvailable: boolean;
  goojfPct: number;
} {
  const deck = state.decks[deckKind];
  const ids = deck.remaining;
  const total = Math.max(1, ids.length);
  let posCash = 0;
  let negCash = 0;
  let move = 0;
  let jail = 0;
  let goojf = 0;

  for (const id of ids) {
    const card = getCardById(id);
    if (!card) continue;
    switch (card.effect.type) {
      case 'cash':
        if (card.effect.delta > 0) posCash += 1;
        else if (card.effect.delta < 0) negCash += 1;
        break;
      case 'fromEachPlayer':
        posCash += 1;
        break;
      case 'toEachPlayer':
      case 'repairs':
        negCash += 1;
        break;
      case 'goToJail':
        jail += 1;
        break;
      case 'goojf':
        goojf += 1;
        break;
      case 'moveTo':
      case 'moveRelative':
      case 'nearestStation2x':
      case 'nearestUtility10x':
        move += 1;
        break;
    }
  }

  return {
    total: ids.length,
    positiveCashPct: posCash / total,
    negativeCashPct: negCash / total,
    movementPct: move / total,
    jailPct: jail / total,
    goojfAvailable: deck.goojfHeldBy === null && goojf > 0,
    goojfPct: goojf / total,
  };
}

/**
 * Synthesise all quantitative & psychology engines into the always-visible
 * Hero Verdict (`AdvisorVerdict`) for `viewerId`.
 */
export function getHeroAdvice(
  state: GameState,
  viewerId: string,
  markov?: MarkovResult,
  winStats?: PlayerWinStats[],
): AdvisorVerdict {
  const viewer = getPlayer(state, viewerId) ?? state.players.find((p) => p.isUser) ?? state.players[0];
  if (!viewer) {
    return {
      headline: 'No active player',
      badge: 'Setup',
      badgeTone: 'neutral',
      actionLabel: 'Add Players',
      summary: 'Start a game with at least two players to unlock live advice.',
      mathBreakdown: [],
    };
  }

  const mk = markov ?? computeMarkov(state);
  const prompt = state.pendingPrompt;

  // ── 1. PENDING PROMPTS ──────────────────────────────────────────────────────
  if (prompt) {
    switch (prompt.type) {
      case 'liquidation_required': {
        const debtor = getPlayer(state, prompt.playerId);
        const plan = computeLiquidationPlan(state, prompt.playerId, prompt.amountOwed, mk);
        const isViewer = prompt.playerId === viewer.id;
        const mathBreakdown: MathBreakdownItem[] = [
          {
            label: 'Amount Owed',
            value: `£${prompt.amountOwed}`,
            detail: prompt.reason,
            tone: 'negative',
          },
          {
            label: 'Shortfall',
            value: `£${plan.shortfall}`,
            detail: `Cash on hand: £${plan.currentCash}`,
            tone: plan.shortfall > 0 ? 'warning' : 'positive',
          },
          ...plan.steps.slice(0, 4).map((step) => ({
            label: `${step.kind === 'sell_house' ? 'Sell' : 'Mortgage'} ${getSpace(step.spaceId).shortName}`,
            value: `+£${step.cashRaised}`,
            detail: step.note,
            tone: 'warning' as const,
          })),
        ];
        if (plan.steps.length > 0) {
          mathBreakdown.push({
            label: 'Total EV Lost',
            value: `-£${Math.round(plan.totalEvLoss)}`,
            detail: `Total raised: £${plan.totalRaised}`,
            tone: 'negative',
          });
        }

        if (plan.bankruptcyRecommended || !plan.isSolvable) {
          return {
            headline: isViewer
              ? `Unsolvable Debt — Declare Bankruptcy`
              : `${debtor?.name ?? 'Opponent'} Faces Bankruptcy`,
            badge: 'Bankruptcy',
            badgeTone: 'crimson',
            actionLabel: 'Declare Bankruptcy',
            summary: isViewer
              ? `Maximum liquidation raises £${plan.totalRaised} against £${prompt.amountOwed} owed; assets cannot cover the debt.`
              : `${debtor?.name ?? 'Opponent'} is short £${plan.shortfall} even after selling down — watch mortgaged transfer fees.`,
            mathBreakdown,
          };
        }

        return {
          headline: isViewer
            ? `Raise £${plan.shortfall} to Stay Alive`
            : `${debtor?.name ?? 'Opponent'} Must Raise £${plan.shortfall}`,
          badge: 'Liquidate',
          badgeTone: 'amber',
          actionLabel: 'Apply Minimum-EV Plan',
          summary: plan.reasoning,
          mathBreakdown,
        };
      }

      case 'jail_decision': {
        const actor = getPlayer(state, prompt.playerId);
        const isViewer = prompt.playerId === viewer.id;
        const advice = computeJailAdvice(state, prompt.playerId, prompt.turnNumber, mk);
        const actionMap = {
          stay: {
            headline: isViewer ? 'Stay in Jail — Roll for Doubles' : `${actor?.name ?? 'Player'} Should Stay`,
            badge: 'Stay',
            badgeTone: 'emerald' as const,
            actionLabel: 'Roll for Doubles',
          },
          pay: {
            headline: isViewer ? 'Pay £50 to Exit Jail' : `${actor?.name ?? 'Player'} Should Pay £50`,
            badge: 'Pay £50',
            badgeTone: 'amber' as const,
            actionLabel: 'Pay £50 Fine',
          },
          use_goojf: {
            headline: isViewer ? 'Play Get Out of Jail Free' : `${actor?.name ?? 'Player'} Should Use GOOJF`,
            badge: 'Use GOOJF',
            badgeTone: 'emerald' as const,
            actionLabel: 'Use GOOJF Card',
          },
        };
        const chosen = actionMap[advice.action];
        const mathBreakdown = [...advice.mathBreakdown];
        if (!isViewer && actor) {
          mathBreakdown.push({
            label: 'Psychology Read',
            value: actor.psychology.jailImpatience >= 0.6 ? 'Impatient' : 'Patient',
            detail: getCoachingCue(actor, 'general'),
            tone: 'neutral',
          });
        }
        return {
          headline: chosen.headline,
          badge: chosen.badge,
          badgeTone: chosen.badgeTone,
          actionLabel: chosen.actionLabel,
          summary: advice.reasoning,
          mathBreakdown,
        };
      }

      case 'buy_or_auction': {
        const space = getSpace(prompt.spaceId);
        const actor = getPlayer(state, prompt.playerId);
        const isViewer = prompt.playerId === viewer.id;

        if (isViewer) {
          const buy = computeBuyAdvice(state, viewer.id, prompt.spaceId, mk);
          const strong = buy.shouldBuy && buy.netEVGain >= 40;
          return {
            headline: buy.shouldBuy
              ? `Buy ${space.shortName} (£${space.price ?? 0})`
              : `Send ${space.shortName} to Auction`,
            badge: strong ? 'Strong Buy' : buy.shouldBuy ? 'Buy' : 'Auction',
            badgeTone: strong ? 'emerald' : buy.shouldBuy ? 'navy' : 'amber',
            actionLabel: buy.shouldBuy ? `Buy for £${space.price ?? 0}` : 'Send to Auction',
            summary: buy.reasoning,
            mathBreakdown: buy.mathBreakdown,
          };
        }

        // Opponent landed on an unowned property: prep viewer for a potential auction
        const auction = computeAuctionAdvice(state, viewer.id, prompt.spaceId, mk);
        const oppBuy = computeBuyAdvice(state, prompt.playerId, prompt.spaceId, mk);
        return {
          headline: oppBuy.shouldBuy
            ? `${actor?.name ?? 'Opponent'} Likely Buys ${space.shortName}`
            : `Auction Alert: Prep £${auction.recommendedMaxBid} Max`,
          badge: oppBuy.shouldBuy ? 'Watch' : 'Auction Prep',
          badgeTone: oppBuy.shouldBuy ? 'navy' : 'amber',
          actionLabel: `Max Bid £${auction.recommendedMaxBid}`,
          summary: oppBuy.shouldBuy
            ? `If they decline, your max disciplined bid is £${auction.recommendedMaxBid} (face £${auction.faceValue}).`
            : `${actor?.name ?? 'Opponent'} may pass — ${auction.reasoning}`,
          mathBreakdown: [
            ...auction.mathBreakdown,
            ...(actor
              ? [
                  {
                    label: `${actor.name} Read`,
                    value: actor.psychology.auctionAggression >= 0.65 ? 'Aggressive' : 'Cautious',
                    detail: getCoachingCue(actor, 'auction'),
                    tone: 'neutral' as const,
                  },
                ]
              : []),
          ],
        };
      }

      case 'auction': {
        const space = getSpace(prompt.spaceId);
        const advice = computeAuctionAdvice(state, viewer.id, prompt.spaceId, mk);
        const rival = findHighestRiskOpponent(state, viewer.id);
        const toneMap = {
          bid_aggressively: { badge: 'Bid Hard', tone: 'emerald' as const, label: `Bid up to £${advice.recommendedMaxBid}` },
          bid_value: { badge: 'Bid Value', tone: 'navy' as const, label: `Cap at £${advice.recommendedMaxBid}` },
          bid_low: { badge: 'Bargain Only', tone: 'amber' as const, label: `Bid £${advice.openingBid}–£${advice.recommendedMaxBid}` },
          pass: { badge: 'Pass', tone: 'neutral' as const, label: 'Fold Early' },
        };
        const chosen = toneMap[advice.recommendedAction];
        const mathBreakdown = [...advice.mathBreakdown];
        if (rival) {
          mathBreakdown.push({
            label: 'Rival Bid Cue',
            value: rival.name,
            detail: getCoachingCue(rival, 'auction'),
            tone: rival.psychology.currentTilt >= 0.45 ? 'warning' : 'neutral',
          });
        }
        return {
          headline: `${space.shortName} Auction — Max £${advice.recommendedMaxBid}`,
          badge: chosen.badge,
          badgeTone: chosen.tone,
          actionLabel: chosen.label,
          summary: advice.reasoning,
          mathBreakdown,
        };
      }

      case 'pay_rent': {
        const payer = getPlayer(state, prompt.fromPlayerId);
        const payee = getPlayer(state, prompt.toPlayerId);
        const space = getSpace(prompt.spaceId);
        const isViewerPaying = prompt.fromPlayerId === viewer.id;
        const isViewerCollecting = prompt.toPlayerId === viewer.id;
        const needsLiquidation = payer ? payer.cash < prompt.amount : false;

        if (isViewerPaying) {
          const mathBreakdown: MathBreakdownItem[] = [
            {
              label: 'Rent Due',
              value: `£${prompt.amount}`,
              detail: `${space.name} → ${payee?.name ?? 'owner'}`,
              tone: 'negative',
            },
            {
              label: 'Cash After',
              value: `£${viewer.cash - prompt.amount}`,
              detail: needsLiquidation ? 'Liquidation required before paying' : 'Covered cleanly from cash',
              tone: needsLiquidation ? 'negative' : viewer.cash - prompt.amount < 150 ? 'warning' : 'neutral',
            },
          ];
          if (needsLiquidation) {
            const plan = computeLiquidationPlan(state, viewer.id, prompt.amount, mk);
            mathBreakdown.push({
              label: 'Shortfall',
              value: `£${plan.shortfall}`,
              detail: plan.isSolvable
                ? `${plan.steps.length} liquidation step(s) ready`
                : 'May force bankruptcy',
              tone: 'warning',
            });
          }
          return {
            headline: needsLiquidation
              ? `Short £${prompt.amount - viewer.cash} on ${space.shortName}`
              : `Pay £${prompt.amount} Rent to ${payee?.name ?? 'Owner'}`,
            badge: needsLiquidation ? 'Shortfall' : 'Pay Rent',
            badgeTone: needsLiquidation ? 'crimson' : 'amber',
            actionLabel: needsLiquidation ? 'Plan Liquidation' : `Pay £${prompt.amount}`,
            summary: needsLiquidation
              ? `Paying £${prompt.amount} at ${space.shortName} exceeds your £${viewer.cash} cash — liquidate minimum-EV assets first.`
              : `Owe £${prompt.amount} on ${space.shortName}; leaves £${viewer.cash - prompt.amount} liquid cash.`,
            mathBreakdown,
          };
        }

        if (isViewerCollecting) {
          const tiltHit = payer && prompt.amount >= Math.max(150, payer.cash * 0.3);
          return {
            headline: `Collect £${prompt.amount} from ${payer?.name ?? 'Opponent'}`,
            badge: 'Income',
            badgeTone: 'emerald',
            actionLabel: `Collect £${prompt.amount}`,
            summary: tiltHit && payer
              ? `Big rent hit rattles ${payer.name} — great moment to float a cash-relief trade offer.`
              : `${payer?.name ?? 'Opponent'} landed on ${space.shortName}; your cash rises to £${viewer.cash + prompt.amount}.`,
            mathBreakdown: [
              { label: 'Rent Received', value: `+£${prompt.amount}`, detail: space.name, tone: 'positive' },
              { label: 'Cash After', value: `£${viewer.cash + prompt.amount}`, tone: 'positive' },
              ...(payer && tiltHit
                ? [
                    {
                      label: 'Psych Opportunity',
                      value: 'Tilt Window',
                      detail: getCoachingCue(payer, 'trade'),
                      tone: 'positive' as const,
                    },
                  ]
                : []),
            ],
          };
        }

        return {
          headline: `${payer?.name ?? 'Player'} Pays £${prompt.amount} to ${payee?.name ?? 'Owner'}`,
          badge: 'Table Event',
          badgeTone: 'navy',
          actionLabel: 'Record Rent',
          summary: `${payer?.name ?? 'Player'} landed on ${space.shortName}${needsLiquidation ? ' and must liquidate to cover the rent.' : '.'}`,
          mathBreakdown: [
            { label: 'Transfer', value: `£${prompt.amount}`, detail: `${payer?.name ?? ''} → ${payee?.name ?? ''}`, tone: 'neutral' },
            ...(payer
              ? [
                  {
                    label: `${payer.name} Cash After`,
                    value: `£${payer.cash - prompt.amount}`,
                    tone: needsLiquidation ? ('warning' as const) : ('neutral' as const),
                  },
                ]
              : []),
          ],
        };
      }

      case 'pay_tax': {
        const actor = getPlayer(state, prompt.playerId);
        const space = getSpace(prompt.spaceId);
        const cashAfter = (actor?.cash ?? 0) - prompt.amount;
        const isShort = cashAfter < 0;
        return {
          headline: `${space.name} — Pay £${prompt.amount}`,
          badge: isShort ? 'Shortfall' : 'Tax',
          badgeTone: isShort ? 'crimson' : 'amber',
          actionLabel: `Pay £${prompt.amount}`,
          summary: isShort
            ? `${actor?.name ?? 'Player'} is £${Math.abs(cashAfter)} short of ${space.name} and must liquidate.`
            : `${actor?.name ?? 'Player'} pays £${prompt.amount} flat UK tax (£${cashAfter} left).`,
          mathBreakdown: [
            { label: space.name, value: `-£${prompt.amount}`, detail: 'Official UK flat tax (no 10% option)', tone: 'negative' },
            { label: 'Cash After', value: `£${cashAfter}`, tone: isShort ? 'negative' : cashAfter < 150 ? 'warning' : 'neutral' },
          ],
        };
      }

      case 'draw_card': {
        const actor = getPlayer(state, prompt.playerId);
        const deckLabel = prompt.deck === 'chance' ? 'Chance' : 'Community Chest';
        const odds = summarizeDeckOdds(state, prompt.deck);
        const goojfCap = computeOptimalGoojfValue(state, viewer.id, mk);
        return {
          headline: `Draw ${deckLabel} (${odds.total} left)`,
          badge: deckLabel,
          badgeTone: 'navy',
          actionLabel: `Record ${deckLabel} Card`,
          summary: `${actor?.name ?? 'Player'} faces ${formatPct(odds.positiveCashPct)} cash gain, ${formatPct(odds.jailPct)} Go To Jail, and ${formatPct(odds.movementPct)} movement odds.`,
          mathBreakdown: [
            { label: 'Cash Gain', value: formatPct(odds.positiveCashPct), tone: 'positive' },
            { label: 'Cash / Repairs', value: formatPct(odds.negativeCashPct), tone: 'negative' },
            { label: 'Movement Card', value: formatPct(odds.movementPct), tone: 'neutral' },
            { label: 'Go To Jail', value: formatPct(odds.jailPct), tone: odds.jailPct > 0 ? 'warning' : 'positive' },
            {
              label: 'GOOJF in Deck',
              value: odds.goojfAvailable ? `${formatPct(odds.goojfPct)} live` : 'Held outside',
              detail: `Current GOOJF cap value: £${goojfCap}`,
              tone: 'neutral',
            },
          ],
        };
      }

      case 'mortgaged_transfer_choice': {
        const owner = getPlayer(state, prompt.newOwnerId);
        let budget = owner?.cash ?? 0;
        let totalUnmortgageNow = 0;
        let totalKeepLater = 0;
        const mathBreakdown: MathBreakdownItem[] = [];
        let preferUnmortgageCount = 0;

        for (const spaceId of prompt.spaceIds) {
          const sp = getSpace(spaceId);
          const rec = recommendMortgagedChoice(state, spaceId, budget);
          totalUnmortgageNow += unmortgageCost(sp);
          totalKeepLater += mortgageTransferFee(sp) + unmortgageCost(sp);
          if (rec.choice === 'unmortgage_now') {
            preferUnmortgageCount += 1;
            budget -= rec.costNow;
          } else {
            budget -= mortgageTransferFee(sp);
          }
          mathBreakdown.push({
            label: sp.shortName,
            value: rec.choice === 'unmortgage_now' ? `Lift £${rec.costNow}` : `Keep £${mortgageTransferFee(sp)}`,
            detail: rec.reason,
            tone: rec.choice === 'unmortgage_now' ? 'positive' : 'warning',
          });
        }

        const savings = totalKeepLater - totalUnmortgageNow;
        const majorityUnmortgage = preferUnmortgageCount >= Math.ceil(prompt.spaceIds.length / 2);
        return {
          headline: majorityUnmortgage
            ? `Unmortgage Now — Save £${savings}`
            : `Keep Mortgaged to Preserve Cash`,
          badge: 'UK 10% Rule',
          badgeTone: majorityUnmortgage ? 'emerald' : 'amber',
          actionLabel: majorityUnmortgage ? 'Lift Mortgages Now' : 'Pay 10% Transfer Fee',
          summary: `Lifting now costs £${totalUnmortgageNow} (55%) vs £${totalKeepLater} total (10% now + 55% later = 60%) — saving £${savings}.`,
          mathBreakdown,
        };
      }
    }
  }

  // ── 2. FREE-TURN STRATEGIC ADVICE ───────────────────────────────────────────
  if (viewer.bankrupt) {
    return {
      headline: 'Eliminated — Table Overview',
      badge: 'Bankrupt',
      badgeTone: 'neutral',
      actionLabel: 'Watch Table',
      summary: 'You are out of this game; use the board and trade views to follow the remaining contest.',
      mathBreakdown: [],
    };
  }

  const dismissed = new Set(state.dismissedSuggestions ?? []);
  const supply = bankSupply(state);
  const buildRecs = computeBuildRecommendations(state, viewer.id, mk);

  // 2a. Dangerous Hotel-Upgrade Warning (releasing 4 green houses during a shortage!)
  const hotelTrap = buildRecs.find(
    (r) =>
      r.fromHouses === 4 &&
      r.toHouses === 5 &&
      r.priority === 'avoid' &&
      supply.housesLeft <= 12,
  );
  if (hotelTrap) {
    const sp = getSpace(hotelTrap.spaceId);
    return {
      headline: `Hold ${sp.shortName} at 4 Houses!`,
      badge: 'Freeze Warning',
      badgeTone: 'crimson',
      actionLabel: 'Stay at 4 Houses',
      summary: `Upgrading to a hotel frees 4 green houses into a tight bank (${supply.housesLeft} left) and feeds rival monopolies.`,
      mathBreakdown: hotelTrap.mathBreakdown,
    };
  }

  // 2b. Critical / High-Priority House Build (with safe buffer)
  const topBuild = buildRecs.find(
    (r) =>
      (r.priority === 'critical' || r.priority === 'high') &&
      r.safetyBufferOk &&
      !dismissed.has(`build:${viewer.id}:${r.spaceId}:${r.toHouses}`),
  );
  if (topBuild) {
    const sp = getSpace(topBuild.spaceId);
    const key = `build:${viewer.id}:${topBuild.spaceId}:${topBuild.toHouses}`;
    return {
      headline: `Build on ${sp.shortName} (${topBuild.fromHouses}→${topBuild.toHouses})`,
      badge: topBuild.triggersHousingFreeze ? 'Housing Freeze' : topBuild.priority === 'critical' ? 'Critical Build' : 'High-ROI Build',
      badgeTone: 'emerald',
      actionLabel: `Build for £${topBuild.cost}`,
      summary: topBuild.reasoning,
      suggestedAction: {
        kind: 'build',
        key,
        playerId: viewer.id,
        spaceId: topBuild.spaceId,
        cost: topBuild.cost,
      },
      mathBreakdown: topBuild.mathBreakdown,
    };
  }

  // 2c. Liquidity Crunch Warning
  const threatMap = getThreatMap(state, viewer.id, mk);
  const expectedRentOwed = threatMap.reduce((acc, v) => acc + v, 0);
  const maxThreatHit = threatMap.reduce((best, _val, sq) => {
    const own = state.ownership[sq];
    if (!own || own.mortgaged || own.ownerId === viewer.id) return best;
    const rent = calculateRent(state, sq, 7);
    return rent > best.rent ? { rent, sq } : best;
  }, { rent: 0, sq: -1 });

  if (viewer.cash < 150 && (expectedRentOwed >= 28 || maxThreatHit.rent > viewer.cash)) {
    const dangerSpace = maxThreatHit.sq >= 0 ? getSpace(maxThreatHit.sq).shortName : 'board rents';
    return {
      headline: `Low Cash Buffer (£${viewer.cash})`,
      badge: 'Liquidity Risk',
      badgeTone: 'amber',
      actionLabel: 'Hold Cash Reserve',
      summary: `Expected rent hit is £${Math.round(expectedRentOwed)}/roll; avoid non-essential spending until you clear ${dangerSpace} (£${maxThreatHit.rent}).`,
      mathBreakdown: [
        { label: 'Cash on Hand', value: `£${viewer.cash}`, tone: 'warning' },
        { label: 'Expected Rent Out', value: `£${expectedRentOwed.toFixed(1)}/roll`, tone: 'negative' },
        { label: 'Biggest Single Hit', value: `£${maxThreatHit.rent}`, detail: dangerSpace, tone: 'negative' },
        { label: 'Bank Houses Left', value: `${supply.housesLeft}/32`, tone: supply.housesLeft <= 8 ? 'warning' : 'neutral' },
      ],
    };
  }

  // 2d. High-ROI Unmortgaging
  const unmortgageOpts = computeUnmortgageOptions(state, viewer.id, mk);
  const topUnmortgage = unmortgageOpts.find(
    (u) =>
      viewer.cash >= u.unmortgageCost + 120 &&
      (u.unlocksBuilding || u.paybackTurns <= 15) &&
      !dismissed.has(`unmortgage:${viewer.id}:${u.spaceId}`),
  );
  if (topUnmortgage) {
    const sp = getSpace(topUnmortgage.spaceId);
    const key = `unmortgage:${viewer.id}:${topUnmortgage.spaceId}`;
    return {
      headline: `Unmortgage ${sp.shortName} (£${topUnmortgage.unmortgageCost})`,
      badge: topUnmortgage.unlocksBuilding ? 'Unlock Build' : 'High-ROI Lift',
      badgeTone: 'emerald',
      actionLabel: `Lift for £${topUnmortgage.unmortgageCost}`,
      summary: topUnmortgage.reasoning,
      suggestedAction: {
        kind: 'unmortgage',
        key,
        playerId: viewer.id,
        spaceId: topUnmortgage.spaceId,
        cost: topUnmortgage.unmortgageCost,
      },
      mathBreakdown: [
        { label: 'Unmortgage Cost', value: `£${topUnmortgage.unmortgageCost}`, detail: 'Mortgage + 10% exact UK fee', tone: 'neutral' },
        { label: 'Expected Rent Gain', value: `+£${topUnmortgage.expectedRentGainPerTurn.toFixed(1)}/turn`, tone: 'positive' },
        { label: 'Payback', value: `${Math.round(topUnmortgage.paybackTurns)} turns`, tone: 'positive' },
        { label: 'Cash After', value: `£${viewer.cash - topUnmortgage.unmortgageCost}`, tone: 'neutral' },
      ],
    };
  }

  // 2e. Top Proactive Trade
  const topTrades = findTopTrades(state, viewer.id, 5, mk);
  const bestTrade = topTrades.find((t) => {
    if (t.evaluation.netWinProbDeltaFrom < 0.01) return false;
    const key = tradeSuggestionKey(t.proposal);
    return !dismissed.has(key);
  });
  if (bestTrade) {
    const wpDelta = bestTrade.evaluation.netWinProbDeltaFrom;
    const key = tradeSuggestionKey(bestTrade.proposal);
    return {
      headline: bestTrade.headline,
      badge: 'Top Trade',
      badgeTone: 'emerald',
      actionLabel: `Float Deal (${formatPct(bestTrade.evaluation.acceptanceProbability)})`,
      summary: bestTrade.rationale,
      winProbDelta: wpDelta,
      suggestedAction: {
        kind: 'trade',
        key,
        proposal: bestTrade.proposal,
        fairGapTo:
          bestTrade.evaluation.toBreakdown.effectiveValue -
          bestTrade.evaluation.fromBreakdown.effectiveValue,
      },
      mathBreakdown: bestTrade.evaluation.mathBreakdown,
    };
  }

  // 2f. Steady-state baseline tactical readout
  const expectedRentIn = computeExpectedRentPerTurn(state, viewer.id, mk);
  const netWorth = getPlayerNetWorth(state, viewer.id);
  const monopolies = getMonopoliesForPlayer(state, viewer.id);
  const winProb = getWinProbForPlayer(winStats, viewer.id);

  return {
    headline: monopolies.length
      ? `Press ${monopolies.map((g) => GROUP_LABELS[g]).join(' & ')} Advantage`
      : 'Accumulate Monopoly Pieces',
    badge: winProb !== undefined ? `${formatPct(winProb)} Win` : 'On Track',
    badgeTone: 'navy',
    actionLabel: 'Roll / Advance Turn',
    summary: monopolies.length
      ? `Net worth £${netWorth} with £${Math.round(expectedRentIn)}/turn expected rent income — keep building toward 3 houses on high-heat sets.`
      : `Net worth £${netWorth} and £${viewer.cash} liquid — target Orange, Light Blue & Red trades to unlock your first monopoly.`,
    mathBreakdown: [
      { label: 'Net Worth', value: `£${netWorth}`, detail: `Cash: £${viewer.cash}`, tone: 'neutral' },
      { label: 'Expected Income', value: `+£${expectedRentIn.toFixed(1)}/turn`, tone: expectedRentIn > 0 ? 'positive' : 'neutral' },
      { label: 'Expected Rent Out', value: `-£${expectedRentOwed.toFixed(1)}/roll`, tone: expectedRentOwed > 35 ? 'warning' : 'neutral' },
      { label: 'Bank Houses', value: `${supply.housesLeft}/32`, detail: `${supply.hotelsLeft}/12 hotels left`, tone: supply.housesLeft <= 8 ? 'warning' : 'neutral' },
      ...(winProb !== undefined
        ? [{ label: 'Est. Win Odds', value: formatPct(winProb), tone: winProb >= 0.4 ? ('positive' as const) : ('neutral' as const) }]
        : []),
    ],
  };
}

/**
 * Generate concise, high-signal table alerts for the active UI banner / rail.
 */
export function getTableAlerts(
  state: GameState,
  viewerId: string,
  markov?: MarkovResult,
): Array<{ id: string; tone: 'amber' | 'crimson' | 'emerald' | 'navy'; title: string; detail: string }> {
  const alerts: Array<{
    id: string;
    tone: 'amber' | 'crimson' | 'emerald' | 'navy';
    title: string;
    detail: string;
  }> = [];

  const viewer = getPlayer(state, viewerId);
  const mk = markov ?? computeMarkov(state);
  const supply = bankSupply(state);

  // 1. Housing shortage / freeze alert
  if (supply.housesLeft === 0) {
    alerts.push({
      id: 'housing_freeze',
      tone: 'crimson',
      title: 'Housing Freeze Active',
      detail: 'Bank has 0 green houses left — nobody can build new houses until properties are sold down or downgraded.',
    });
  } else if (supply.housesLeft <= 8) {
    alerts.push({
      id: 'housing_low',
      tone: 'amber',
      title: `Low Bank Houses (${supply.housesLeft} left)`,
      detail: 'Avoid upgrading to hotels right now — releasing 4 green houses helps rivals build faster.',
    });
  }

  // 2. Hotel downgrade lock warning
  if (supply.hotelsInUse > 0 && supply.housesLeft < 4) {
    alerts.push({
      id: 'hotel_lock',
      tone: 'amber',
      title: 'Hotel Downgrade Lock',
      detail: `Bank has only ${supply.housesLeft} house${supply.housesLeft === 1 ? '' : 's'} — hotels cannot drop cleanly to 4 houses if debt hits.`,
    });
  }

  // 3. Viewer danger exposure & liquidity crunch
  if (viewer && !viewer.bankrupt) {
    const threatMap = getThreatMap(state, viewer.id, mk);
    let worstSq = -1;
    let worstExpected = 0;
    let worstRent = 0;
    for (let sq = 0; sq < 40; sq += 1) {
      const own = state.ownership[sq];
      if (!own || own.mortgaged || own.ownerId === viewer.id) continue;
      const exp = threatMap[sq] ?? 0;
      if (exp > worstExpected) {
        worstExpected = exp;
        worstSq = sq;
        worstRent = calculateRent(state, sq, 7);
      }
    }

    if (worstSq >= 0 && worstRent >= Math.max(200, viewer.cash * 0.65)) {
      const sp = getSpace(worstSq);
      alerts.push({
        id: 'danger_square',
        tone: worstRent > viewer.cash ? 'crimson' : 'amber',
        title: `Danger: ${sp.shortName} (£${worstRent})`,
        detail: `Highest expected rent exposure on board (£${worstExpected.toFixed(1)}/roll) vs £${viewer.cash} liquid cash.`,
      });
    }

    if (viewer.cash < 120 && worstExpected >= 18) {
      alerts.push({
        id: 'low_cash',
        tone: 'amber',
        title: `Thin Cash Reserve (£${viewer.cash})`,
        detail: 'Pause speculative purchases — one bad roll could force a 50% mortgage loss.',
      });
    }
  }

  // 4. Rival monopoly threat
  for (const opp of state.players) {
    if (opp.bankrupt || opp.id === viewerId) continue;
    const monopolies = getMonopoliesForPlayer(state, opp.id);
    if (monopolies.length > 0) {
      const hasBuildings = monopolies.some((g) =>
        Object.entries(state.ownership).some(([idStr, own]) => {
          const sp = getSpace(Number(idStr));
          return isColourGroup(sp.group) && sp.group === g && own.ownerId === opp.id && own.houses > 0;
        }),
      );
      alerts.push({
        id: `rival_monopoly_${opp.id}`,
        tone: hasBuildings ? 'crimson' : 'amber',
        title: `${opp.name} Holds ${monopolies.map((g) => GROUP_LABELS[g]).join(', ')}`,
        detail: hasBuildings
          ? `Actively built monopoly — stay patient in Jail if exposed and keep cash liquid.`
          : `Unbuilt monopoly with £${opp.cash} cash — watch for sudden house builds.`,
      });
    }
  }

  // 5. Tilted opponent opportunity
  for (const opp of state.players) {
    if (opp.bankrupt || opp.id === viewerId) continue;
    if (opp.psychology.currentTilt >= 0.45) {
      alerts.push({
        id: `tilt_${opp.id}`,
        tone: 'emerald',
        title: `${opp.name} Running on Tilt (${formatPct(opp.psychology.currentTilt)})`,
        detail: getCoachingCue(opp, 'trade'),
      });
      break; // Surface the hottest single tilt window
    }
  }

  // 6. GOOJF still live in deck
  const chanceLive = state.decks.chance.goojfHeldBy === null;
  const chestLive = state.decks.community_chest.goojfHeldBy === null;
  if (chanceLive || chestLive) {
    const cap = viewer ? computeOptimalGoojfValue(state, viewer.id, mk) : 50;
    const decks = [chanceLive ? 'Chance' : '', chestLive ? 'Chest' : ''].filter(Boolean).join(' & ');
    alerts.push({
      id: 'goojf_live',
      tone: 'navy',
      title: `GOOJF Live in ${decks}`,
      detail: `Optimal card value right now is £${cap} (strictly capped at the £50 Jail fine).`,
    });
  }

  // Sort by urgency and cap at 6 crisp items
  const toneOrder = { crimson: 0, amber: 1, emerald: 2, navy: 3 };
  alerts.sort((a, b) => toneOrder[a.tone] - toneOrder[b.tone]);
  return alerts.slice(0, 6);
}
