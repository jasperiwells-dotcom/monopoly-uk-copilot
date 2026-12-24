import type { ArchetypeId, PlayerPsychology } from '../types/game.ts';

export interface ArchetypeDef {
  id: ArchetypeId;
  label: string;
  emoji: string;
  shortLabel: string;
  tagline: string;
  colour: string;
  coachingCue: string;
  priors: Omit<
    PlayerPsychology,
    'currentTilt' | 'rejectedTrades' | 'acceptedTrades' | 'auctionOverbidTotal' | 'auctionsWon' | 'events'
  >;
}

export const ARCHETYPES: Record<ArchetypeId, ArchetypeDef> = {
  shark: {
    id: 'shark',
    label: 'The Shark',
    emoji: '🦈',
    shortLabel: 'Shark',
    tagline: 'Ruthless optimiser — chases Orange/Red & housing freezes.',
    colour: '#143326',
    coachingCue: 'Avoid giving them monopolies at all costs. Make them pay a scarcity premium in auctions and never sell them cheap missing links.',
    priors: {
      cashHoardBias: 0.18,
      prestigeBias: 0.25,
      tradeOpenness: 0.52,
      auctionAggression: 0.78,
      jailImpatience: 0.28,
      tiltSensitivity: 0.22,
    },
  },
  hoarder: {
    id: 'hoarder',
    label: 'The Cash Hoarder',
    emoji: '🏦',
    shortLabel: 'Hoarder',
    tagline: 'Clings to £500+ notes, fears mortgaging, under-builds.',
    colour: '#1E5245',
    coachingCue: 'Offer crisp cash sweeteners in trades — they overvalue liquid £100s relative to monopoly rights and future rent EV.',
    priors: {
      cashHoardBias: 0.85,
      prestigeBias: 0.35,
      tradeOpenness: 0.42,
      auctionAggression: 0.28,
      jailImpatience: 0.22,
      tiltSensitivity: 0.35,
    },
  },
  traditionalist: {
    id: 'traditionalist',
    label: 'The Traditionalist',
    emoji: '🎩',
    shortLabel: 'Trad.',
    tagline: 'Loves Mayfair, Park Lane & stations; rushes out of Jail.',
    colour: '#7C5320',
    coachingCue: 'Trade away prestige-heavy Dark Blues or Greens in exchange for Orange/Light Blue/Red sets plus cash.',
    priors: {
      cashHoardBias: 0.48,
      prestigeBias: 0.88,
      tradeOpenness: 0.48,
      auctionAggression: 0.58,
      jailImpatience: 0.76,
      tiltSensitivity: 0.42,
    },
  },
  diplomat: {
    id: 'diplomat',
    label: 'The Diplomat',
    emoji: '🤝',
    shortLabel: 'Diplomat',
    tagline: 'Loves fair-looking swaps & keeping Christmas spirits high.',
    colour: '#2B5B84',
    coachingCue: 'Frame trades as mutual wins where both players complete a colour set — then beat them on house-cost ROI and board heat.',
    priors: {
      cashHoardBias: 0.42,
      prestigeBias: 0.45,
      tradeOpenness: 0.82,
      auctionAggression: 0.42,
      jailImpatience: 0.50,
      tiltSensitivity: 0.32,
    },
  },
  chaotic: {
    id: 'chaotic',
    label: 'The Wildcard',
    emoji: '🎲',
    shortLabel: 'Wildcard',
    tagline: 'Impulse bids, unpredictable trades, prone to tilt.',
    colour: '#8B2635',
    coachingCue: 'Price-probe in auctions to lure overbids, and revisit trade offers right after they take a heavy rent hit.',
    priors: {
      cashHoardBias: 0.30,
      prestigeBias: 0.62,
      tradeOpenness: 0.65,
      auctionAggression: 0.86,
      jailImpatience: 0.84,
      tiltSensitivity: 0.82,
    },
  },
};

export const ARCHETYPE_LIST: readonly ArchetypeDef[] = [
  ARCHETYPES.shark,
  ARCHETYPES.hoarder,
  ARCHETYPES.traditionalist,
  ARCHETYPES.diplomat,
  ARCHETYPES.chaotic,
];

export function defaultPsychologyForArchetype(archetype: ArchetypeId): PlayerPsychology {
  const def = ARCHETYPES[archetype];
  return {
    ...def.priors,
    currentTilt: 0,
    rejectedTrades: 0,
    acceptedTrades: 0,
    auctionOverbidTotal: 0,
    auctionsWon: 0,
    events: [],
  };
}

export const CHRISTMAS_TOKENS: readonly { emoji: string; label: string; colour: string }[] = [
  { emoji: '🎩', label: 'Top Hat', colour: '#143326' },
  { emoji: '🚗', label: 'Racing Car', colour: '#9B2226' },
  { emoji: '🐕', label: 'Scottie Dog', colour: '#1D4E89' },
  { emoji: '⛵', label: 'Battleship', colour: '#B68A2E' },
  { emoji: '🐈', label: 'Cat', colour: '#6B3FA0' },
  { emoji: '👢', label: 'Boot', colour: '#1E6F5C' },
];
