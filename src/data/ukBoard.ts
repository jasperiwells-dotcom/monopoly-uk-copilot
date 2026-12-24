import type { BoardSpace, ColourGroup, PropertyGroup } from '../types/game.ts';

export const BANK_TOTAL_HOUSES = 32;
export const BANK_TOTAL_HOTELS = 12;
export const GO_SALARY = 200;
export const JAIL_FINE = 50;
export const JAIL_SPACE_ID = 10;
export const GO_TO_JAIL_SPACE_ID = 30;
export const INCOME_TAX_SPACE_ID = 4;
export const SUPER_TAX_SPACE_ID = 38;
export const FREE_PARKING_SPACE_ID = 20;

export const STATION_SPACE_IDS = [5, 15, 25, 35] as const;
export const UTILITY_SPACE_IDS = [12, 28] as const;
export const CHANCE_SPACE_IDS = [7, 22, 36] as const;
export const COMMUNITY_CHEST_SPACE_IDS = [2, 17, 33] as const;

export const COLOUR_GROUPS: readonly ColourGroup[] = [
  'brown',
  'light_blue',
  'pink',
  'orange',
  'red',
  'yellow',
  'green',
  'dark_blue',
] as const;

export const GROUP_COLOURS: Record<PropertyGroup, string> = {
  brown: '#8B4513',
  light_blue: '#6BB8E5',
  pink: '#D84B8E',
  orange: '#F07F22',
  red: '#D92D2D',
  yellow: '#F2C922',
  green: '#1D8A4E',
  dark_blue: '#1E4699',
  station: '#2C2E33',
  utility: '#5F716B',
};

export const GROUP_LABELS: Record<PropertyGroup, string> = {
  brown: 'Brown',
  light_blue: 'Light Blue',
  pink: 'Pink',
  orange: 'Orange',
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  dark_blue: 'Dark Blue',
  station: 'Stations',
  utility: 'Utilities',
};

const STATION_RENTS = [25, 50, 100, 200] as const;

/**
 * Official British (London) Classic Monopoly board (40 spaces, 0–39).
 * All monetary values are GBP (£). Zero house rules.
 *
 * Piccadilly base rent uses the modern official Hasbro UK edition (£24,
 * corrected from the historical £22 misprint found in older Waddingtons sets).
 */
export const UK_BOARD: readonly BoardSpace[] = [
  {
    id: 0,
    name: 'GO',
    shortName: 'GO',
    kind: 'go',
  },
  {
    id: 1,
    name: 'Old Kent Road',
    shortName: 'Old Kent',
    kind: 'property',
    group: 'brown',
    colourHex: GROUP_COLOURS.brown,
    price: 60,
    houseCost: 50,
    mortgage: 30,
    rents: [2, 10, 30, 90, 160, 250],
  },
  {
    id: 2,
    name: 'Community Chest',
    shortName: 'Chest',
    kind: 'community_chest',
  },
  {
    id: 3,
    name: 'Whitechapel Road',
    shortName: 'Whitechapel',
    kind: 'property',
    group: 'brown',
    colourHex: GROUP_COLOURS.brown,
    price: 60,
    houseCost: 50,
    mortgage: 30,
    rents: [4, 20, 60, 180, 320, 450],
  },
  {
    id: 4,
    name: 'Income Tax',
    shortName: 'Income Tax',
    kind: 'tax',
    taxAmount: 200,
  },
  {
    id: 5,
    name: "King's Cross Station",
    shortName: "King's Cross",
    kind: 'station',
    group: 'station',
    colourHex: GROUP_COLOURS.station,
    price: 200,
    mortgage: 100,
    stationRents: STATION_RENTS,
  },
  {
    id: 6,
    name: 'The Angel, Islington',
    shortName: 'Angel',
    kind: 'property',
    group: 'light_blue',
    colourHex: GROUP_COLOURS.light_blue,
    price: 100,
    houseCost: 50,
    mortgage: 50,
    rents: [6, 30, 90, 270, 400, 550],
  },
  {
    id: 7,
    name: 'Chance',
    shortName: 'Chance',
    kind: 'chance',
  },
  {
    id: 8,
    name: 'Euston Road',
    shortName: 'Euston Rd',
    kind: 'property',
    group: 'light_blue',
    colourHex: GROUP_COLOURS.light_blue,
    price: 100,
    houseCost: 50,
    mortgage: 50,
    rents: [6, 30, 90, 270, 400, 550],
  },
  {
    id: 9,
    name: 'Pentonville Road',
    shortName: 'Pentonville',
    kind: 'property',
    group: 'light_blue',
    colourHex: GROUP_COLOURS.light_blue,
    price: 120,
    houseCost: 50,
    mortgage: 60,
    rents: [8, 40, 100, 300, 450, 600],
  },
  {
    id: 10,
    name: 'Jail / Just Visiting',
    shortName: 'Jail',
    kind: 'jail',
  },
  {
    id: 11,
    name: 'Pall Mall',
    shortName: 'Pall Mall',
    kind: 'property',
    group: 'pink',
    colourHex: GROUP_COLOURS.pink,
    price: 140,
    houseCost: 100,
    mortgage: 70,
    rents: [10, 50, 150, 450, 625, 750],
  },
  {
    id: 12,
    name: 'Electric Company',
    shortName: 'Electric Co',
    kind: 'utility',
    group: 'utility',
    colourHex: GROUP_COLOURS.utility,
    price: 150,
    mortgage: 75,
  },
  {
    id: 13,
    name: 'Whitehall',
    shortName: 'Whitehall',
    kind: 'property',
    group: 'pink',
    colourHex: GROUP_COLOURS.pink,
    price: 140,
    houseCost: 100,
    mortgage: 70,
    rents: [10, 50, 150, 450, 625, 750],
  },
  {
    id: 14,
    name: 'Northumberland Avenue',
    shortName: "N'umberland",
    kind: 'property',
    group: 'pink',
    colourHex: GROUP_COLOURS.pink,
    price: 160,
    houseCost: 100,
    mortgage: 80,
    rents: [12, 60, 180, 500, 700, 900],
  },
  {
    id: 15,
    name: 'Marylebone Station',
    shortName: 'Marylebone',
    kind: 'station',
    group: 'station',
    colourHex: GROUP_COLOURS.station,
    price: 200,
    mortgage: 100,
    stationRents: STATION_RENTS,
  },
  {
    id: 16,
    name: 'Bow Street',
    shortName: 'Bow St',
    kind: 'property',
    group: 'orange',
    colourHex: GROUP_COLOURS.orange,
    price: 180,
    houseCost: 100,
    mortgage: 90,
    rents: [14, 70, 200, 550, 750, 950],
  },
  {
    id: 17,
    name: 'Community Chest',
    shortName: 'Chest',
    kind: 'community_chest',
  },
  {
    id: 18,
    name: 'Marlborough Street',
    shortName: 'Marlborough',
    kind: 'property',
    group: 'orange',
    colourHex: GROUP_COLOURS.orange,
    price: 180,
    houseCost: 100,
    mortgage: 90,
    rents: [14, 70, 200, 550, 750, 950],
  },
  {
    id: 19,
    name: 'Vine Street',
    shortName: 'Vine St',
    kind: 'property',
    group: 'orange',
    colourHex: GROUP_COLOURS.orange,
    price: 200,
    houseCost: 100,
    mortgage: 100,
    rents: [16, 80, 220, 600, 800, 1000],
  },
  {
    id: 20,
    name: 'Free Parking',
    shortName: 'Free Park',
    kind: 'free_parking',
  },
  {
    id: 21,
    name: 'Strand',
    shortName: 'Strand',
    kind: 'property',
    group: 'red',
    colourHex: GROUP_COLOURS.red,
    price: 220,
    houseCost: 150,
    mortgage: 110,
    rents: [18, 90, 250, 700, 875, 1050],
  },
  {
    id: 22,
    name: 'Chance',
    shortName: 'Chance',
    kind: 'chance',
  },
  {
    id: 23,
    name: 'Fleet Street',
    shortName: 'Fleet St',
    kind: 'property',
    group: 'red',
    colourHex: GROUP_COLOURS.red,
    price: 220,
    houseCost: 150,
    mortgage: 110,
    rents: [18, 90, 250, 700, 875, 1050],
  },
  {
    id: 24,
    name: 'Trafalgar Square',
    shortName: 'Trafalgar',
    kind: 'property',
    group: 'red',
    colourHex: GROUP_COLOURS.red,
    price: 240,
    houseCost: 150,
    mortgage: 120,
    rents: [20, 100, 300, 750, 925, 1100],
  },
  {
    id: 25,
    name: 'Fenchurch St. Station',
    shortName: 'Fenchurch',
    kind: 'station',
    group: 'station',
    colourHex: GROUP_COLOURS.station,
    price: 200,
    mortgage: 100,
    stationRents: STATION_RENTS,
  },
  {
    id: 26,
    name: 'Leicester Square',
    shortName: 'Leicester Sq',
    kind: 'property',
    group: 'yellow',
    colourHex: GROUP_COLOURS.yellow,
    price: 260,
    houseCost: 150,
    mortgage: 130,
    rents: [22, 110, 330, 800, 975, 1150],
  },
  {
    id: 27,
    name: 'Coventry Street',
    shortName: 'Coventry St',
    kind: 'property',
    group: 'yellow',
    colourHex: GROUP_COLOURS.yellow,
    price: 260,
    houseCost: 150,
    mortgage: 130,
    rents: [22, 110, 330, 800, 975, 1150],
  },
  {
    id: 28,
    name: 'Water Works',
    shortName: 'Water Works',
    kind: 'utility',
    group: 'utility',
    colourHex: GROUP_COLOURS.utility,
    price: 150,
    mortgage: 75,
  },
  {
    id: 29,
    name: 'Piccadilly',
    shortName: 'Piccadilly',
    kind: 'property',
    group: 'yellow',
    colourHex: GROUP_COLOURS.yellow,
    price: 280,
    houseCost: 150,
    mortgage: 140,
    rents: [24, 120, 360, 850, 1025, 1200],
  },
  {
    id: 30,
    name: 'Go To Jail',
    shortName: 'Go To Jail',
    kind: 'go_to_jail',
  },
  {
    id: 31,
    name: 'Regent Street',
    shortName: 'Regent St',
    kind: 'property',
    group: 'green',
    colourHex: GROUP_COLOURS.green,
    price: 300,
    houseCost: 200,
    mortgage: 150,
    rents: [26, 130, 390, 900, 1100, 1275],
  },
  {
    id: 32,
    name: 'Oxford Street',
    shortName: 'Oxford St',
    kind: 'property',
    group: 'green',
    colourHex: GROUP_COLOURS.green,
    price: 300,
    houseCost: 200,
    mortgage: 150,
    rents: [26, 130, 390, 900, 1100, 1275],
  },
  {
    id: 33,
    name: 'Community Chest',
    shortName: 'Chest',
    kind: 'community_chest',
  },
  {
    id: 34,
    name: 'Bond Street',
    shortName: 'Bond St',
    kind: 'property',
    group: 'green',
    colourHex: GROUP_COLOURS.green,
    price: 320,
    houseCost: 200,
    mortgage: 160,
    rents: [28, 150, 450, 1000, 1200, 1400],
  },
  {
    id: 35,
    name: 'Liverpool St. Station',
    shortName: 'Liverpool St',
    kind: 'station',
    group: 'station',
    colourHex: GROUP_COLOURS.station,
    price: 200,
    mortgage: 100,
    stationRents: STATION_RENTS,
  },
  {
    id: 36,
    name: 'Chance',
    shortName: 'Chance',
    kind: 'chance',
  },
  {
    id: 37,
    name: 'Park Lane',
    shortName: 'Park Lane',
    kind: 'property',
    group: 'dark_blue',
    colourHex: GROUP_COLOURS.dark_blue,
    price: 350,
    houseCost: 200,
    mortgage: 175,
    rents: [35, 175, 500, 1100, 1300, 1500],
  },
  {
    id: 38,
    name: 'Super Tax',
    shortName: 'Super Tax',
    kind: 'tax',
    taxAmount: 100,
  },
  {
    id: 39,
    name: 'Mayfair',
    shortName: 'Mayfair',
    kind: 'property',
    group: 'dark_blue',
    colourHex: GROUP_COLOURS.dark_blue,
    price: 400,
    houseCost: 200,
    mortgage: 200,
    rents: [50, 200, 600, 1400, 1700, 2000],
  },
];

export const GROUP_SPACES: Record<PropertyGroup, readonly number[]> = {
  brown: [1, 3],
  light_blue: [6, 8, 9],
  pink: [11, 13, 14],
  orange: [16, 18, 19],
  red: [21, 23, 24],
  yellow: [26, 27, 29],
  green: [31, 32, 34],
  dark_blue: [37, 39],
  station: [5, 15, 25, 35],
  utility: [12, 28],
};

export const OWNABLE_SPACES: readonly BoardSpace[] = UK_BOARD.filter(
  (s) => s.kind === 'property' || s.kind === 'station' || s.kind === 'utility',
);

export const COLOUR_PROPERTY_SPACES: readonly BoardSpace[] = UK_BOARD.filter(
  (s) => s.kind === 'property',
);

export function getSpace(spaceId: number): BoardSpace {
  const normalized = ((spaceId % 40) + 40) % 40;
  return UK_BOARD[normalized];
}

export function isOwnableSpace(space: BoardSpace): boolean {
  return space.kind === 'property' || space.kind === 'station' || space.kind === 'utility';
}

export function isColourGroup(group: PropertyGroup | undefined): group is ColourGroup {
  return group !== undefined && group !== 'station' && group !== 'utility';
}

export function getGroupSpaces(group: PropertyGroup): readonly BoardSpace[] {
  return GROUP_SPACES[group].map((id) => UK_BOARD[id]);
}

export function getNearestStation(fromSpaceId: number): number {
  const pos = ((fromSpaceId % 40) + 40) % 40;
  if (pos < 5 || pos >= 35) return 5;
  if (pos < 15) return 15;
  if (pos < 25) return 25;
  return 35;
}

export function getNearestUtility(fromSpaceId: number): number {
  const pos = ((fromSpaceId % 40) + 40) % 40;
  if (pos >= 12 && pos < 28) return 28;
  return 12;
}

export function mortgageValue(space: BoardSpace): number {
  return space.mortgage ?? Math.floor((space.price ?? 0) / 2);
}

/** Official UK rule: mortgage + 10% rounded UP to the nearest £1 (exact integer arithmetic). */
export function unmortgageCost(space: BoardSpace): number {
  const m = mortgageValue(space);
  return m + Math.ceil(m / 10);
}

/** Official UK rule: 10% transfer fee rounded UP when receiving a mortgaged deed and keeping it mortgaged. */
export function mortgageTransferFee(space: BoardSpace): number {
  const m = mortgageValue(space);
  return Math.ceil(m / 10);
}
