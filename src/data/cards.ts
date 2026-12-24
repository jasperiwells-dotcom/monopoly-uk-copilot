import type { CardDeckKind, CardDef } from '../types/game.ts';

/**
 * Exact 16-card official British (UK) Classic Chance deck.
 * Held Get Out of Jail Free cards remain outside the deck (15 cards left).
 */
export const CHANCE_CARDS: readonly CardDef[] = [
  {
    id: 'ch_go',
    deck: 'chance',
    title: 'Advance to GO',
    text: 'Advance to GO. Collect £200.',
    effect: { type: 'moveTo', spaceId: 0, collectGoIfPassing: true },
  },
  {
    id: 'ch_trafalgar',
    deck: 'chance',
    title: 'Trafalgar Square',
    text: 'Advance to Trafalgar Square. If you pass GO, collect £200.',
    effect: { type: 'moveTo', spaceId: 24, collectGoIfPassing: true },
  },
  {
    id: 'ch_mayfair',
    deck: 'chance',
    title: 'Mayfair',
    text: 'Advance to Mayfair.',
    effect: { type: 'moveTo', spaceId: 39, collectGoIfPassing: false },
  },
  {
    id: 'ch_pall_mall',
    deck: 'chance',
    title: 'Pall Mall',
    text: 'Advance to Pall Mall. If you pass GO, collect £200.',
    effect: { type: 'moveTo', spaceId: 11, collectGoIfPassing: true },
  },
  {
    id: 'ch_nearest_station_1',
    deck: 'chance',
    title: 'Nearest Station (×2)',
    text: 'Advance to the nearest Station. If unowned, buy or auction. If owned, pay twice the rental.',
    effect: { type: 'nearestStation2x' },
  },
  {
    id: 'ch_nearest_station_2',
    deck: 'chance',
    title: 'Nearest Station (×2)',
    text: 'Advance to the nearest Station. If unowned, buy or auction. If owned, pay twice the rental.',
    effect: { type: 'nearestStation2x' },
  },
  {
    id: 'ch_nearest_utility',
    deck: 'chance',
    title: 'Nearest Utility (10×)',
    text: 'Advance token to nearest Utility. If unowned, buy or auction. If owned, throw dice and pay owner 10× amount thrown.',
    effect: { type: 'nearestUtility10x' },
  },
  {
    id: 'ch_dividend',
    deck: 'chance',
    title: 'Bank Dividend +£50',
    text: 'Bank pays you dividend of £50.',
    effect: { type: 'cash', delta: 50 },
  },
  {
    id: 'ch_goojf',
    deck: 'chance',
    title: 'Get Out of Jail Free',
    text: 'Get Out of Jail Free. Keep until needed or traded (stays outside deck).',
    effect: { type: 'goojf' },
  },
  {
    id: 'ch_back_3',
    deck: 'chance',
    title: 'Go Back 3 Spaces',
    text: 'Go back 3 spaces. (From square 36, chains into Community Chest 33.)',
    effect: { type: 'moveRelative', delta: -3 },
  },
  {
    id: 'ch_jail',
    deck: 'chance',
    title: 'Go To Jail',
    text: 'Go to Jail. Go directly to Jail, do not pass GO, do not collect £200.',
    effect: { type: 'goToJail' },
  },
  {
    id: 'ch_repairs',
    deck: 'chance',
    title: 'General Repairs',
    text: 'Make general repairs on all your property: £25 per house, £100 per hotel.',
    effect: { type: 'repairs', perHouse: 25, perHotel: 100 },
  },
  {
    id: 'ch_speeding',
    deck: 'chance',
    title: 'Speeding Fine £15',
    text: 'Speeding fine £15.',
    effect: { type: 'cash', delta: -15 },
  },
  {
    id: 'ch_kings_cross',
    deck: 'chance',
    title: "King's Cross Station",
    text: "Take a trip to King's Cross Station. If you pass GO, collect £200.",
    effect: { type: 'moveTo', spaceId: 5, collectGoIfPassing: true },
  },
  {
    id: 'ch_chairman',
    deck: 'chance',
    title: 'Chairman of the Board',
    text: 'You have been elected Chairman of the Board. Pay each player £50.',
    effect: { type: 'toEachPlayer', amount: 50 },
  },
  {
    id: 'ch_building_loan',
    deck: 'chance',
    title: 'Building Loan Matures +£150',
    text: 'Your building loan matures. Collect £150.',
    effect: { type: 'cash', delta: 150 },
  },
];

/**
 * Exact 16-card official British (UK) Classic Community Chest deck.
 * Held Get Out of Jail Free cards remain outside the deck (15 cards left).
 */
export const COMMUNITY_CHEST_CARDS: readonly CardDef[] = [
  {
    id: 'cc_go',
    deck: 'community_chest',
    title: 'Advance to GO',
    text: 'Advance to GO. Collect £200.',
    effect: { type: 'moveTo', spaceId: 0, collectGoIfPassing: true },
  },
  {
    id: 'cc_bank_error',
    deck: 'community_chest',
    title: 'Bank Error +£200',
    text: 'Bank error in your favour. Collect £200.',
    effect: { type: 'cash', delta: 200 },
  },
  {
    id: 'cc_doctor',
    deck: 'community_chest',
    title: "Doctor's Fee £50",
    text: "Doctor's fee. Pay £50.",
    effect: { type: 'cash', delta: -50 },
  },
  {
    id: 'cc_stock',
    deck: 'community_chest',
    title: 'Sale of Stock +£50',
    text: 'From sale of stock you get £50.',
    effect: { type: 'cash', delta: 50 },
  },
  {
    id: 'cc_goojf',
    deck: 'community_chest',
    title: 'Get Out of Jail Free',
    text: 'Get Out of Jail Free. Keep until needed or traded (stays outside deck).',
    effect: { type: 'goojf' },
  },
  {
    id: 'cc_jail',
    deck: 'community_chest',
    title: 'Go To Jail',
    text: 'Go to Jail. Go directly to Jail, do not pass GO, do not collect £200.',
    effect: { type: 'goToJail' },
  },
  {
    id: 'cc_holiday',
    deck: 'community_chest',
    title: 'Holiday Fund +£100',
    text: 'Holiday fund matures. Receive £100.',
    effect: { type: 'cash', delta: 100 },
  },
  {
    id: 'cc_tax_refund',
    deck: 'community_chest',
    title: 'Income Tax Refund +£20',
    text: 'Income tax refund. Collect £20.',
    effect: { type: 'cash', delta: 20 },
  },
  {
    id: 'cc_birthday',
    deck: 'community_chest',
    title: 'Your Birthday',
    text: 'It is your birthday. Collect £10 from every player.',
    effect: { type: 'fromEachPlayer', amount: 10 },
  },
  {
    id: 'cc_life_insurance',
    deck: 'community_chest',
    title: 'Life Insurance +£100',
    text: 'Life insurance matures. Collect £100.',
    effect: { type: 'cash', delta: 100 },
  },
  {
    id: 'cc_hospital',
    deck: 'community_chest',
    title: 'Hospital Fees £100',
    text: 'Pay hospital fees of £100.',
    effect: { type: 'cash', delta: -100 },
  },
  {
    id: 'cc_school',
    deck: 'community_chest',
    title: 'School Fees £50',
    text: 'Pay school fees of £50.',
    effect: { type: 'cash', delta: -50 },
  },
  {
    id: 'cc_consultancy',
    deck: 'community_chest',
    title: 'Consultancy Fee +£25',
    text: 'Receive £25 consultancy fee.',
    effect: { type: 'cash', delta: 25 },
  },
  {
    id: 'cc_repairs',
    deck: 'community_chest',
    title: 'Street Repairs',
    text: 'You are assessed for street repairs: £40 per house, £115 per hotel.',
    effect: { type: 'repairs', perHouse: 40, perHotel: 115 },
  },
  {
    id: 'cc_beauty',
    deck: 'community_chest',
    title: 'Beauty Contest +£10',
    text: 'You have won second prize in a beauty contest. Collect £10.',
    effect: { type: 'cash', delta: 10 },
  },
  {
    id: 'cc_inherit',
    deck: 'community_chest',
    title: 'Inheritance +£100',
    text: 'You inherit £100.',
    effect: { type: 'cash', delta: 100 },
  },
];

export const ALL_CARDS: readonly CardDef[] = [...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS];

export const CARD_BY_ID: Record<string, CardDef> = Object.fromEntries(
  ALL_CARDS.map((card) => [card.id, card]),
);

export function getDeckCards(deck: CardDeckKind): readonly CardDef[] {
  return deck === 'chance' ? CHANCE_CARDS : COMMUNITY_CHEST_CARDS;
}

export function getCardById(cardId: string): CardDef | undefined {
  return CARD_BY_ID[cardId];
}

export function getGoojfCardId(deck: CardDeckKind): string {
  return deck === 'chance' ? 'ch_goojf' : 'cc_goojf';
}
