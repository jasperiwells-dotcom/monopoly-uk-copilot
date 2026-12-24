import { ARCHETYPES } from '../data/archetypes.ts';
import { getSpace } from '../data/ukBoard.ts';
import type {
  GameState,
  PlayStyle,
  PlayerPsychEvent,
  PlayerPsychology,
  PlayerState,
} from '../types/game.ts';

const MAX_PSYCH_EVENTS = 40;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/**
 * Passive Bayesian-style learning rate: early observations shift priors noticeably,
 * later observations refine estimates smoothly without snapping to extremes.
 */
function learningRate(priorCount: number, baseRate = 0.22): number {
  return baseRate / (1 + priorCount * 0.22);
}

function nudgeTrait(current: number, target: number, rate: number): number {
  return clamp01(current + (target - current) * rate);
}

function countEventsOfKinds(
  events: readonly PlayerPsychEvent[],
  kinds: readonly PlayerPsychEvent['kind'][],
): number {
  const set = new Set(kinds);
  let count = 0;
  for (const e of events) {
    if (set.has(e.kind)) count += 1;
  }
  return count;
}

function clampPsychology(p: PlayerPsychology): PlayerPsychology {
  return {
    ...p,
    cashHoardBias: clamp01(p.cashHoardBias),
    prestigeBias: clamp01(p.prestigeBias),
    tradeOpenness: clamp01(p.tradeOpenness),
    auctionAggression: clamp01(p.auctionAggression),
    jailImpatience: clamp01(p.jailImpatience),
    tiltSensitivity: clamp01(p.tiltSensitivity),
    currentTilt: clamp01(p.currentTilt),
  };
}

function updatePlayerInState(
  state: GameState,
  playerId: string,
  updater: (player: PlayerState) => PlayerState,
): GameState {
  return {
    ...state,
    players: state.players.map((p) => (p.id === playerId ? updater(p) : p)),
  };
}

/**
 * Apply a single passive psychology observation to a player using Bayesian-style
 * damped updates. All trait values remain strictly bounded in [0, 1].
 */
export function applyPsychEvent(player: PlayerState, event: PlayerPsychEvent): PlayerState {
  const psych = player.psychology;
  const nextEvents = [event, ...psych.events].slice(0, MAX_PSYCH_EVENTS);
  let next: PlayerPsychology = {
    ...psych,
    events: nextEvents,
  };

  switch (event.kind) {
    case 'paid_big_rent': {
      const amount = Math.max(0, event.delta ?? 150);
      const severity = clamp01(amount / 450);
      const priorHits = countEventsOfKinds(psych.events, ['paid_big_rent']);
      const tiltBump = severity * (0.28 + 0.52 * psych.tiltSensitivity);
      next.currentTilt = clamp01(psych.currentTilt + tiltBump);
      // Repeated heavy hits slightly increase observed tilt sensitivity
      if (amount >= 250) {
        next.tiltSensitivity = nudgeTrait(psych.tiltSensitivity, Math.min(1, psych.tiltSensitivity + 0.14), learningRate(priorHits, 0.18));
      }
      break;
    }

    case 'rejected_trade': {
      const priorTrades = psych.acceptedTrades + psych.rejectedTrades;
      const rate = learningRate(priorTrades, 0.24);
      // delta encodes fairness gap from rejector's perspective if provided (>0 means rejected a good deal)
      const fairGap = event.delta ?? 0;
      const stubbornTarget = fairGap > 25 ? 0.08 : fairGap < -50 ? psych.tradeOpenness : 0.28;
      next.rejectedTrades = psych.rejectedTrades + 1;
      next.tradeOpenness = nudgeTrait(psych.tradeOpenness, stubbornTarget, fairGap < -50 ? rate * 0.35 : rate);
      next.currentTilt = clamp01(psych.currentTilt + 0.08 * (0.4 + 0.6 * psych.tiltSensitivity));
      break;
    }

    case 'accepted_trade': {
      const priorTrades = psych.acceptedTrades + psych.rejectedTrades;
      const rate = learningRate(priorTrades, 0.24);
      const fairGap = event.delta ?? 0;
      const eagerTarget = fairGap < -20 ? 0.96 : 0.80;
      next.acceptedTrades = psych.acceptedTrades + 1;
      next.tradeOpenness = nudgeTrait(psych.tradeOpenness, eagerTarget, rate);
      // Successful deal eases tilt modestly
      next.currentTilt = clamp01(psych.currentTilt - 0.1);
      break;
    }

    case 'auction_overbid': {
      const overbid = Math.max(0, event.delta ?? 20);
      const priorAuctions = psych.auctionsWon;
      const rate = learningRate(priorAuctions, 0.28);
      const intensity = clamp01(overbid / 140);
      next.auctionsWon = psych.auctionsWon + 1;
      next.auctionOverbidTotal = psych.auctionOverbidTotal + overbid;
      next.auctionAggression = nudgeTrait(psych.auctionAggression, clamp01(0.7 + 0.3 * intensity), rate);
      next.cashHoardBias = nudgeTrait(psych.cashHoardBias, Math.max(0.05, psych.cashHoardBias - 0.18 * (0.5 + intensity)), rate * 0.7);
      next.currentTilt = clamp01(psych.currentTilt + 0.05 * intensity * psych.tiltSensitivity);
      break;
    }

    case 'auction_bargain': {
      const discount = Math.min(0, event.delta ?? -20);
      const priorAuctions = psych.auctionsWon;
      const rate = learningRate(priorAuctions, 0.22);
      next.auctionsWon = psych.auctionsWon + 1;
      next.auctionOverbidTotal = psych.auctionOverbidTotal + discount;
      next.auctionAggression = nudgeTrait(psych.auctionAggression, Math.max(0.08, psych.auctionAggression - 0.14), rate);
      next.cashHoardBias = nudgeTrait(psych.cashHoardBias, Math.min(0.95, psych.cashHoardBias + 0.1), rate * 0.55);
      next.currentTilt = clamp01(psych.currentTilt - 0.06);
      break;
    }

    case 'paid_jail_early': {
      const priorJail = countEventsOfKinds(psych.events, ['paid_jail_early', 'stayed_in_jail']);
      const rate = learningRate(priorJail, 0.26);
      next.jailImpatience = nudgeTrait(psych.jailImpatience, 0.92, rate);
      next.cashHoardBias = nudgeTrait(psych.cashHoardBias, Math.max(0.05, psych.cashHoardBias - 0.08), rate * 0.5);
      break;
    }

    case 'stayed_in_jail': {
      const priorJail = countEventsOfKinds(psych.events, ['paid_jail_early', 'stayed_in_jail']);
      const rate = learningRate(priorJail, 0.26);
      next.jailImpatience = nudgeTrait(psych.jailImpatience, 0.1, rate);
      next.cashHoardBias = nudgeTrait(psych.cashHoardBias, Math.min(0.95, psych.cashHoardBias + 0.08), rate * 0.5);
      break;
    }

    case 'hoarded_cash': {
      const priorHoards = countEventsOfKinds(psych.events, ['hoarded_cash']);
      const rate = learningRate(priorHoards, 0.22);
      next.cashHoardBias = nudgeTrait(psych.cashHoardBias, 0.92, rate);
      next.auctionAggression = nudgeTrait(psych.auctionAggression, Math.max(0.08, psych.auctionAggression - 0.12), rate * 0.5);
      break;
    }

    case 'manual_override': {
      // No automatic drift — caller explicitly records a note or preset adjustment.
      break;
    }
  }

  return {
    ...player,
    psychology: clampPsychology(next),
  };
}

/**
 * Passively calibrate proposer & responder psychology from a trade outcome.
 * `fairGap` is net advantage from the responder's (`toId`) perspective (GBP).
 */
export function recordTradeOutcome(
  state: GameState,
  fromId: string,
  toId: string,
  accepted: boolean,
  fairGap: number,
): GameState {
  const fromPlayer = state.players.find((p) => p.id === fromId);
  const toPlayer = state.players.find((p) => p.id === toId);
  if (!toPlayer) return state;

  const roundedGap = Math.round(fairGap);
  const gapLabel = roundedGap >= 0 ? `+£${roundedGap}` : `-£${Math.abs(roundedGap)}`;

  let next = updatePlayerInState(state, toId, (p) =>
    applyPsychEvent(p, {
      turn: state.turn,
      kind: accepted ? 'accepted_trade' : 'rejected_trade',
      delta: roundedGap,
      note: accepted
        ? `Accepted trade with ${fromPlayer?.name ?? 'opponent'} (${gapLabel} est. gap)`
        : `Rejected trade from ${fromPlayer?.name ?? 'opponent'} (${gapLabel} est. gap)`,
    }),
  );

  // Subtle proposer emotional feedback without distorting proposer's own trade counters.
  if (fromPlayer && fromPlayer.id !== toPlayer.id) {
    next = updatePlayerInState(next, fromId, (p) => {
      const tiltDelta = accepted
        ? -0.05
        : (roundedGap >= 0 ? 0.1 : 0.04) * (0.4 + 0.6 * p.psychology.tiltSensitivity);
      const nextTilt = clamp01(p.psychology.currentTilt + tiltDelta);
      return {
        ...p,
        psychology: clampPsychology({
          ...p.psychology,
          currentTilt: nextTilt,
        }),
      };
    });
  }

  return next;
}

/**
 * Observe an auction result and passively update winner's aggression, hoarding,
 * and prestige priors.
 */
export function recordAuctionObservation(
  state: GameState,
  winnerId: string,
  spaceId: number,
  price: number,
): GameState {
  const space = getSpace(spaceId);
  const faceValue = space.price ?? 0;
  const overbid = Math.round(price - faceValue);

  return updatePlayerInState(state, winnerId, (p) => {
    let updated = applyPsychEvent(p, {
      turn: state.turn,
      kind: overbid > 0 ? 'auction_overbid' : 'auction_bargain',
      delta: overbid,
      note:
        overbid > 0
          ? `Paid £${price} for ${space.shortName} (+£${overbid} over face)`
          : `Won ${space.shortName} for £${price} (${overbid === 0 ? 'at face' : `£${Math.abs(overbid)} bargain`})`,
    });

    // Overpaying for prestige squares subtly reinforces prestigeBias
    if (
      overbid > 0 &&
      (space.group === 'dark_blue' || space.group === 'green' || space.group === 'station')
    ) {
      const rate = learningRate(updated.psychology.auctionsWon, 0.2);
      updated = {
        ...updated,
        psychology: clampPsychology({
          ...updated.psychology,
          prestigeBias: nudgeTrait(
            updated.psychology.prestigeBias,
            clamp01(0.75 + overbid / 300),
            rate,
          ),
        }),
      };
    }

    return updated;
  });
}

/**
 * Passively bump tilt after a player pays a material rent hit.
 */
export function recordBigRentTilt(state: GameState, payerId: string, amount: number): GameState {
  const payer = state.players.find((p) => p.id === payerId);
  if (!payer || amount <= 0) return state;

  const wealthBase = Math.max(200, payer.cash + amount);
  const painRatio = clamp01(amount / wealthBase);
  const effectiveDelta = Math.round(amount * (0.65 + painRatio * 0.85));

  return updatePlayerInState(state, payerId, (p) =>
    applyPsychEvent(p, {
      turn: state.turn,
      kind: 'paid_big_rent',
      delta: effectiveDelta,
      note: `Paid £${Math.round(amount)} rent (${Math.round(painRatio * 100)}% of liquid cash)`,
    }),
  );
}

/**
 * Estimate probability that `player` (the trade recipient) accepts a proposal,
 * returning acceptance probability [0, 1], a crisp coaching cue, and the estimated
 * extra cash sweetener (£, rounded up to £10) needed to reach ~60% acceptance.
 */
export function estimateTradeAcceptance(
  player: PlayerState,
  objectiveNetGain: number,
  cashComponent: number,
  prestigeGain: number,
  fromWinProb: number,
  playStyle: PlayStyle,
): { probability: number; cue: string; requiredSweetener: number } {
  const psych = player.psychology;

  // Cash hoarders overweight crisp cash relative to equity / future rent EV
  const cashWeight = 0.82 + psych.cashHoardBias * 0.68;
  const cashAdj = cashComponent * (cashWeight - 1);

  // Prestige lovers overvalue Mayfair, Park Lane, Greens, and Stations
  const prestigeAdj = prestigeGain * psych.prestigeBias * 0.72;

  // Openness moves perceived goodwill
  const opennessAdj = (psych.tradeOpenness - 0.5) * 200;

  // Anti-leader embargo: players resist helping a dominant leader pull away
  const leaderExcess = Math.max(0, fromWinProb - 0.34);
  const embargoScale = playStyle === 'friendly' ? 320 : 520;
  const sharkMultiplier = 0.75 + (1 - psych.tradeOpenness) * 0.5;
  const embargoPenalty = leaderExcess * embargoScale * sharkMultiplier;

  // Tilt makes players reactive: eager for cash lifelines, stubborn on prestige losses
  const tiltCashRelief = cashComponent > 0 ? psych.currentTilt * Math.min(cashComponent * 0.25, 60) : 0;
  const tiltStubbornness =
    cashComponent < 0 || prestigeGain < 0 ? psych.currentTilt * 85 * (0.5 + psych.tiltSensitivity * 0.5) : 0;

  const perceivedValue =
    objectiveNetGain + cashAdj + prestigeAdj + opennessAdj - embargoPenalty + tiltCashRelief - tiltStubbornness;

  // Base acceptance threshold reflects friendliness & openness
  const threshold = (1 - psych.tradeOpenness) * 85 + (playStyle === 'friendly' ? -25 : 18);
  const scale = 105 + psych.currentTilt * 28;
  const z = clamp((perceivedValue - threshold) / scale, -12, 12);
  const probability = clamp01(1 / (1 + Math.exp(-z)));

  // Extra cash needed from proposer to reach ~60% acceptance (logit(0.6) ≈ 0.4055)
  const targetZ = 0.4055;
  const targetPerceived = threshold + targetZ * scale;
  const perceivedGap = targetPerceived - perceivedValue;
  const rawSweetener = perceivedGap > 0 ? perceivedGap / Math.max(0.75, cashWeight) : 0;
  const requiredSweetener = rawSweetener <= 0 ? 0 : Math.ceil(rawSweetener / 10) * 10;

  // Pick highest-signal coaching cue for the negotiator
  let cue: string;
  if (fromWinProb >= 0.45 && embargoPenalty >= 45) {
    cue = `${player.name} sees you as the table leader — expect an embargo premium of ~£${Math.round(embargoPenalty)}.`;
  } else if (psych.currentTilt >= 0.45 && cashComponent > 0) {
    cue = `${player.name} is tilted right now — crisp cash offers hit harder than usual.`;
  } else if (psych.cashHoardBias >= 0.65 && cashComponent <= 40) {
    cue = `${player.name} loves liquid £100s — swapping £50–£100 of equity for cash lifts acceptance fast.`;
  } else if (psych.prestigeBias >= 0.65 && prestigeGain <= 0) {
    cue = `${player.name} prizes Dark Blues, Greens & Stations — prestige sweeteners carry outsized pull.`;
  } else if (probability >= 0.72) {
    cue = `Strong acceptance odds with ${player.name} (${ARCHETYPES[player.archetype].shortLabel}) — avoid over-sweetening.`;
  } else if (requiredSweetener > 0) {
    cue = `Needs roughly +£${requiredSweetener} more cash (or better symmetry) to win ${player.name} over.`;
  } else {
    cue = getCoachingCue(player, 'trade');
  }

  return { probability, cue, requiredSweetener };
}

/**
 * Return a crisp, context-aware coaching cue blending archetype priors with
 * passively observed live game behavior.
 */
export function getCoachingCue(player: PlayerState, context: 'trade' | 'auction' | 'general'): string {
  const psych = player.psychology;
  const arch = ARCHETYPES[player.archetype];

  if (context === 'auction') {
    if (psych.currentTilt >= 0.5 && psych.auctionAggression >= 0.55) {
      return `${player.name} is tilted and aggressive — expect emotional overbids; nudge the price up then fold early.`;
    }
    if (psych.auctionAggression >= 0.72) {
      return `${player.name} bids hard (${Math.round(psych.auctionAggression * 100)}% aggression). Make them pay full scarcity value.`;
    }
    if (psych.cashHoardBias >= 0.7 || psych.auctionAggression <= 0.35) {
      return `${player.name} guards cash closely — look for quiet below-face bargains in auctions.`;
    }
    if (psych.prestigeBias >= 0.7) {
      return `${player.name} stretches for Mayfair, Park Lane & Stations — price-probe those auctions.`;
    }
    return arch.coachingCue;
  }

  if (context === 'trade') {
    if (psych.currentTilt >= 0.45) {
      return `${player.name} is on tilt after recent setbacks — pitch cash-relief deals now before they cool off.`;
    }
    if (psych.rejectedTrades >= 2 && psych.tradeOpenness <= 0.4) {
      return `${player.name} has rejected ${psych.rejectedTrades} deals — lead with mutual monopoly value and visible cash.`;
    }
    if (psych.cashHoardBias >= 0.68) {
      return `${player.name} overvalues cash on hand — offer extra £50 notes rather than extra deeds.`;
    }
    if (psych.prestigeBias >= 0.68) {
      return `${player.name} prizes flashy sets (Dark Blue/Green/Stations) — trade those for Orange/Red ROI.`;
    }
    if (psych.tradeOpenness >= 0.72) {
      return `${player.name} is an eager trader — frame the offer as a fair win-win to close fast.`;
    }
    return arch.coachingCue;
  }

  // general
  if (psych.currentTilt >= 0.5) {
    return `${player.name} is tilted (${Math.round(psych.currentTilt * 100)}%) — prime window for trade probes or disciplined auction traps.`;
  }
  if (psych.jailImpatience >= 0.72) {
    return `${player.name} rushes out of Jail early — extra rent exposure on your developed streets.`;
  }
  if (psych.auctionOverbidTotal >= 100) {
    return `${player.name} has overbid +£${Math.round(psych.auctionOverbidTotal)} in auctions — cash-starved targets lose blocking leverage.`;
  }
  return arch.coachingCue;
}

/**
 * Return structured trait readouts for UI psychology cards and inspection panels.
 */
export function getTraitSummary(
  player: PlayerState,
): Array<{ key: string; label: string; value: number; insight: string }> {
  const p = player.psychology;
  return [
    {
      key: 'cashHoardBias',
      label: 'Cash Hoarding',
      value: clamp01(p.cashHoardBias),
      insight:
        p.cashHoardBias >= 0.65
          ? 'Clings to cash notes; responsive to cash sweeteners.'
          : p.cashHoardBias <= 0.35
            ? 'Invests aggressively; comfortable running lean.'
            : 'Balanced appetite for cash vs development.',
    },
    {
      key: 'prestigeBias',
      label: 'Prestige Pull',
      value: clamp01(p.prestigeBias),
      insight:
        p.prestigeBias >= 0.65
          ? 'Overvalues Mayfair, Park Lane, Greens & Stations.'
          : p.prestigeBias <= 0.35
            ? 'Prioritises cold landing-rate ROI over glamour.'
            : 'Fairly balanced valuation across colour sets.',
    },
    {
      key: 'tradeOpenness',
      label: 'Trade Openness',
      value: clamp01(p.tradeOpenness),
      insight:
        p.tradeOpenness >= 0.68
          ? `Eager deal-maker (${p.acceptedTrades} accepted / ${p.rejectedTrades} rejected).`
          : p.tradeOpenness <= 0.36
            ? `Guarded negotiator (${p.acceptedTrades} accepted / ${p.rejectedTrades} rejected).`
            : `Selective trader (${p.acceptedTrades} accepted / ${p.rejectedTrades} rejected).`,
    },
    {
      key: 'auctionAggression',
      label: 'Auction Heat',
      value: clamp01(p.auctionAggression),
      insight:
        p.auctionAggression >= 0.68
          ? `Chases lots past face value (net ${p.auctionOverbidTotal >= 0 ? '+' : ''}£${Math.round(p.auctionOverbidTotal)}).`
          : p.auctionAggression <= 0.35
            ? 'Folds early when bidding climbs near face value.'
            : 'Measured bidder around strategic value.',
    },
    {
      key: 'jailImpatience',
      label: 'Jail Impatience',
      value: clamp01(p.jailImpatience),
      insight:
        p.jailImpatience >= 0.65
          ? 'Pays £50 early rather than sitting safely in Jail.'
          : p.jailImpatience <= 0.35
            ? 'Content to wait out Jail when the board is lethal.'
            : 'Adapts Jail exits loosely to game stage.',
    },
    {
      key: 'tiltSensitivity',
      label: 'Tilt Reactivity',
      value: clamp01(p.tiltSensitivity),
      insight:
        p.tiltSensitivity >= 0.65
          ? 'Heavy rent hits or rejections swing decisions fast.'
          : p.tiltSensitivity <= 0.35
            ? 'Stays composed even after painful swings.'
            : 'Moderate emotional reactivity to setbacks.',
    },
    {
      key: 'currentTilt',
      label: 'Live Tilt',
      value: clamp01(p.currentTilt),
      insight:
        p.currentTilt >= 0.5
          ? 'Running hot right now — high opportunity for tactical offers.'
          : p.currentTilt >= 0.25
            ? 'Slightly rattled from recent turns.'
            : 'Cool-headed and steady.',
    },
  ];
}
