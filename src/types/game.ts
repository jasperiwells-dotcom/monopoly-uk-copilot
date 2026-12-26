// ─── Shared TypeScript Contract for Mayfair Mind (UK Monopoly Copilot) ────────

export type SpaceKind =
  | 'go'
  | 'property'
  | 'station'
  | 'utility'
  | 'tax'
  | 'chance'
  | 'community_chest'
  | 'jail'
  | 'free_parking'
  | 'go_to_jail';

export type ColourGroup =
  | 'brown'
  | 'light_blue'
  | 'pink'
  | 'orange'
  | 'red'
  | 'yellow'
  | 'green'
  | 'dark_blue';

export type PropertyGroup = ColourGroup | 'station' | 'utility';

export interface BoardSpace {
  id: number; // 0..39
  name: string;
  shortName: string;
  kind: SpaceKind;
  group?: PropertyGroup;
  colourHex?: string;
  price?: number;
  houseCost?: number;
  mortgage?: number;
  /** For colour-group streets: [base, 1 house, 2 houses, 3 houses, 4 houses, hotel]. */
  rents?: readonly [number, number, number, number, number, number];
  /** For stations: [1 owned, 2 owned, 3 owned, 4 owned]. */
  stationRents?: readonly [number, number, number, number];
  /** For tax squares: flat GBP tax amount (Income Tax £200, Super Tax £100). */
  taxAmount?: number;
}

export type CardDeckKind = 'chance' | 'community_chest';

export type CardEffect =
  | { type: 'moveTo'; spaceId: number; collectGoIfPassing: boolean }
  | { type: 'moveRelative'; delta: number }
  | { type: 'nearestStation2x' }
  | { type: 'nearestUtility10x' }
  | { type: 'goToJail' }
  | { type: 'cash'; delta: number }
  | { type: 'fromEachPlayer'; amount: number }
  | { type: 'toEachPlayer'; amount: number }
  | { type: 'repairs'; perHouse: number; perHotel: number }
  | { type: 'goojf' };

export interface CardDef {
  id: string;
  deck: CardDeckKind;
  title: string;
  text: string;
  effect: CardEffect;
}

export type ArchetypeId =
  | 'shark'
  | 'hoarder'
  | 'traditionalist'
  | 'diplomat'
  | 'chaotic';

export interface PlayerPsychology {
  /** Willingness to hold/hoard cash vs invest (0 = spends freely, 1 = extreme hoarder). */
  cashHoardBias: number;
  /** Perceived value multiplier on high-profile properties like Mayfair/Park Lane (0..1). */
  prestigeBias: number;
  /** Likelihood to accept fair/win-win trades (0 = refuses almost everything, 1 = eager trader). */
  tradeOpenness: number;
  /** Bidding aggression in auctions (0 = folds early, 1 = overbids emotionally). */
  auctionAggression: number;
  /** Tendency to pay £50 early vs stay in Jail (0 = stays in Jail, 1 = pays out immediately). */
  jailImpatience: number;
  /** Tilt / emotional reactivity after big rent hits or rejected trades (0 = calm, 1 = tilted). */
  tiltSensitivity: number;
  /** Current dynamic tilt level (0..1) adjusted by in-game events. */
  currentTilt: number;
  /** Count of trades this player has rejected. */
  rejectedTrades: number;
  /** Count of trades this player has accepted. */
  acceptedTrades: number;
  /** Total GBP paid in auctions above face value (negative if got bargains). */
  auctionOverbidTotal: number;
  /** Number of auctions participated in / won. */
  auctionsWon: number;
  /** Observed psychological events feeding Bayesian-style updates. */
  events: PlayerPsychEvent[];
}

export interface PlayerPsychEvent {
  turn: number;
  kind:
    | 'paid_big_rent'
    | 'rejected_trade'
    | 'accepted_trade'
    | 'auction_overbid'
    | 'auction_bargain'
    | 'paid_jail_early'
    | 'stayed_in_jail'
    | 'hoarded_cash'
    | 'manual_override';
  delta?: number;
  note: string;
}

export type FrictionMode = 'quick' | 'board' | 'precision';
export type PlayStyle = 'winmax' | 'friendly';

export interface PlayerState {
  id: string;
  name: string;
  token: string;
  colour: string;
  isUser: boolean;
  cash: number;
  /** Current board square 0..39, or null when position is unknown (e.g. Quick mode). */
  position: number | null;
  positionKnown: boolean;
  doublesStreak: number;
  inJail: boolean;
  inJailTurns: 0 | 1 | 2 | 3;
  goojfCards: number;
  bankrupt: boolean;
  archetype: ArchetypeId;
  psychology: PlayerPsychology;
}

export interface PropertyOwnership {
  ownerId: string;
  /** 0 = unimproved, 1..4 = green houses, 5 = red hotel. */
  houses: 0 | 1 | 2 | 3 | 4 | 5;
  mortgaged: boolean;
}

export interface DeckState {
  /** Card IDs currently remaining in the draw pile (length 15 when GOOJF is held outside). */
  remaining: string[];
  /** Card IDs drawn and cycled to discard (excludes held GOOJF cards). */
  discard: string[];
  /** Player ID currently holding this deck's GOOJF card, or null if inside the deck. */
  goojfHeldBy: string | null;
}

export type PendingPrompt =
  | {
      type: 'buy_or_auction';
      playerId: string;
      spaceId: number;
      chanceStation2x?: boolean;
      chanceUtility10x?: boolean;
    }
  | {
      type: 'auction';
      spaceId: number;
      declinedBy: string;
      suggestedMax?: number;
    }
  | {
      type: 'pay_rent';
      fromPlayerId: string;
      toPlayerId: string;
      spaceId: number;
      amount: number;
      diceRoll: number;
      chanceStation2x?: boolean;
      chanceUtility10x?: boolean;
    }
  | {
      type: 'pay_tax';
      playerId: string;
      spaceId: number;
      amount: number;
    }
  | {
      type: 'draw_card';
      playerId: string;
      deck: CardDeckKind;
      spaceId: number;
    }
  | {
      type: 'jail_decision';
      playerId: string;
      turnNumber: 1 | 2 | 3;
    }
  | {
      type: 'mortgaged_transfer_choice';
      newOwnerId: string;
      spaceIds: number[];
      source: 'trade' | 'bankruptcy';
    }
  | {
      type: 'liquidation_required';
      playerId: string;
      amountOwed: number;
      creditorId: string | 'bank';
      reason: string;
    };

export interface TradeOffer {
  cash: number;
  propertyIds: number[];
  goojfCards: number;
}

export interface TradeProposal {
  id: string;
  fromPlayerId: string;
  toPlayerId: string;
  offering: TradeOffer;
  requesting: TradeOffer;
  /** Optional map of mortgaged spaceId -> 'unmortgage_now' | 'keep_mortgaged' (10% transfer fee). */
  mortgagedChoices?: Record<number, 'unmortgage_now' | 'keep_mortgaged'>;
}

export interface TradeSideBreakdown {
  cash: number;
  propertyFaceValue: number;
  mortgagedAdjustment: number;
  goojfValue: number;
  monopolyBonus: number;
  blockingPenalty: number;
  scarcityValue: number;
  effectiveValue: number;
  monopoliesGained: ColourGroup[];
  winProbDelta: number;
}

export interface TradeEvaluation {
  fromBreakdown: TradeSideBreakdown;
  toBreakdown: TradeSideBreakdown;
  netAdvantageFrom: number;
  netWinProbDeltaFrom: number;
  netWinProbDeltaTo: number;
  acceptanceProbability: number; // 0..1
  verdict: 'smash_accept' | 'strong_yes' | 'fair' | 'slightly_worse' | 'decline';
  summary: string;
  warnings: string[];
  mathBreakdown: MathBreakdownItem[];
}

export interface HistoryEntry {
  id: string;
  turn: number;
  timestamp: number;
  playerId: string | null;
  actionType: GameAction['type'];
  summary: string;
  cashDelta?: number;
}

export type GameAction =
  | {
      type: 'ROLL_DICE';
      playerId: string;
      die1: number;
      die2: number;
      /** Optional explicit roll total override for utility chance card / quick mode. */
      isUtilityCardRoll?: boolean;
    }
  | {
      type: 'SET_POSITION';
      playerId: string;
      spaceId: number;
      passedGo?: boolean;
      diceRoll?: number;
      resolveLanding?: boolean;
    }
  | {
      type: 'MARK_POSITION_UNKNOWN';
      playerId: string;
    }
  | {
      type: 'BUY_PROPERTY';
      playerId: string;
      spaceId: number;
      price?: number;
    }
  | {
      type: 'DECLINE_TO_AUCTION';
      playerId: string;
      spaceId: number;
    }
  | {
      type: 'RECORD_AUCTION';
      spaceId: number;
      winnerId: string;
      price: number;
    }
  | {
      type: 'PAY_RENT';
      fromPlayerId: string;
      toPlayerId: string;
      spaceId: number;
      amount: number;
    }
  | {
      type: 'PAY_TAX';
      playerId: string;
      spaceId: number;
      amount: number;
    }
  | {
      type: 'DRAW_CARD';
      playerId: string;
      deck: CardDeckKind;
      cardId: string;
      utilityDiceRoll?: number;
    }
  | {
      type: 'SKIP_CARD';
      playerId: string;
      deck: CardDeckKind;
    }
  | {
      type: 'BUILD_HOUSE';
      playerId: string;
      spaceId: number;
    }
  | {
      type: 'SELL_HOUSE';
      playerId: string;
      spaceId: number;
      /** Number of levels to drop (defaults to 1; allows selling hotel directly down to available bank houses or 0). */
      sellCount?: number;
    }
  | {
      type: 'MORTGAGE';
      playerId: string;
      spaceId: number;
    }
  | {
      type: 'UNMORTGAGE';
      playerId: string;
      spaceId: number;
    }
  | {
      type: 'ADJUST_CASH';
      playerId: string;
      delta: number;
      reason: string;
    }
  | {
      /** Single ledger entry moving cash between two parties (either side may be the Bank). */
      type: 'TRANSFER_CASH';
      fromId: string | 'bank';
      toId: string | 'bank';
      amount: number;
      reason: string;
    }
  | {
      /** Hide a suggestion (declined trade, skipped build) so the advisor stops re-surfacing it. */
      type: 'DISMISS_SUGGESTION';
      key: string;
    }
  | {
      type: 'JAIL_PAY';
      playerId: string;
    }
  | {
      type: 'JAIL_USE_GOOJF';
      playerId: string;
      deck?: CardDeckKind;
    }
  | {
      type: 'JAIL_ROLL_FAIL';
      playerId: string;
      die1?: number;
      die2?: number;
    }
  | {
      type: 'EXECUTE_TRADE';
      proposal: TradeProposal;
    }
  | {
      type: 'RECORD_TRADE_REJECTED';
      fromPlayerId: string;
      toPlayerId: string;
      reason?: string;
    }
  | {
      type: 'APPLY_LIQUIDATION';
      playerId: string;
      steps: LiquidationStep[];
    }
  | {
      type: 'DECLARE_BANKRUPTCY';
      playerId: string;
      creditorId: string | 'bank';
      mortgagedChoices?: Record<number, 'unmortgage_now' | 'keep_mortgaged'>;
    }
  | {
      type: 'NEXT_TURN';
      nextPlayerId?: string;
    }
  | {
      type: 'SET_PLAYER_ARCHETYPE';
      playerId: string;
      archetype: ArchetypeId;
    }
  | {
      type: 'SET_FRICTION_MODE';
      mode: FrictionMode;
    }
  | {
      type: 'SET_PLAY_STYLE';
      style: PlayStyle;
    }
  | {
      type: 'UPDATE_WIN_HISTORY';
      stats: PlayerWinStats[];
    }
  | {
      type: 'RESET_GAME';
      players?: Array<{
        id: string;
        name: string;
        token: string;
        colour: string;
        isUser: boolean;
        archetype: ArchetypeId;
      }>;
    };

export interface PlayerWinStats {
  playerId: string;
  winProbability: number; // 0..1
  netWorth: number;
  expectedIncomePerTurn: number;
  bankruptcyRisk: number; // 0..1
}

export interface GameState {
  version: number;
  turn: number;
  currentPlayerIndex: number;
  players: PlayerState[];
  ownership: Record<number, PropertyOwnership>;
  decks: {
    chance: DeckState;
    community_chest: DeckState;
  };
  pendingPrompt: PendingPrompt | null;
  lastDice: { die1: number; die2: number; total: number; isDouble: boolean } | null;
  frictionMode: FrictionMode;
  playStyle: PlayStyle;
  history: HistoryEntry[];
  winHistory: Array<{ turn: number; stats: PlayerWinStats[] }>;
  /**
   * Outstanding debts: present for every non-bankrupt player whose cash is below £0.
   * Maintained automatically by `applyAction` so shortfalls survive NEXT_TURN.
   */
  debts?: Record<string, PlayerDebt>;
  /** Suggestion keys the table has declined / skipped (filtered out of advice). */
  dismissedSuggestions?: string[];
}

export interface PlayerDebt {
  creditorId: string | 'bank';
  reason: string;
}

// ─── Analysis / Engine Output Contracts (Phase 2 & Phase 3) ───────────────────

export interface MathBreakdownItem {
  label: string;
  value: string;
  detail?: string;
  tone?: 'positive' | 'negative' | 'neutral' | 'warning';
}

export interface MarkovResult {
  /** Steady-state landing probabilities indexed by square 0..39 (sum ≈ 1). */
  probabilities: number[];
  /** Probability of landing on square 0..39 in exactly the next 1 roll from current position. */
  nextRollFrom: (spaceId: number, inJail: boolean, inJailTurns: 0 | 1 | 2 | 3) => number[];
  /** Short-stay vs long-stay stationary distributions. */
  regime: 'short_stay' | 'long_stay';
  /** Expected value per turn passing GO / taxes / cards. */
  expectedJailEntryRate: number;
}

export interface JailAdvice {
  action: 'stay' | 'pay' | 'use_goojf';
  evStay: number;
  evPay: number;
  evUseGoojf: number;
  goojfValue: number;
  recommendedTurn: 1 | 2 | 3;
  confidence: number; // 0..1
  reasoning: string;
  mathBreakdown: MathBreakdownItem[];
}

export interface AuctionAdvice {
  spaceId: number;
  faceValue: number;
  recommendedMaxBid: number;
  openingBid: number;
  walkAwayBid: number;
  strategicValue: number;
  completesUserMonopoly: boolean;
  blocksOpponentMonopoly: boolean;
  denialValue: number;
  recommendedAction: 'bid_aggressively' | 'bid_value' | 'bid_low' | 'pass';
  reasoning: string;
  mathBreakdown: MathBreakdownItem[];
}

export interface PropertyEV {
  spaceId: number;
  expectedRentPerTurn: number;
  landingProbability: number;
  effectiveCost: number;
  marginalROI: number;
  paybackTurns: number;
  completesMonopoly: boolean;
  blocksOpponent: boolean;
  housingFreezeValue: number;
}

export interface BuildRecommendation {
  spaceId: number;
  group: ColourGroup;
  fromHouses: number;
  toHouses: number;
  cost: number;
  expectedRentGainPerTurn: number;
  paybackTurns: number;
  roiRatio: number;
  triggersHousingFreeze: boolean;
  cashAfter: number;
  safetyBufferOk: boolean;
  priority: 'critical' | 'high' | 'medium' | 'low' | 'avoid';
  reasoning: string;
  mathBreakdown: MathBreakdownItem[];
}

export interface LiquidationStep {
  kind: 'sell_house' | 'mortgage';
  spaceId: number;
  levelsToSell?: number;
  cashRaised: number;
  evLoss: number;
  note: string;
}

export interface LiquidationPlan {
  targetAmount: number;
  currentCash: number;
  shortfall: number;
  steps: LiquidationStep[];
  totalRaised: number;
  totalEvLoss: number;
  isSolvable: boolean;
  bankruptcyRecommended: boolean;
  reasoning: string;
  mathBreakdown: MathBreakdownItem[];
}

export interface UnmortgageOption {
  spaceId: number;
  unmortgageCost: number;
  expectedRentGainPerTurn: number;
  paybackTurns: number;
  unlocksBuilding: boolean;
  roi: number;
  reasoning: string;
}

export interface ProactiveTradeSuggestion {
  id: string;
  proposal: TradeProposal;
  evaluation: TradeEvaluation;
  headline: string;
  rationale: string;
  score: number;
}

export interface SimulationSummary {
  iterations: number;
  winStats: PlayerWinStats[];
  avgTurnsRemaining: number;
  confidenceMargin: number;
}

export type SuggestedAction =
  | { kind: 'build'; key: string; playerId: string; spaceId: number; cost: number }
  | { kind: 'unmortgage'; key: string; playerId: string; spaceId: number; cost: number }
  | { kind: 'trade'; key: string; proposal: TradeProposal; fairGapTo: number };

export interface AdvisorVerdict {
  headline: string;
  badge: string;
  badgeTone: 'emerald' | 'amber' | 'crimson' | 'navy' | 'neutral';
  actionLabel: string;
  summary: string;
  winProbDelta?: number;
  suggestedAction?: SuggestedAction;
  mathBreakdown: MathBreakdownItem[];
}
