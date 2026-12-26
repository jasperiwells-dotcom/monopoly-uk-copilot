import { defaultPsychologyForArchetype } from '../data/archetypes.ts';
import { CHANCE_CARDS, COMMUNITY_CHEST_CARDS, getCardById, getGoojfCardId } from '../data/cards.ts';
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
  getSpace,
  isColourGroup,
  isOwnableSpace,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../data/ukBoard.ts';
import type {
  ArchetypeId,
  CardDeckKind,
  ColourGroup,
  DeckState,
  FrictionMode,
  GameAction,
  GameState,
  HistoryEntry,
  PlayStyle,
  PlayerPsychEvent,
  PlayerDebt,
  PlayerState,
  PropertyGroup,
  PropertyOwnership,
} from '../types/game.ts';

export { mortgageValue, unmortgageCost, mortgageTransferFee } from '../data/ukBoard.ts';

export const STORAGE_KEY = 'mayfair_mind_state_v1';
export const STARTING_CASH = 1500;
const STATE_VERSION = 1;
const MAX_HISTORY_ENTRIES = 120;

export interface InitialPlayerConfig {
  id: string;
  name: string;
  token: string;
  colour: string;
  isUser: boolean;
  archetype: ArchetypeId;
}

export interface BankSupply {
  housesLeft: number;
  hotelsLeft: number;
  housesInUse: number;
  hotelsInUse: number;
}

export interface RuleCheckResult {
  allowed: boolean;
  reason?: string;
}

export interface BuildCheckResult extends RuleCheckResult {
  cost: number;
  isHotelUpgrade: boolean;
}

export interface SellCheckResult extends RuleCheckResult {
  refund: number;
  targetLevel: number;
}

export interface MortgageCheckResult extends RuleCheckResult {
  value: number;
}

export interface UnmortgageCheckResult extends RuleCheckResult {
  cost: number;
}

export interface HotelDowngradeInfo {
  isHotel: boolean;
  availableBankHouses: number;
  canDowngradeTo4: boolean;
  maxHousesRestored: number;
  reason?: string;
}

export interface HistoryStack {
  past: GameState[];
  present: GameState;
  future: GameState[];
}

function makeFreshDeck(deck: CardDeckKind): DeckState {
  const cards = deck === 'chance' ? CHANCE_CARDS : COMMUNITY_CHEST_CARDS;
  return {
    remaining: cards.map((c) => c.id),
    discard: [],
    goojfHeldBy: null,
  };
}

export function createInitialState(
  players: InitialPlayerConfig[],
  frictionMode: FrictionMode = 'board',
  playStyle: PlayStyle = 'winmax',
): GameState {
  const playerStates: PlayerState[] = players.map((p) => ({
    id: p.id,
    name: p.name,
    token: p.token,
    colour: p.colour,
    isUser: p.isUser,
    cash: STARTING_CASH,
    position: 0,
    positionKnown: true,
    doublesStreak: 0,
    inJail: false,
    inJailTurns: 0,
    goojfCards: 0,
    bankrupt: false,
    archetype: p.archetype,
    psychology: defaultPsychologyForArchetype(p.archetype),
  }));

  return {
    version: STATE_VERSION,
    turn: 1,
    currentPlayerIndex: 0,
    players: playerStates,
    ownership: {},
    decks: {
      chance: makeFreshDeck('chance'),
      community_chest: makeFreshDeck('community_chest'),
    },
    pendingPrompt: null,
    lastDice: null,
    frictionMode,
    playStyle,
    history: [],
    winHistory: [],
  };
}

function getPlayer(state: GameState, playerId: string): PlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

function updatePlayer(
  state: GameState,
  playerId: string,
  updater: (player: PlayerState) => PlayerState,
): GameState {
  return {
    ...state,
    players: state.players.map((p) => (p.id === playerId ? updater(p) : p)),
  };
}

function recordPsychEvent(
  player: PlayerState,
  event: Omit<PlayerPsychEvent, 'turn'>,
  turn: number,
  tiltBump = 0,
): PlayerState {
  const nextTilt = Math.max(0, Math.min(1, player.psychology.currentTilt + tiltBump * player.psychology.tiltSensitivity));
  return {
    ...player,
    psychology: {
      ...player.psychology,
      currentTilt: nextTilt,
      events: [{ ...event, turn }, ...player.psychology.events].slice(0, 30),
    },
  };
}

function appendHistory(
  state: GameState,
  actionType: GameAction['type'],
  playerId: string | null,
  summary: string,
  cashDelta?: number,
): GameState {
  const entry: HistoryEntry = {
    id: `h_${state.turn}_${state.history.length}_${actionType}`,
    turn: state.turn,
    timestamp: Date.now(),
    playerId,
    actionType,
    summary,
    cashDelta,
  };
  return {
    ...state,
    history: [entry, ...state.history].slice(0, MAX_HISTORY_ENTRIES),
  };
}

export function bankSupply(state: GameState): BankSupply {
  let housesInUse = 0;
  let hotelsInUse = 0;
  for (const own of Object.values(state.ownership)) {
    if (own.houses >= 1 && own.houses <= 4) {
      housesInUse += own.houses;
    } else if (own.houses === 5) {
      hotelsInUse += 1;
    }
  }
  return {
    housesLeft: Math.max(0, BANK_TOTAL_HOUSES - housesInUse),
    hotelsLeft: Math.max(0, BANK_TOTAL_HOTELS - hotelsInUse),
    housesInUse,
    hotelsInUse,
  };
}

export function ownsFullGroup(state: GameState, playerId: string, group: PropertyGroup): boolean {
  const ids = GROUP_SPACES[group];
  return ids.every((id) => state.ownership[id]?.ownerId === playerId);
}

export function countOwnedInGroup(state: GameState, playerId: string, group: PropertyGroup): number {
  return GROUP_SPACES[group].filter((id) => state.ownership[id]?.ownerId === playerId).length;
}

export function groupHasMortgage(state: GameState, group: PropertyGroup): boolean {
  return GROUP_SPACES[group].some((id) => state.ownership[id]?.mortgaged === true);
}

export function groupHasBuildings(state: GameState, group: PropertyGroup): boolean {
  return GROUP_SPACES[group].some((id) => (state.ownership[id]?.houses ?? 0) > 0);
}

/**
 * Official British (UK) Monopoly rent calculation.
 * - Returns 0 if unowned or if THIS specific property is mortgaged.
 * - Unimproved monopoly 2× base rent STILL holds on unmortgaged properties
 *   in a complete colour set even if another property in that set is mortgaged.
 * - Station & Utility rents count total owned of that group (including mortgaged peers).
 * - Chance Nearest Station (×2): £50 / £100 / £200 / £400.
 * - Chance Nearest Utility (10×): 10× fresh dice roll regardless of owning 1 or 2.
 */
export function calculateRent(
  state: GameState,
  spaceId: number,
  diceRoll: number,
  opts?: { chanceStation2x?: boolean; chanceUtility10x?: boolean },
): number {
  const space = getSpace(spaceId);
  const own = state.ownership[space.id];
  if (!own || own.mortgaged) return 0;

  if (space.kind === 'property' && space.rents && space.group) {
    if (own.houses > 0) {
      return space.rents[own.houses];
    }
    const hasMonopoly = ownsFullGroup(state, own.ownerId, space.group);
    return hasMonopoly ? space.rents[0] * 2 : space.rents[0];
  }

  if (space.kind === 'station' && space.stationRents) {
    const ownedCount = countOwnedInGroup(state, own.ownerId, 'station');
    if (ownedCount <= 0) return 0;
    const base = space.stationRents[Math.min(ownedCount, 4) - 1];
    return opts?.chanceStation2x ? base * 2 : base;
  }

  if (space.kind === 'utility') {
    const ownedCount = countOwnedInGroup(state, own.ownerId, 'utility');
    if (ownedCount <= 0) return 0;
    const roll = Math.max(0, diceRoll);
    if (opts?.chanceUtility10x || ownedCount >= 2) {
      return roll * 10;
    }
    return roll * 4;
  }

  return 0;
}

export function canBuildHouse(state: GameState, playerId: string, spaceId: number): BuildCheckResult {
  const space = getSpace(spaceId);
  const player = getPlayer(state, playerId);
  const cost = space.houseCost ?? 0;

  if (!player || player.bankrupt) {
    return { allowed: false, reason: 'Player is not active.', cost, isHotelUpgrade: false };
  }
  if (space.kind !== 'property' || !isColourGroup(space.group) || !space.houseCost) {
    return { allowed: false, reason: 'Buildings can only be placed on colour-group streets.', cost, isHotelUpgrade: false };
  }

  const own = state.ownership[space.id];
  if (!own || own.ownerId !== playerId) {
    return { allowed: false, reason: 'You do not own this property.', cost, isHotelUpgrade: false };
  }
  if (!ownsFullGroup(state, playerId, space.group)) {
    return { allowed: false, reason: 'You must own the full colour set to build.', cost, isHotelUpgrade: false };
  }
  if (groupHasMortgage(state, space.group)) {
    return {
      allowed: false,
      reason: 'Cannot build while any property in this colour set is mortgaged.',
      cost,
      isHotelUpgrade: false,
    };
  }
  if (own.houses >= 5) {
    return { allowed: false, reason: 'Maximum development reached (Hotel).', cost, isHotelUpgrade: false };
  }

  const groupIds = GROUP_SPACES[space.group];
  const minHouses = Math.min(...groupIds.map((id) => state.ownership[id]?.houses ?? 0));
  if (own.houses > minHouses) {
    return {
      allowed: false,
      reason: 'Even building rule: build on the least developed street in this set first.',
      cost,
      isHotelUpgrade: own.houses === 4,
    };
  }

  const supply = bankSupply(state);
  const isHotelUpgrade = own.houses === 4;
  if (isHotelUpgrade) {
    if (supply.hotelsLeft < 1) {
      return {
        allowed: false,
        reason: 'Bank has 0 red hotels remaining.',
        cost,
        isHotelUpgrade: true,
      };
    }
  } else if (supply.housesLeft < 1) {
    return {
      allowed: false,
      reason: 'Housing shortage: Bank has 0 green houses remaining.',
      cost,
      isHotelUpgrade: false,
    };
  }

  if (player.cash < cost) {
    return {
      allowed: false,
      reason: `Need £${cost} cash to build (currently £${player.cash}).`,
      cost,
      isHotelUpgrade,
    };
  }

  return { allowed: true, cost, isHotelUpgrade };
}

/**
 * Official UK Hotel Downgrade Lock check.
 * You cannot downgrade a hotel to 4 green houses if the Bank has fewer than 4 houses left.
 */
export function getMaxSellableFromHotel(state: GameState, spaceId: number): HotelDowngradeInfo {
  const space = getSpace(spaceId);
  const own = state.ownership[space.id];
  const supply = bankSupply(state);

  if (!own || own.houses < 5) {
    return {
      isHotel: false,
      availableBankHouses: supply.housesLeft,
      canDowngradeTo4: true,
      maxHousesRestored: 4,
    };
  }

  if (supply.housesLeft >= 4) {
    return {
      isHotel: true,
      availableBankHouses: supply.housesLeft,
      canDowngradeTo4: true,
      maxHousesRestored: 4,
    };
  }

  return {
    isHotel: true,
    availableBankHouses: supply.housesLeft,
    canDowngradeTo4: false,
    maxHousesRestored: supply.housesLeft,
    reason: `Bank only has ${supply.housesLeft} green house${supply.housesLeft === 1 ? '' : 's'} left — cannot replace hotel with 4 houses. Sell down to ${supply.housesLeft} or 0.`,
  };
}

export function canSellHouse(
  state: GameState,
  playerId: string,
  spaceId: number,
  sellCount = 1,
): SellCheckResult {
  const space = getSpace(spaceId);
  const player = getPlayer(state, playerId);
  const own = state.ownership[space.id];
  const refundPerLevel = Math.floor((space.houseCost ?? 0) / 2);

  if (!player || player.bankrupt) {
    return { allowed: false, reason: 'Player is not active.', refund: 0, targetLevel: own?.houses ?? 0 };
  }
  if (space.kind !== 'property' || !isColourGroup(space.group) || !space.houseCost) {
    return { allowed: false, reason: 'No buildings on this space.', refund: 0, targetLevel: 0 };
  }
  if (!own || own.ownerId !== playerId) {
    return { allowed: false, reason: 'You do not own this property.', refund: 0, targetLevel: own?.houses ?? 0 };
  }
  if (own.houses <= 0) {
    return { allowed: false, reason: 'No buildings to sell here.', refund: 0, targetLevel: 0 };
  }
  if (!Number.isInteger(sellCount) || sellCount < 1 || sellCount > own.houses) {
    return { allowed: false, reason: 'Invalid number of levels to sell.', refund: 0, targetLevel: own.houses };
  }

  const targetLevel = (own.houses - sellCount) as 0 | 1 | 2 | 3 | 4;
  const refund = refundPerLevel * sellCount;

  const groupIds = GROUP_SPACES[space.group];
  const maxHouses = Math.max(...groupIds.map((id) => state.ownership[id]?.houses ?? 0));

  if (own.houses < maxHouses) {
    return {
      allowed: false,
      reason: 'Even selling rule: sell from the most developed street in this set first.',
      refund: 0,
      targetLevel: own.houses,
    };
  }

  // If selling multiple levels at once, make sure we don't drop more than 1 below peers
  // unless selling straight to available bank houses or 0 from a hotel downgrade lock.
  if (sellCount > 1 && own.houses < 5) {
    const otherMax = Math.max(
      ...groupIds.filter((id) => id !== space.id).map((id) => state.ownership[id]?.houses ?? 0),
    );
    if (otherMax - targetLevel > 1) {
      return {
        allowed: false,
        reason: 'Even selling rule: buildings in a colour set must stay within 1 level of each other.',
        refund: 0,
        targetLevel: own.houses,
      };
    }
  }

  // Hotel downgrade lock check
  if (own.houses === 5 && targetLevel > 0) {
    const supply = bankSupply(state);
    if (supply.housesLeft < targetLevel) {
      return {
        allowed: false,
        reason: `Hotel downgrade lock: Bank only has ${supply.housesLeft} green house${supply.housesLeft === 1 ? '' : 's'} left. Sell down to ${supply.housesLeft} or 0 instead.`,
        refund: 0,
        targetLevel: own.houses,
      };
    }
  }

  return { allowed: true, refund, targetLevel };
}

export function canMortgage(state: GameState, playerId: string, spaceId: number): MortgageCheckResult {
  const space = getSpace(spaceId);
  const player = getPlayer(state, playerId);
  const value = mortgageValue(space);

  if (!player || player.bankrupt) {
    return { allowed: false, reason: 'Player is not active.', value };
  }
  if (!isOwnableSpace(space) || !space.group) {
    return { allowed: false, reason: 'This space cannot be mortgaged.', value };
  }
  const own = state.ownership[space.id];
  if (!own || own.ownerId !== playerId) {
    return { allowed: false, reason: 'You do not own this property.', value };
  }
  if (own.mortgaged) {
    return { allowed: false, reason: 'Already mortgaged.', value };
  }
  if (isColourGroup(space.group) && groupHasBuildings(state, space.group)) {
    return {
      allowed: false,
      reason: 'Must sell all houses and hotels in this colour set before mortgaging.',
      value,
    };
  }
  return { allowed: true, value };
}

export function canUnmortgage(state: GameState, playerId: string, spaceId: number): UnmortgageCheckResult {
  const space = getSpace(spaceId);
  const player = getPlayer(state, playerId);
  const cost = unmortgageCost(space);

  if (!player || player.bankrupt) {
    return { allowed: false, reason: 'Player is not active.', cost };
  }
  if (!isOwnableSpace(space)) {
    return { allowed: false, reason: 'This space cannot be unmortgaged.', cost };
  }
  const own = state.ownership[space.id];
  if (!own || own.ownerId !== playerId) {
    return { allowed: false, reason: 'You do not own this property.', cost };
  }
  if (!own.mortgaged) {
    return { allowed: false, reason: 'Property is not mortgaged.', cost };
  }
  if (player.cash < cost) {
    return { allowed: false, reason: `Need £${cost} to lift mortgage (currently £${player.cash}).`, cost };
  }
  return { allowed: true, cost };
}

/**
 * Player equity net worth:
 * cash + unmortgaged property purchase price + mortgaged property equity (price - mortgage) + buildings at full cost.
 */
export function getPlayerNetWorth(state: GameState, playerId: string): number {
  const player = getPlayer(state, playerId);
  if (!player || player.bankrupt) return 0;

  let total = player.cash;
  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId !== playerId) continue;
    const space = getSpace(Number(idStr));
    const price = space.price ?? 0;
    total += own.mortgaged ? price - mortgageValue(space) : price;
    if (own.houses > 0 && space.houseCost) {
      total += own.houses * space.houseCost;
    }
  }
  return total;
}

/**
 * Maximum cash a player can raise purely via selling all buildings (at 50%)
 * and mortgaging every unmortgaged property (at 50%).
 */
export function getMaxLiquidatableCash(state: GameState, playerId: string): number {
  const player = getPlayer(state, playerId);
  if (!player || player.bankrupt) return 0;

  let total = player.cash;
  for (const [idStr, own] of Object.entries(state.ownership)) {
    if (own.ownerId !== playerId) continue;
    const space = getSpace(Number(idStr));
    if (own.houses > 0 && space.houseCost) {
      total += own.houses * Math.floor(space.houseCost / 2);
    }
    if (!own.mortgaged) {
      total += mortgageValue(space);
    }
  }
  return total;
}

export function getPlayerBuildingCounts(
  state: GameState,
  playerId: string,
): { houses: number; hotels: number } {
  let houses = 0;
  let hotels = 0;
  for (const own of Object.values(state.ownership)) {
    if (own.ownerId !== playerId) continue;
    if (own.houses === 5) hotels += 1;
    else if (own.houses > 0) houses += own.houses;
  }
  return { houses, hotels };
}

function sendPlayerToJail(state: GameState, playerId: string, reason: string): GameState {
  const player = getPlayer(state, playerId);
  if (!player) return state;
  const next = updatePlayer(state, playerId, (p) => ({
    ...p,
    position: JAIL_SPACE_ID,
    positionKnown: true,
    inJail: true,
    inJailTurns: 0,
    doublesStreak: 0,
  }));
  return appendHistory(
    { ...next, pendingPrompt: null },
    'SET_POSITION',
    playerId,
    `${player.name} sent to Jail (${reason}).`,
  );
}

function resolveLanding(
  state: GameState,
  playerId: string,
  spaceId: number,
  diceRoll: number,
  opts?: { chanceStation2x?: boolean; chanceUtility10x?: boolean },
): GameState {
  const space = getSpace(spaceId);
  const player = getPlayer(state, playerId);
  if (!player) return state;

  if (space.kind === 'go_to_jail') {
    return sendPlayerToJail(state, playerId, 'landed on Go To Jail');
  }

  if (space.kind === 'tax') {
    const amount = space.taxAmount ?? 0;
    return {
      ...state,
      pendingPrompt: {
        type: 'pay_tax',
        playerId,
        spaceId: space.id,
        amount,
      },
    };
  }

  if (space.kind === 'chance') {
    return {
      ...state,
      pendingPrompt: {
        type: 'draw_card',
        playerId,
        deck: 'chance',
        spaceId: space.id,
      },
    };
  }

  if (space.kind === 'community_chest') {
    return {
      ...state,
      pendingPrompt: {
        type: 'draw_card',
        playerId,
        deck: 'community_chest',
        spaceId: space.id,
      },
    };
  }

  if (isOwnableSpace(space)) {
    const own = state.ownership[space.id];
    if (!own) {
      return {
        ...state,
        pendingPrompt: {
          type: 'buy_or_auction',
          playerId,
          spaceId: space.id,
          chanceStation2x: opts?.chanceStation2x,
          chanceUtility10x: opts?.chanceUtility10x,
        },
      };
    }
    if (own.ownerId !== playerId && !own.mortgaged) {
      const amount = calculateRent(state, space.id, diceRoll, opts);
      return {
        ...state,
        pendingPrompt: {
          type: 'pay_rent',
          fromPlayerId: playerId,
          toPlayerId: own.ownerId,
          spaceId: space.id,
          amount,
          diceRoll,
          chanceStation2x: opts?.chanceStation2x,
          chanceUtility10x: opts?.chanceUtility10x,
        },
      };
    }
  }

  // GO, Free Parking (£0), Just Visiting, own property, or mortgaged property
  return { ...state, pendingPrompt: null };
}

function returnGoojfToDeck(state: GameState, playerId: string, preferredDeck?: CardDeckKind): GameState {
  const order: CardDeckKind[] = preferredDeck
    ? [preferredDeck, preferredDeck === 'chance' ? 'community_chest' : 'chance']
    : ['chance', 'community_chest'];

  for (const kind of order) {
    if (state.decks[kind].goojfHeldBy === playerId) {
      const goojfId = getGoojfCardId(kind);
      const deck = state.decks[kind];
      return {
        ...state,
        decks: {
          ...state.decks,
          [kind]: {
            remaining: deck.remaining.includes(goojfId) ? deck.remaining : [...deck.remaining, goojfId],
            discard: deck.discard.filter((id) => id !== goojfId),
            goojfHeldBy: null,
          },
        },
      };
    }
  }
  return state;
}

function nextActivePlayerIndex(state: GameState, explicitPlayerId?: string): number {
  if (explicitPlayerId) {
    const idx = state.players.findIndex((p) => p.id === explicitPlayerId && !p.bankrupt);
    if (idx !== -1) return idx;
  }
  const count = state.players.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const idx = (state.currentPlayerIndex + offset) % count;
    if (!state.players[idx].bankrupt) return idx;
  }
  return state.currentPlayerIndex;
}

function drawFromDeck(deckState: DeckState, cardId: string, heldByPlayerId: string | null): DeckState {
  let remaining = deckState.remaining.filter((id) => id !== cardId);
  let discard = deckState.discard.filter((id) => id !== cardId);
  let goojfHeldBy = deckState.goojfHeldBy;

  if (heldByPlayerId) {
    goojfHeldBy = heldByPlayerId;
  } else {
    discard = [...discard, cardId];
  }

  // If draw pile exhausted, cycle discard back into remaining (held GOOJF stays out!).
  if (remaining.length === 0 && discard.length > 0) {
    remaining = [...discard];
    discard = [];
  }

  return { remaining, discard, goojfHeldBy };
}

function transferPropertyOwnership(
  ownership: Record<number, PropertyOwnership>,
  spaceId: number,
  newOwnerId: string,
  mortgagedChoice: 'unmortgage_now' | 'keep_mortgaged' | undefined,
  buyerCashDelta: { value: number },
): void {
  const existing = ownership[spaceId];
  if (!existing) return;
  const space = getSpace(spaceId);
  if (existing.mortgaged) {
    if (mortgagedChoice === 'unmortgage_now') {
      buyerCashDelta.value -= unmortgageCost(space);
      ownership[spaceId] = { ownerId: newOwnerId, houses: 0, mortgaged: false };
    } else {
      buyerCashDelta.value -= mortgageTransferFee(space);
      ownership[spaceId] = { ownerId: newOwnerId, houses: 0, mortgaged: true };
    }
  } else {
    ownership[spaceId] = { ownerId: newOwnerId, houses: 0, mortgaged: false };
  }
}

/**
 * Keeps `state.debts` in lock-step with player cash so a shortfall can never be lost:
 * - any non-bankrupt player below £0 has a debt entry (creditor inferred from the prompt/action)
 * - entries clear automatically once cash is back to £0+
 * - a `liquidation_required` prompt is refreshed to the live shortfall and dropped once settled
 */
function reconcileDebts(state: GameState, action: GameAction): GameState {
  const prevDebts = state.debts ?? {};
  const debts: Record<string, PlayerDebt> = {};
  let prompt = state.pendingPrompt;

  for (const p of state.players) {
    if (p.bankrupt || p.cash >= 0) continue;
    const existing = prevDebts[p.id];
    if (prompt?.type === 'liquidation_required' && prompt.playerId === p.id) {
      debts[p.id] = { creditorId: prompt.creditorId, reason: prompt.reason };
    } else if (existing) {
      debts[p.id] = existing;
    } else if (action.type === 'TRANSFER_CASH' && action.fromId === p.id) {
      debts[p.id] = { creditorId: action.toId, reason: action.reason };
    } else {
      debts[p.id] = { creditorId: 'bank', reason: 'Cash dropped below £0' };
    }
  }

  if (prompt?.type === 'liquidation_required') {
    const liq = prompt;
    const debtor = state.players.find((p) => p.id === liq.playerId);
    if (!debtor || debtor.bankrupt || debtor.cash >= 0) {
      prompt = null;
    } else if (liq.amountOwed !== -debtor.cash) {
      prompt = { ...liq, amountOwed: -debtor.cash };
    }
  }

  const hadDebts = Object.keys(prevDebts).length > 0;
  const hasDebts = Object.keys(debts).length > 0;
  if (!hadDebts && !hasDebts && prompt === state.pendingPrompt) return state;
  return { ...state, debts: hasDebts ? debts : undefined, pendingPrompt: prompt };
}

export function applyAction(state: GameState, action: GameAction): GameState {
  const next = applyActionCore(state, action);
  if (next === state) return state;
  return reconcileDebts(next, action);
}

function applyActionCore(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'ROLL_DICE': {
      const player = getPlayer(state, action.playerId);
      if (!player || player.bankrupt) return state;

      const total = action.die1 + action.die2;
      const isDouble = action.die1 === action.die2;
      let next: GameState = {
        ...state,
        lastDice: { die1: action.die1, die2: action.die2, total, isDouble },
        pendingPrompt: null,
      };

      // If rolling fresh dice for a Chance Nearest Utility card, don't move pawn.
      if (action.isUtilityCardRoll && state.pendingPrompt?.type === 'pay_rent') {
        const rent = total * 10;
        return appendHistory(
          {
            ...next,
            pendingPrompt: {
              ...state.pendingPrompt,
              diceRoll: total,
              amount: rent,
              chanceUtility10x: true,
            },
          },
          'ROLL_DICE',
          player.id,
          `${player.name} rolled ${total} (${action.die1}+${action.die2}) for Utility — rent £${rent}.`,
        );
      }

      // Jail roll handling (official UK rules)
      if (player.inJail) {
        const currentTurnInJail = Math.min(3, player.inJailTurns + 1) as 1 | 2 | 3;
        if (isDouble) {
          // Doubles exits Jail immediately, moves forward, NO extra roll!
          const dest = (JAIL_SPACE_ID + total) % 40;
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            inJail: false,
            inJailTurns: 0,
            doublesStreak: 0,
            position: dest,
            positionKnown: true,
          }));
          next = appendHistory(
            next,
            'ROLL_DICE',
            player.id,
            `${player.name} rolled double ${action.die1}s to leave Jail and landed on ${getSpace(dest).name}.`,
          );
          return resolveLanding(next, player.id, dest, total);
        }

        // Failed to roll doubles in Jail
        if (currentTurnInJail >= 3) {
          // Turn 3 mandatory exit: pay £50 and move total
          const dest = (JAIL_SPACE_ID + total) % 40;
          const cashAfterFine = player.cash - JAIL_FINE;
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            cash: cashAfterFine,
            inJail: false,
            inJailTurns: 0,
            doublesStreak: 0,
            position: dest,
            positionKnown: true,
          }));
          next = appendHistory(
            next,
            'ROLL_DICE',
            player.id,
            `${player.name} missed doubles on Jail turn 3 — paid £${JAIL_FINE} and landed on ${getSpace(dest).name}.`,
            -JAIL_FINE,
          );
          if (cashAfterFine < 0) {
            return {
              ...next,
              pendingPrompt: {
                type: 'liquidation_required',
                playerId: player.id,
                amountOwed: -cashAfterFine,
                creditorId: 'bank',
                reason: `Shortfall after £${JAIL_FINE} Jail fine on turn 3`,
              },
            };
          }
          return resolveLanding(next, player.id, dest, total);
        }

        // Turn 1 or 2 failed doubles: stay in Jail
        next = updatePlayer(next, player.id, (p) =>
          recordPsychEvent(
            { ...p, inJailTurns: currentTurnInJail, doublesStreak: 0 },
            { kind: 'stayed_in_jail', note: `Missed doubles on Jail turn ${currentTurnInJail}` },
            next.turn,
          ),
        );
        return appendHistory(
          next,
          'ROLL_DICE',
          player.id,
          `${player.name} rolled ${action.die1}+${action.die2} (not doubles) — stays in Jail (${currentTurnInJail}/3).`,
        );
      }

      // Normal board roll
      const nextStreak = isDouble ? player.doublesStreak + 1 : 0;
      if (nextStreak >= 3) {
        return sendPlayerToJail(next, player.id, 'rolled triple doubles');
      }

      const oldPos = player.position;
      if (oldPos === null || !player.positionKnown) {
        next = updatePlayer(next, player.id, (p) => ({ ...p, doublesStreak: nextStreak }));
        return appendHistory(
          next,
          'ROLL_DICE',
          player.id,
          `${player.name} rolled ${total} (${action.die1}+${action.die2})${isDouble ? ' — double!' : ''}. Set landed square.`,
        );
      }

      const rawDest = oldPos + total;
      const passedGo = rawDest >= 40;
      const dest = rawDest % 40;

      next = updatePlayer(next, player.id, (p) => ({
        ...p,
        position: dest,
        positionKnown: true,
        doublesStreak: nextStreak,
        cash: passedGo ? p.cash + GO_SALARY : p.cash,
      }));
      next = appendHistory(
        next,
        'ROLL_DICE',
        player.id,
        `${player.name} rolled ${action.die1}+${action.die2}=${total}${isDouble ? ' (double)' : ''} → ${getSpace(dest).name}${passedGo ? ` (+£${GO_SALARY} GO)` : ''}.`,
        passedGo ? GO_SALARY : undefined,
      );
      return resolveLanding(next, player.id, dest, total);
    }

    case 'SET_POSITION': {
      const player = getPlayer(state, action.playerId);
      if (!player || player.bankrupt) return state;
      const dest = ((action.spaceId % 40) + 40) % 40;
      const passedGo = action.passedGo === true;
      let next = updatePlayer(state, player.id, (p) => ({
        ...p,
        position: dest,
        positionKnown: true,
        cash: passedGo ? p.cash + GO_SALARY : p.cash,
        inJail: dest === JAIL_SPACE_ID ? p.inJail : false,
        inJailTurns: dest === JAIL_SPACE_ID ? p.inJailTurns : 0,
      }));
      next = appendHistory(
        next,
        'SET_POSITION',
        player.id,
        `${player.name} moved to ${getSpace(dest).name}${passedGo ? ` (+£${GO_SALARY} GO)` : ''}.`,
        passedGo ? GO_SALARY : undefined,
      );
      if (action.resolveLanding !== false) {
        return resolveLanding(next, player.id, dest, action.diceRoll ?? state.lastDice?.total ?? 7);
      }
      return { ...next, pendingPrompt: null };
    }

    case 'MARK_POSITION_UNKNOWN': {
      const player = getPlayer(state, action.playerId);
      if (!player) return state;
      const prompt = state.pendingPrompt;
      const shouldClearPrompt =
        prompt !== null &&
        ((prompt.type === 'buy_or_auction' && prompt.playerId === player.id) ||
          (prompt.type === 'pay_tax' && prompt.playerId === player.id) ||
          (prompt.type === 'draw_card' && prompt.playerId === player.id) ||
          (prompt.type === 'jail_decision' && prompt.playerId === player.id) ||
          (prompt.type === 'pay_rent' && prompt.fromPlayerId === player.id));
      const next = updatePlayer(
        shouldClearPrompt ? { ...state, pendingPrompt: null } : state,
        player.id,
        (p) => ({
          ...p,
          position: null,
          positionKnown: false,
        }),
      );
      return appendHistory(next, 'MARK_POSITION_UNKNOWN', player.id, `${player.name} position set to unknown.`);
    }

    case 'BUY_PROPERTY': {
      const player = getPlayer(state, action.playerId);
      const space = getSpace(action.spaceId);
      if (!player || player.bankrupt || !isOwnableSpace(space)) return state;
      if (state.ownership[space.id]) return state;

      const price = action.price ?? space.price ?? 0;
      if (player.cash < price) return state;

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash - price }));
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ownerId: player.id, houses: 0, mortgaged: false },
        },
        pendingPrompt: null,
      };
      return appendHistory(
        next,
        'BUY_PROPERTY',
        player.id,
        `${player.name} bought ${space.name} for £${price}.`,
        -price,
      );
    }

    case 'DECLINE_TO_AUCTION': {
      const player = getPlayer(state, action.playerId);
      const space = getSpace(action.spaceId);
      if (!player || !isOwnableSpace(space) || state.ownership[space.id]) return state;

      const next: GameState = {
        ...state,
        pendingPrompt: {
          type: 'auction',
          spaceId: space.id,
          declinedBy: player.id,
        },
      };
      return appendHistory(
        next,
        'DECLINE_TO_AUCTION',
        player.id,
        `${player.name} declined ${space.name} — mandatory auction starts at £1.`,
      );
    }

    case 'RECORD_AUCTION': {
      const winner = getPlayer(state, action.winnerId);
      const space = getSpace(action.spaceId);
      if (!winner || winner.bankrupt || !isOwnableSpace(space)) return state;
      if (state.ownership[space.id]) return state;
      const bid = Math.max(1, Math.round(action.price));
      if (winner.cash < bid) return state;

      const diff = bid - (space.price ?? 0);
      let next = updatePlayer(state, winner.id, (p) => {
        const updated: PlayerState = {
          ...p,
          cash: p.cash - bid,
          psychology: {
            ...p.psychology,
            auctionsWon: p.psychology.auctionsWon + 1,
            auctionOverbidTotal: p.psychology.auctionOverbidTotal + diff,
          },
        };
        if (diff >= 20) {
          return recordPsychEvent(
            updated,
            { kind: 'auction_overbid', delta: diff, note: `Overbid £${diff} on ${space.shortName}` },
            state.turn,
            0.08,
          );
        }
        if (diff <= -25) {
          return recordPsychEvent(
            updated,
            { kind: 'auction_bargain', delta: diff, note: `Bargain £${Math.abs(diff)} under face on ${space.shortName}` },
            state.turn,
          );
        }
        return updated;
      });
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ownerId: winner.id, houses: 0, mortgaged: false },
        },
        pendingPrompt: null,
      };
      return appendHistory(
        next,
        'RECORD_AUCTION',
        winner.id,
        `${winner.name} won ${space.name} at auction for £${bid}${diff > 0 ? ` (+£${diff} over face)` : diff < 0 ? ` (£${Math.abs(diff)} bargain)` : ''}.`,
        -bid,
      );
    }

    case 'PAY_RENT': {
      const from = getPlayer(state, action.fromPlayerId);
      const to = getPlayer(state, action.toPlayerId);
      if (!from || !to || from.id === to.id) return state;
      const amount = Math.max(0, Math.round(action.amount));
      const space = getSpace(action.spaceId);

      let next = updatePlayer(state, from.id, (p) => {
        const updated = { ...p, cash: p.cash - amount };
        if (amount >= 150) {
          return recordPsychEvent(
            updated,
            { kind: 'paid_big_rent', delta: -amount, note: `Paid £${amount} rent on ${space.shortName}` },
            state.turn,
            Math.min(0.35, amount / 1000),
          );
        }
        return updated;
      });
      next = updatePlayer(next, to.id, (p) => ({ ...p, cash: p.cash + amount }));
      next = { ...next, pendingPrompt: null };

      if (from.cash - amount < 0) {
        next.pendingPrompt = {
          type: 'liquidation_required',
          playerId: from.id,
          amountOwed: amount - from.cash,
          creditorId: to.id,
          reason: `Shortfall after £${amount} rent on ${space.name}`,
        };
      }

      return appendHistory(
        next,
        'PAY_RENT',
        from.id,
        `${from.name} paid £${amount} rent to ${to.name} (${space.name}).`,
        -amount,
      );
    }

    case 'PAY_TAX': {
      const player = getPlayer(state, action.playerId);
      if (!player) return state;
      const space = getSpace(action.spaceId);
      const amount = Math.max(0, Math.round(action.amount));

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash - amount }));
      next = { ...next, pendingPrompt: null };
      if (player.cash - amount < 0) {
        next.pendingPrompt = {
          type: 'liquidation_required',
          playerId: player.id,
          amountOwed: amount - player.cash,
          creditorId: 'bank',
          reason: `Shortfall after £${amount} ${space.name}`,
        };
      }
      return appendHistory(
        next,
        'PAY_TAX',
        player.id,
        `${player.name} paid £${amount} ${space.name} to the Bank.`,
        -amount,
      );
    }

    case 'DRAW_CARD': {
      const player = getPlayer(state, action.playerId);
      const card = getCardById(action.cardId);
      if (!player || !card || card.deck !== action.deck) return state;

      const isGoojf = card.effect.type === 'goojf';
      let next: GameState = {
        ...state,
        decks: {
          ...state.decks,
          [action.deck]: drawFromDeck(state.decks[action.deck], card.id, isGoojf ? player.id : null),
        },
        pendingPrompt: null,
      };

      const effect = card.effect;
      switch (effect.type) {
        case 'goojf': {
          next = updatePlayer(next, player.id, (p) => ({ ...p, goojfCards: p.goojfCards + 1 }));
          return appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" (${action.deck === 'chance' ? 'Chance' : 'Community Chest'}) — kept outside deck.`,
          );
        }
        case 'goToJail': {
          return sendPlayerToJail(next, player.id, card.title);
        }
        case 'cash': {
          next = updatePlayer(next, player.id, (p) => ({ ...p, cash: p.cash + effect.delta }));
          if (player.cash + effect.delta < 0) {
            next = {
              ...next,
              pendingPrompt: {
                type: 'liquidation_required',
                playerId: player.id,
                amountOwed: -(player.cash + effect.delta),
                creditorId: 'bank',
                reason: `Shortfall after "${card.title}"`,
              },
            };
          }
          return appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" (${effect.delta >= 0 ? '+' : '-'}£${Math.abs(effect.delta)}).`,
            effect.delta,
          );
        }
        case 'fromEachPlayer': {
          let collected = 0;
          next = {
            ...next,
            players: next.players.map((p) => {
              if (p.id === player.id || p.bankrupt) return p;
              collected += effect.amount;
              return { ...p, cash: p.cash - effect.amount };
            }),
          };
          next = updatePlayer(next, player.id, (p) => ({ ...p, cash: p.cash + collected }));
          return appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" (+£${collected} from opponents).`,
            collected,
          );
        }
        case 'toEachPlayer': {
          let paid = 0;
          next = {
            ...next,
            players: next.players.map((p) => {
              if (p.id === player.id || p.bankrupt) return p;
              paid += effect.amount;
              return { ...p, cash: p.cash + effect.amount };
            }),
          };
          next = updatePlayer(next, player.id, (p) => ({ ...p, cash: p.cash - paid }));
          if (player.cash - paid < 0) {
            next = {
              ...next,
              pendingPrompt: {
                type: 'liquidation_required',
                playerId: player.id,
                amountOwed: paid - player.cash,
                creditorId: 'bank',
                reason: `Shortfall after "${card.title}" (-£${paid})`,
              },
            };
          }
          return appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" (-£${paid} total to opponents).`,
            -paid,
          );
        }
        case 'repairs': {
          const { houses, hotels } = getPlayerBuildingCounts(next, player.id);
          const bill = houses * effect.perHouse + hotels * effect.perHotel;
          next = updatePlayer(next, player.id, (p) => ({ ...p, cash: p.cash - bill }));
          if (player.cash - bill < 0) {
            next = {
              ...next,
              pendingPrompt: {
                type: 'liquidation_required',
                playerId: player.id,
                amountOwed: bill - player.cash,
                creditorId: 'bank',
                reason: `Shortfall after "${card.title}" (£${bill})`,
              },
            };
          }
          return appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" — paid £${bill} (${houses}×£${effect.perHouse} + ${hotels}×£${effect.perHotel}).`,
            -bill,
          );
        }
        case 'moveTo': {
          const oldPos = player.position;
          const passedGo =
            effect.collectGoIfPassing &&
            (effect.spaceId === 0 || (oldPos !== null && effect.spaceId < oldPos));
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            position: effect.spaceId,
            positionKnown: true,
            cash: passedGo ? p.cash + GO_SALARY : p.cash,
          }));
          next = appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" → ${getSpace(effect.spaceId).name}${passedGo ? ` (+£${GO_SALARY} GO)` : ''}.`,
            passedGo ? GO_SALARY : undefined,
          );
          return resolveLanding(next, player.id, effect.spaceId, state.lastDice?.total ?? 7);
        }
        case 'moveRelative': {
          const basePos = player.position ?? (state.pendingPrompt?.type === 'draw_card' ? state.pendingPrompt.spaceId : 36);
          const dest = ((basePos + effect.delta) % 40 + 40) % 40;
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            position: dest,
            positionKnown: true,
          }));
          next = appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" → ${getSpace(dest).name}.`,
          );
          // From Chance sq 36 -> chains straight to Community Chest sq 33!
          return resolveLanding(next, player.id, dest, state.lastDice?.total ?? 7);
        }
        case 'nearestStation2x': {
          const basePos = player.position ?? (state.pendingPrompt?.type === 'draw_card' ? state.pendingPrompt.spaceId : 7);
          const dest = getNearestStation(basePos);
          const passedGo = dest < basePos;
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            position: dest,
            positionKnown: true,
            cash: passedGo ? p.cash + GO_SALARY : p.cash,
          }));
          next = appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" → ${getSpace(dest).name}${passedGo ? ` (+£${GO_SALARY} GO)` : ''}.`,
            passedGo ? GO_SALARY : undefined,
          );
          return resolveLanding(next, player.id, dest, state.lastDice?.total ?? 7, {
            chanceStation2x: true,
          });
        }
        case 'nearestUtility10x': {
          const basePos = player.position ?? (state.pendingPrompt?.type === 'draw_card' ? state.pendingPrompt.spaceId : 7);
          const dest = getNearestUtility(basePos);
          const passedGo = dest < basePos;
          const freshRoll = action.utilityDiceRoll ?? state.lastDice?.total ?? 7;
          next = updatePlayer(next, player.id, (p) => ({
            ...p,
            position: dest,
            positionKnown: true,
            cash: passedGo ? p.cash + GO_SALARY : p.cash,
          }));
          next = appendHistory(
            next,
            'DRAW_CARD',
            player.id,
            `${player.name} drew "${card.title}" → ${getSpace(dest).name}${passedGo ? ` (+£${GO_SALARY} GO)` : ''}.`,
            passedGo ? GO_SALARY : undefined,
          );
          return resolveLanding(next, player.id, dest, freshRoll, {
            chanceUtility10x: true,
          });
        }
      }
    }

    case 'SKIP_CARD': {
      return appendHistory(
        { ...state, pendingPrompt: null },
        'SKIP_CARD',
        state.players[state.currentPlayerIndex]?.id ?? null,
        `Skipped ${action.deck === 'chance' ? 'Chance' : 'Community Chest'} card.`,
      );
    }

    case 'BUILD_HOUSE': {
      const check = canBuildHouse(state, action.playerId, action.spaceId);
      if (!check.allowed) return state;
      const player = getPlayer(state, action.playerId)!;
      const space = getSpace(action.spaceId);
      const current = state.ownership[space.id];
      const nextLevel = (current.houses + 1) as 1 | 2 | 3 | 4 | 5;

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash - check.cost }));
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ...current, houses: nextLevel },
        },
      };
      return appendHistory(
        next,
        'BUILD_HOUSE',
        player.id,
        `${player.name} built ${nextLevel === 5 ? 'a Hotel' : `house #${nextLevel}`} on ${space.name} (-£${check.cost}).`,
        -check.cost,
      );
    }

    case 'SELL_HOUSE': {
      const sellCount = action.sellCount ?? 1;
      const check = canSellHouse(state, action.playerId, action.spaceId, sellCount);
      if (!check.allowed) return state;
      const player = getPlayer(state, action.playerId)!;
      const space = getSpace(action.spaceId);
      const current = state.ownership[space.id];

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash + check.refund }));
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ...current, houses: check.targetLevel as 0 | 1 | 2 | 3 | 4 | 5 },
        },
      };
      return appendHistory(
        next,
        'SELL_HOUSE',
        player.id,
        `${player.name} sold ${sellCount === 1 && current.houses === 5 ? 'hotel' : `${sellCount} building level${sellCount === 1 ? '' : 's'}`} on ${space.name} (+£${check.refund}).`,
        check.refund,
      );
    }

    case 'MORTGAGE': {
      const check = canMortgage(state, action.playerId, action.spaceId);
      if (!check.allowed) return state;
      const player = getPlayer(state, action.playerId)!;
      const space = getSpace(action.spaceId);
      const current = state.ownership[space.id];

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash + check.value }));
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ...current, mortgaged: true },
        },
      };
      return appendHistory(
        next,
        'MORTGAGE',
        player.id,
        `${player.name} mortgaged ${space.name} (+£${check.value}).`,
        check.value,
      );
    }

    case 'UNMORTGAGE': {
      const check = canUnmortgage(state, action.playerId, action.spaceId);
      if (!check.allowed) return state;
      const player = getPlayer(state, action.playerId)!;
      const space = getSpace(action.spaceId);
      const current = state.ownership[space.id];

      let next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash - check.cost }));
      next = {
        ...next,
        ownership: {
          ...next.ownership,
          [space.id]: { ...current, mortgaged: false },
        },
      };
      return appendHistory(
        next,
        'UNMORTGAGE',
        player.id,
        `${player.name} unmortgaged ${space.name} (-£${check.cost}, incl. 10% fee).`,
        -check.cost,
      );
    }

    case 'ADJUST_CASH': {
      const player = getPlayer(state, action.playerId);
      if (!player) return state;
      const delta = Math.round(action.delta);
      const next = updatePlayer(state, player.id, (p) => ({ ...p, cash: p.cash + delta }));
      return appendHistory(
        next,
        'ADJUST_CASH',
        player.id,
        `${player.name} ${delta >= 0 ? '+' : '-'}£${Math.abs(delta)} (${action.reason}).`,
        delta,
      );
    }

    case 'TRANSFER_CASH': {
      const amount = Math.max(0, Math.round(action.amount));
      if (amount === 0 || action.fromId === action.toId) return state;
      const from = action.fromId === 'bank' ? null : getPlayer(state, action.fromId);
      const to = action.toId === 'bank' ? null : getPlayer(state, action.toId);
      if ((action.fromId !== 'bank' && !from) || (action.toId !== 'bank' && !to)) return state;
      let next = state;
      if (from) next = updatePlayer(next, from.id, (p) => ({ ...p, cash: p.cash - amount }));
      if (to) next = updatePlayer(next, to.id, (p) => ({ ...p, cash: p.cash + amount }));
      const fromName = from?.name ?? 'Bank';
      const toName = to?.name ?? 'Bank';
      return appendHistory(
        next,
        'TRANSFER_CASH',
        from?.id ?? to?.id ?? null,
        `${fromName} paid ${toName} £${amount}${action.reason ? ` (${action.reason})` : ''}.`,
        from ? -amount : amount,
      );
    }

    case 'DISMISS_SUGGESTION': {
      const existing = state.dismissedSuggestions ?? [];
      if (existing.includes(action.key)) return state;
      return { ...state, dismissedSuggestions: [...existing, action.key].slice(-200) };
    }

    case 'JAIL_PAY': {
      const player = getPlayer(state, action.playerId);
      if (!player || !player.inJail || player.cash < JAIL_FINE) return state;
      const early = player.inJailTurns < 2;
      const next = updatePlayer(state, player.id, (p) => {
        const updated = {
          ...p,
          cash: p.cash - JAIL_FINE,
          inJail: false,
          inJailTurns: 0 as const,
          doublesStreak: 0,
        };
        if (early) {
          return recordPsychEvent(
            updated,
            { kind: 'paid_jail_early', delta: -JAIL_FINE, note: 'Paid £50 early to exit Jail' },
            state.turn,
          );
        }
        return updated;
      });
      return appendHistory(
        { ...next, pendingPrompt: null },
        'JAIL_PAY',
        player.id,
        `${player.name} paid £${JAIL_FINE} to leave Jail.`,
        -JAIL_FINE,
      );
    }

    case 'JAIL_USE_GOOJF': {
      const player = getPlayer(state, action.playerId);
      if (!player || !player.inJail || player.goojfCards <= 0) return state;
      let next = returnGoojfToDeck(state, player.id, action.deck);
      next = updatePlayer(next, player.id, (p) => ({
        ...p,
        goojfCards: Math.max(0, p.goojfCards - 1),
        inJail: false,
        inJailTurns: 0,
        doublesStreak: 0,
      }));
      return appendHistory(
        { ...next, pendingPrompt: null },
        'JAIL_USE_GOOJF',
        player.id,
        `${player.name} used Get Out of Jail Free (returned to deck).`,
      );
    }

    case 'JAIL_ROLL_FAIL': {
      const player = getPlayer(state, action.playerId);
      if (!player || !player.inJail) return state;
      const nextTurn = Math.min(3, player.inJailTurns + 1) as 1 | 2 | 3;
      if (nextTurn >= 3) {
        const next = updatePlayer(state, player.id, (p) => ({
          ...p,
          cash: p.cash - JAIL_FINE,
          inJail: false,
          inJailTurns: 0,
          doublesStreak: 0,
        }));
        return appendHistory(
          { ...next, pendingPrompt: null },
          'JAIL_ROLL_FAIL',
          player.id,
          `${player.name} missed doubles on Jail turn 3 — paid £${JAIL_FINE} and moves out.`,
          -JAIL_FINE,
        );
      }
      const next = updatePlayer(state, player.id, (p) =>
        recordPsychEvent(
          { ...p, inJailTurns: nextTurn },
          { kind: 'stayed_in_jail', note: `Stayed in Jail (turn ${nextTurn}/3)` },
          state.turn,
        ),
      );
      return appendHistory(
        { ...next, pendingPrompt: null },
        'JAIL_ROLL_FAIL',
        player.id,
        `${player.name} stays in Jail (${nextTurn}/3).`,
      );
    }

    case 'EXECUTE_TRADE': {
      const { proposal } = action;
      const from = getPlayer(state, proposal.fromPlayerId);
      const to = getPlayer(state, proposal.toPlayerId);
      if (!from || !to || from.bankrupt || to.bankrupt || from.id === to.id) return state;

      // Verify ownership and official UK rule: no buildings allowed on colour sets involved
      const allPropIds = [...proposal.offering.propertyIds, ...proposal.requesting.propertyIds];
      for (const spaceId of allPropIds) {
        const space = getSpace(spaceId);
        if (space.group && isColourGroup(space.group) && groupHasBuildings(state, space.group)) {
          return state;
        }
      }

      const ownershipCopy: Record<number, PropertyOwnership> = { ...state.ownership };
      const fromCashDelta = { value: proposal.requesting.cash - proposal.offering.cash };
      const toCashDelta = { value: proposal.offering.cash - proposal.requesting.cash };

      for (const spaceId of proposal.offering.propertyIds) {
        if (ownershipCopy[spaceId]?.ownerId !== from.id) continue;
        transferPropertyOwnership(
          ownershipCopy,
          spaceId,
          to.id,
          proposal.mortgagedChoices?.[spaceId],
          toCashDelta,
        );
      }
      for (const spaceId of proposal.requesting.propertyIds) {
        if (ownershipCopy[spaceId]?.ownerId !== to.id) continue;
        transferPropertyOwnership(
          ownershipCopy,
          spaceId,
          from.id,
          proposal.mortgagedChoices?.[spaceId],
          fromCashDelta,
        );
      }

      // Swap GOOJF cards (keeping deck.goojfHeldBy accurate and avoiding negative/bounce counts)
      const nextDecks = {
        chance: { ...state.decks.chance },
        community_chest: { ...state.decks.community_chest },
      };
      const maxGiveGoojf = Math.max(0, Math.min(proposal.offering.goojfCards, from.goojfCards));
      let actualGiven = 0;
      for (const kind of ['chance', 'community_chest'] as const) {
        if (actualGiven < maxGiveGoojf && state.decks[kind].goojfHeldBy === from.id) {
          nextDecks[kind].goojfHeldBy = to.id;
          actualGiven += 1;
        }
      }
      const maxTakeGoojf = Math.max(0, Math.min(proposal.requesting.goojfCards, to.goojfCards));
      let actualTaken = 0;
      for (const kind of ['chance', 'community_chest'] as const) {
        if (actualTaken < maxTakeGoojf && state.decks[kind].goojfHeldBy === to.id) {
          nextDecks[kind].goojfHeldBy = from.id;
          actualTaken += 1;
        }
      }

      let next: GameState = {
        ...state,
        ownership: ownershipCopy,
        decks: nextDecks,
        pendingPrompt: null,
      };
      next = updatePlayer(next, from.id, (p) => ({
        ...p,
        cash: p.cash + fromCashDelta.value,
        goojfCards: p.goojfCards - actualGiven + actualTaken,
      }));
      next = updatePlayer(next, to.id, (p) =>
        recordPsychEvent(
          {
            ...p,
            cash: p.cash + toCashDelta.value,
            goojfCards: p.goojfCards + actualGiven - actualTaken,
            psychology: {
              ...p.psychology,
              acceptedTrades: p.psychology.acceptedTrades + 1,
            },
          },
          { kind: 'accepted_trade', note: `Accepted trade with ${from.name}` },
          state.turn,
          -0.05,
        ),
      );

      return appendHistory(
        next,
        'EXECUTE_TRADE',
        from.id,
        `Trade completed between ${from.name} and ${to.name} (${proposal.offering.propertyIds.length} ↔ ${proposal.requesting.propertyIds.length} deeds).`,
      );
    }

    case 'RECORD_TRADE_REJECTED': {
      const to = getPlayer(state, action.toPlayerId);
      if (!to) return state;
      const next = updatePlayer(state, to.id, (p) =>
        recordPsychEvent(
          {
            ...p,
            psychology: {
              ...p.psychology,
              rejectedTrades: p.psychology.rejectedTrades + 1,
              tradeOpenness: Math.max(0.05, p.psychology.tradeOpenness - 0.04),
            },
          },
          { kind: 'rejected_trade', note: action.reason ?? 'Rejected trade offer' },
          state.turn,
          0.12,
        ),
      );
      return appendHistory(
        next,
        'RECORD_TRADE_REJECTED',
        to.id,
        `${to.name} rejected a trade offer.`,
      );
    }

    case 'APPLY_LIQUIDATION': {
      const originalPrompt = state.pendingPrompt;
      let next = state;
      for (const step of action.steps) {
        if (step.kind === 'sell_house') {
          next = applyAction(next, {
            type: 'SELL_HOUSE',
            playerId: action.playerId,
            spaceId: step.spaceId,
            sellCount: step.levelsToSell ?? 1,
          });
        } else if (step.kind === 'mortgage') {
          next = applyAction(next, {
            type: 'MORTGAGE',
            playerId: action.playerId,
            spaceId: step.spaceId,
          });
        }
      }
      // Settle the payment that triggered the liquidation (previously it was silently dropped,
      // leaving the payer with the raised cash and the creditor unpaid).
      next = { ...next, pendingPrompt: originalPrompt };
      if (originalPrompt?.type === 'pay_rent' && originalPrompt.fromPlayerId === action.playerId) {
        return applyAction(next, {
          type: 'PAY_RENT',
          fromPlayerId: originalPrompt.fromPlayerId,
          toPlayerId: originalPrompt.toPlayerId,
          spaceId: originalPrompt.spaceId,
          amount: originalPrompt.amount,
        });
      }
      if (originalPrompt?.type === 'pay_tax' && originalPrompt.playerId === action.playerId) {
        return applyAction(next, {
          type: 'PAY_TAX',
          playerId: originalPrompt.playerId,
          spaceId: originalPrompt.spaceId,
          amount: originalPrompt.amount,
        });
      }
      return next;
    }

    case 'DECLARE_BANKRUPTCY': {
      const debtor = getPlayer(state, action.playerId);
      if (!debtor || debtor.bankrupt) return state;

      const ownershipCopy: Record<number, PropertyOwnership> = { ...state.ownership };
      let next = state;

      if (action.creditorId === 'bank') {
        for (const [idStr, own] of Object.entries(ownershipCopy)) {
          if (own.ownerId === debtor.id) {
            delete ownershipCopy[Number(idStr)];
          }
        }
        next = returnGoojfToDeck(next, debtor.id);
        next = returnGoojfToDeck(next, debtor.id);
        next = { ...next, ownership: ownershipCopy, pendingPrompt: null };
        next = updatePlayer(next, debtor.id, (p) => ({
          ...p,
          cash: 0,
          goojfCards: 0,
          bankrupt: true,
        }));
      } else {
        const creditor = getPlayer(next, action.creditorId);
        if (!creditor) return state;
        // Debtor cash may be negative: the creditor was already credited the full debt when it
        // was logged, so netting it here leaves them with exactly debtor's assets (official rule).
        const creditorDelta = { value: debtor.cash };

        for (const [idStr, own] of Object.entries(ownershipCopy)) {
          if (own.ownerId !== debtor.id) continue;
          const spaceId = Number(idStr);
          // Official rule: buildings must already be liquidated, zero out just in case
          ownershipCopy[spaceId] = { ...own, houses: 0 };
          transferPropertyOwnership(
            ownershipCopy,
            spaceId,
            creditor.id,
            action.mortgagedChoices?.[spaceId],
            creditorDelta,
          );
        }

        // Transfer held GOOJF cards to creditor
        const nextDecks = {
          chance: { ...next.decks.chance },
          community_chest: { ...next.decks.community_chest },
        };
        if (nextDecks.chance.goojfHeldBy === debtor.id) nextDecks.chance.goojfHeldBy = creditor.id;
        if (nextDecks.community_chest.goojfHeldBy === debtor.id) {
          nextDecks.community_chest.goojfHeldBy = creditor.id;
        }

        next = { ...next, ownership: ownershipCopy, decks: nextDecks, pendingPrompt: null };
        next = updatePlayer(next, creditor.id, (p) => ({
          ...p,
          cash: p.cash + creditorDelta.value,
          goojfCards: p.goojfCards + debtor.goojfCards,
        }));
        next = updatePlayer(next, debtor.id, (p) => ({
          ...p,
          cash: 0,
          goojfCards: 0,
          bankrupt: true,
        }));
      }

      return appendHistory(
        next,
        'DECLARE_BANKRUPTCY',
        debtor.id,
        `${debtor.name} declared bankruptcy to ${action.creditorId === 'bank' ? 'the Bank' : (getPlayer(state, action.creditorId)?.name ?? 'creditor')}.`,
      );
    }

    case 'NEXT_TURN': {
      const nextIdx = nextActivePlayerIndex(state, action.nextPlayerId);
      const isManualJump = Boolean(action.nextPlayerId);
      const nextTurn =
        !isManualJump && nextIdx <= state.currentPlayerIndex ? state.turn + 1 : state.turn;
      const nextPlayer = state.players[nextIdx];
      const prevPlayer = state.players[state.currentPlayerIndex];
      const playerChanged = Boolean(prevPlayer && nextPlayer && prevPlayer.id !== nextPlayer.id);
      let next: GameState = {
        ...state,
        currentPlayerIndex: nextIdx,
        turn: nextTurn,
        lastDice: playerChanged ? null : state.lastDice,
        pendingPrompt:
          nextPlayer && nextPlayer.inJail && !nextPlayer.bankrupt
            ? {
                type: 'jail_decision',
                playerId: nextPlayer.id,
                turnNumber: Math.min(3, nextPlayer.inJailTurns + 1) as 1 | 2 | 3,
              }
            : null,
      };
      // Reset previous player's doubles streak
      if (playerChanged && prevPlayer && prevPlayer.doublesStreak > 0) {
        next = updatePlayer(next, prevPlayer.id, (p) => ({ ...p, doublesStreak: 0 }));
      }
      return next;
    }

    case 'SET_PLAYER_ARCHETYPE': {
      const player = getPlayer(state, action.playerId);
      if (!player) return state;
      const fresh = defaultPsychologyForArchetype(action.archetype);
      const next = updatePlayer(state, player.id, (p) => ({
        ...p,
        archetype: action.archetype,
        psychology: {
          ...fresh,
          currentTilt: p.psychology.currentTilt,
          rejectedTrades: p.psychology.rejectedTrades,
          acceptedTrades: p.psychology.acceptedTrades,
          auctionOverbidTotal: p.psychology.auctionOverbidTotal,
          auctionsWon: p.psychology.auctionsWon,
          events: p.psychology.events,
        },
      }));
      return appendHistory(
        next,
        'SET_PLAYER_ARCHETYPE',
        player.id,
        `${player.name} archetype set to ${action.archetype}.`,
      );
    }

    case 'SET_FRICTION_MODE':
      return { ...state, frictionMode: action.mode };

    case 'SET_PLAY_STYLE':
      return { ...state, playStyle: action.style };

    case 'UPDATE_WIN_HISTORY': {
      const existingIdx = state.winHistory.findIndex((h) => h.turn === state.turn);
      const nextHistory = [...state.winHistory];
      if (existingIdx >= 0) {
        nextHistory[existingIdx] = { turn: state.turn, stats: action.stats };
      } else {
        nextHistory.push({ turn: state.turn, stats: action.stats });
      }
      return { ...state, winHistory: nextHistory.slice(-80) };
    }

    case 'RESET_GAME': {
      const configs: InitialPlayerConfig[] =
        action.players ??
        state.players.map((p) => ({
          id: p.id,
          name: p.name,
          token: p.token,
          colour: p.colour,
          isUser: p.isUser,
          archetype: p.archetype,
        }));
      return createInitialState(configs, state.frictionMode, state.playStyle);
    }
  }
}

// ─── Undo / Redo Stack Helpers ───────────────────────────────────────────────

export function createHistoryStack(initial: GameState): HistoryStack {
  return { past: [], present: initial, future: [] };
}

export function pushHistory(stack: HistoryStack, nextState: GameState, maxEntries = 50): HistoryStack {
  const past = [...stack.past, stack.present];
  return {
    past: past.length > maxEntries ? past.slice(past.length - maxEntries) : past,
    present: nextState,
    future: [],
  };
}

export function undoState(stack: HistoryStack): HistoryStack {
  if (stack.past.length === 0) return stack;
  const previous = stack.past[stack.past.length - 1];
  return {
    past: stack.past.slice(0, -1),
    present: previous,
    future: [stack.present, ...stack.future],
  };
}

export function redoState(stack: HistoryStack): HistoryStack {
  if (stack.future.length === 0) return stack;
  const next = stack.future[0];
  return {
    past: [...stack.past, stack.present],
    present: next,
    future: stack.future.slice(1),
  };
}

// ─── LocalStorage Persistence Helpers ────────────────────────────────────────

export function saveStateToStorage(state: GameState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing errors cleanly
  }
}

export function loadStateFromStorage(): GameState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GameState;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.players) || !parsed.ownership) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearStoredState(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

// ─── Invariant Validator (for tests & sanity checks) ─────────────────────────

export function validateInvariants(state: GameState): string[] {
  const errors: string[] = [];

  // 1. Bank house & hotel counts
  const supply = bankSupply(state);
  if (supply.housesInUse > BANK_TOTAL_HOUSES) {
    errors.push(`Houses in use (${supply.housesInUse}) exceed bank limit (${BANK_TOTAL_HOUSES}).`);
  }
  if (supply.hotelsInUse > BANK_TOTAL_HOTELS) {
    errors.push(`Hotels in use (${supply.hotelsInUse}) exceed bank limit (${BANK_TOTAL_HOTELS}).`);
  }

  // 2. Colour-group building invariants (no mortgaged buildings, even building, full group ownership)
  for (const group of COLOUR_GROUPS) {
    const ids = GROUP_SPACES[group];
    const levels = ids.map((id) => state.ownership[id]?.houses ?? 0);
    const hasBuildings = levels.some((l) => l > 0);
    if (!hasBuildings) continue;

    const owners = new Set<string | undefined>(ids.map((id) => state.ownership[id]?.ownerId));
    if (owners.size !== 1 || owners.has(undefined)) {
      errors.push(`Colour group "${group}" has buildings without a single full owner.`);
    }
    if (groupHasMortgage(state, group)) {
      errors.push(`Colour group "${group}" has buildings while a property in the group is mortgaged.`);
    }
    const maxL = Math.max(...levels);
    const minL = Math.min(...levels);
    if (maxL - minL > 1) {
      errors.push(`Colour group "${group}" violates even-building rule (levels: ${levels.join(', ')}).`);
    }
  }

  // 3. Ownership integrity
  for (const [idStr, own] of Object.entries(state.ownership)) {
    const id = Number(idStr);
    const space = UK_BOARD[id];
    if (!space || !isOwnableSpace(space)) {
      errors.push(`Ownership recorded for non-ownable space ${id}.`);
    }
    if (!state.players.some((p) => p.id === own.ownerId)) {
      errors.push(`Space ${id} owned by unknown player "${own.ownerId}".`);
    }
    if (own.houses < 0 || own.houses > 5) {
      errors.push(`Space ${id} has invalid building count ${own.houses}.`);
    }
    if (own.houses > 0 && own.mortgaged) {
      errors.push(`Space ${id} is mortgaged while having ${own.houses} buildings.`);
    }
  }

  // 4. Deck integrity (16 cards total each, held GOOJF outside deck)
  for (const kind of ['chance', 'community_chest'] as const) {
    const deck = state.decks[kind];
    const heldCount = deck.goojfHeldBy ? 1 : 0;
    const total = deck.remaining.length + deck.discard.length + heldCount;
    if (total !== 16) {
      errors.push(`Deck "${kind}" has ${total} cards (expected 16 including held GOOJF).`);
    }
    const unique = new Set([...deck.remaining, ...deck.discard]);
    if (deck.goojfHeldBy && unique.has(getGoojfCardId(kind))) {
      errors.push(`Deck "${kind}" GOOJF is both held by player and inside deck.`);
    }
  }

  // 5. Player position bounds
  for (const player of state.players) {
    if (player.position !== null && (player.position < 0 || player.position > 39)) {
      errors.push(`Player "${player.name}" has out-of-range position ${player.position}.`);
    }
    if (player.goojfCards < 0 || player.goojfCards > 2) {
      errors.push(`Player "${player.name}" has invalid GOOJF card count ${player.goojfCards}.`);
    }
  }

  return errors;
}

export function getMonopoliesForPlayer(state: GameState, playerId: string): ColourGroup[] {
  return COLOUR_GROUPS.filter((g) => ownsFullGroup(state, playerId, g));
}
