import { useMemo } from 'react';
import { HelpCircle, Home, Building2, X, MapPin } from 'lucide-react';
import {
  BANK_TOTAL_HOTELS,
  BANK_TOTAL_HOUSES,
  JAIL_SPACE_ID,
  UK_BOARD,
  getSpace,
} from '../data/ukBoard.ts';
import { getPlayerLandingDistribution, getThreatMap } from '../engine/markov.ts';
import { bankSupply, calculateRent } from '../engine/rules.ts';
import type { BoardSpace, GameState, MarkovResult, PlayerState } from '../types/game.ts';

export type HeatmapMode = 'ownership' | 'landing' | 'threat';

export interface BoardMapProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  heatmapMode: HeatmapMode;
  onChangeHeatmapMode: (mode: HeatmapMode) => void;
  teleportPlayerId: string | null;
  onSelectSpace: (spaceId: number) => void;
  onCancelTeleport?: () => void;
}

type Side = 'bottom' | 'left' | 'top' | 'right' | 'corner';

interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
  side: Side;
  cx: number;
  cy: number;
}

const PAD = 8;
const CORNER = 104;
const EDGE_W = 64;
const EDGE_H = 104;
const BAR = 20;

function getCellRect(id: number): CellRect {
  if (id === 0) {
    const x = PAD + CORNER + 9 * EDGE_W;
    const y = PAD + CORNER + 9 * EDGE_W;
    return { x, y, w: CORNER, h: CORNER, side: 'corner', cx: x + CORNER / 2, cy: y + CORNER / 2 };
  }
  if (id >= 1 && id <= 9) {
    const x = PAD + CORNER + (9 - id) * EDGE_W;
    const y = PAD + CORNER + 9 * EDGE_W;
    return { x, y, w: EDGE_W, h: EDGE_H, side: 'bottom', cx: x + EDGE_W / 2, cy: y + EDGE_H / 2 };
  }
  if (id === 10) {
    const x = PAD;
    const y = PAD + CORNER + 9 * EDGE_W;
    return { x, y, w: CORNER, h: CORNER, side: 'corner', cx: x + CORNER / 2, cy: y + CORNER / 2 };
  }
  if (id >= 11 && id <= 19) {
    const idx = id - 11;
    const x = PAD;
    const y = PAD + CORNER + (8 - idx) * EDGE_W;
    return { x, y, w: EDGE_H, h: EDGE_W, side: 'left', cx: x + EDGE_H / 2, cy: y + EDGE_W / 2 };
  }
  if (id === 20) {
    return { x: PAD, y: PAD, w: CORNER, h: CORNER, side: 'corner', cx: PAD + CORNER / 2, cy: PAD + CORNER / 2 };
  }
  if (id >= 21 && id <= 29) {
    const idx = id - 21;
    const x = PAD + CORNER + idx * EDGE_W;
    const y = PAD;
    return { x, y, w: EDGE_W, h: EDGE_H, side: 'top', cx: x + EDGE_W / 2, cy: y + EDGE_H / 2 };
  }
  if (id === 30) {
    const x = PAD + CORNER + 9 * EDGE_W;
    return { x, y: PAD, w: CORNER, h: CORNER, side: 'corner', cx: x + CORNER / 2, cy: PAD + CORNER / 2 };
  }
  // 31..39
  const idx = id - 31;
  const x = PAD + CORNER + 9 * EDGE_W;
  const y = PAD + CORNER + idx * EDGE_W;
  return { x, y, w: EDGE_H, h: EDGE_W, side: 'right', cx: x + EDGE_H / 2, cy: y + EDGE_W / 2 };
}

const CELL_RECTS: readonly CellRect[] = Array.from({ length: 40 }, (_, id) => getCellRect(id));

function getColourBarRect(rect: CellRect): { x: number; y: number; w: number; h: number } | null {
  switch (rect.side) {
    case 'bottom':
      return { x: rect.x, y: rect.y, w: rect.w, h: BAR };
    case 'top':
      return { x: rect.x, y: rect.y + rect.h - BAR, w: rect.w, h: BAR };
    case 'left':
      return { x: rect.x + rect.w - BAR, y: rect.y, w: BAR, h: rect.h };
    case 'right':
      return { x: rect.x, y: rect.y, w: BAR, h: rect.h };
    default:
      return null;
  }
}

function splitShortLabel(name: string): string[] {
  const map: Record<string, string[]> = {
    'Old Kent': ['Old', 'Kent'],
    Whitechapel: ['White-', 'chapel'],
    "King's Cross": ["King's", 'Cross'],
    Pentonville: ['Penton-', 'ville'],
    'Euston Rd': ['Euston', 'Rd'],
    'Pall Mall': ['Pall', 'Mall'],
    'Electric Co': ['Electric', 'Co.'],
    "N'umberland": ["N'umber-", 'land'],
    Marylebone: ['Maryle-', 'bone'],
    Marlborough: ['Marl-', 'boro'],
    'Fleet St': ['Fleet', 'St'],
    'Income Tax': ['Income', 'Tax'],
    'Super Tax': ['Super', 'Tax'],
    'Leicester Sq': ['Leicester', 'Sq'],
    'Coventry St': ['Coventry', 'St'],
    'Water Works': ['Water', 'Works'],
    'Regent St': ['Regent', 'St'],
    'Oxford St': ['Oxford', 'St'],
    'Bond St': ['Bond', 'St'],
    'Liverpool St': ['L’pool', 'St'],
    'Park Lane': ['Park', 'Lane'],
    'Bow St': ['Bow', 'St'],
    'Vine St': ['Vine', 'St'],
  };
  if (map[name]) return map[name];
  if (name.length > 9 && name.includes(' ')) return name.split(' ', 2);
  return [name];
}

function interpolateHeatColour(t: number, mode: 'landing' | 'threat'): { fill: string; opacity: number } {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.04) return { fill: 'transparent', opacity: 0 };

  if (mode === 'landing') {
    // Soft emerald -> warm gold -> holly crimson
    if (c < 0.5) {
      const k = c / 0.5;
      const r = Math.round(35 + (226 - 35) * k);
      const g = Math.round(145 + (176 - 145) * k);
      const b = Math.round(92 + (55 - 92) * k);
      return { fill: `rgb(${r},${g},${b})`, opacity: 0.16 + c * 0.44 };
    }
    const k = (c - 0.5) / 0.5;
    const r = Math.round(226 + (178 - 226) * k);
    const g = Math.round(176 + (48 - 176) * k);
    const b = Math.round(55 + (48 - 55) * k);
    return { fill: `rgb(${r},${g},${b})`, opacity: 0.38 + k * 0.3 };
  }

  // Threat mode: amber -> crimson
  const r = Math.round(222 + (165 - 222) * c);
  const g = Math.round(166 + (34 - 166) * c);
  const b = Math.round(62 + (38 - 62) * c);
  return { fill: `rgb(${r},${g},${b})`, opacity: 0.18 + c * 0.52 };
}

function clusterOffsets(count: number, spreadX: number, spreadY: number): Array<[number, number]> {
  if (count <= 1) return [[0, 0]];
  if (count === 2) return [[-spreadX * 0.55, 0], [spreadX * 0.55, 0]];
  if (count === 3) {
    return [
      [0, -spreadY * 0.5],
      [-spreadX * 0.58, spreadY * 0.45],
      [spreadX * 0.58, spreadY * 0.45],
    ];
  }
  if (count === 4) {
    return [
      [-spreadX * 0.55, -spreadY * 0.48],
      [spreadX * 0.55, -spreadY * 0.48],
      [-spreadX * 0.55, spreadY * 0.48],
      [spreadX * 0.55, spreadY * 0.48],
    ];
  }
  if (count === 5) {
    return [
      [-spreadX * 0.65, -spreadY * 0.5],
      [0, -spreadY * 0.5],
      [spreadX * 0.65, -spreadY * 0.5],
      [-spreadX * 0.42, spreadY * 0.5],
      [spreadX * 0.42, spreadY * 0.5],
    ];
  }
  return [
    [-spreadX * 0.68, -spreadY * 0.5],
    [0, -spreadY * 0.5],
    [spreadX * 0.68, -spreadY * 0.5],
    [-spreadX * 0.68, spreadY * 0.5],
    [0, spreadY * 0.5],
    [spreadX * 0.68, spreadY * 0.5],
  ];
}

function getPawnAnchor(spaceId: number, inJail: boolean, rect: CellRect): {
  ax: number;
  ay: number;
  spreadX: number;
  spreadY: number;
} {
  if (spaceId === JAIL_SPACE_ID) {
    if (inJail) {
      // Inside orange barred Jail cell (top-right inner 68×68 region of sq 10)
      return { ax: rect.x + 68, ay: rect.y + 34, spreadX: 20, spreadY: 16 };
    }
    // Just Visiting L-shaped outer rim (bottom & left strip)
    return { ax: rect.x + 38, ay: rect.y + 76, spreadX: 26, spreadY: 10 };
  }
  if (rect.side === 'corner') {
    return { ax: rect.cx, ay: rect.cy + 14, spreadX: 24, spreadY: 20 };
  }
  if (rect.side === 'bottom') {
    return { ax: rect.cx, ay: rect.y + 74, spreadX: 20, spreadY: 16 };
  }
  if (rect.side === 'top') {
    return { ax: rect.cx, ay: rect.y + 30, spreadX: 20, spreadY: 16 };
  }
  if (rect.side === 'left') {
    return { ax: rect.x + 34, ay: rect.cy, spreadX: 20, spreadY: 18 };
  }
  // right
  return { ax: rect.x + 70, ay: rect.cy, spreadX: 20, spreadY: 18 };
}

function renderBuildings(houses: number, bar: { x: number; y: number; w: number; h: number }, side: Side) {
  if (houses <= 0) return null;
  const isHoriz = side === 'bottom' || side === 'top';

  if (houses === 5) {
    const rw = isHoriz ? 22 : 14;
    const rh = isHoriz ? 13 : 22;
    const rx = bar.x + (bar.w - rw) / 2;
    const ry = bar.y + (bar.h - rh) / 2;
    return (
      <g aria-label="Hotel">
        <rect
          x={rx}
          y={ry}
          width={rw}
          height={rh}
          rx={3}
          fill="#B92626"
          stroke="#F7F2E7"
          strokeWidth={1.3}
        />
        <text
          x={rx + rw / 2}
          y={ry + rh / 2 + 3.2}
          textAnchor="middle"
          fontSize={9}
          fontWeight={800}
          fill="#FFFFFF"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          H
        </text>
      </g>
    );
  }

  const size = 10;
  const gap = 3;
  const totalSpan = houses * size + (houses - 1) * gap;
  const items = [];
  for (let i = 0; i < houses; i += 1) {
    const x = isHoriz
      ? bar.x + (bar.w - totalSpan) / 2 + i * (size + gap)
      : bar.x + (bar.w - size) / 2;
    const y = isHoriz
      ? bar.y + (bar.h - size) / 2
      : bar.y + (bar.h - totalSpan) / 2 + i * (size + gap);
    items.push(
      <rect
        key={i}
        x={x}
        y={y}
        width={size}
        height={size}
        rx={2}
        fill="#1D8A4E"
        stroke="#F7F2E7"
        strokeWidth={1.2}
      />,
    );
  }
  return <g aria-label={`${houses} houses`}>{items}</g>;
}

function renderSpaceGlyph(space: BoardSpace, tx: number, ty: number) {
  if (space.kind === 'chance') {
    return (
      <text
        x={tx}
        y={ty}
        textAnchor="middle"
        fontSize={22}
        fontWeight={800}
        fill="#B65B1A"
        fontFamily="Fraunces, Georgia, serif"
      >
        ?
      </text>
    );
  }
  if (space.kind === 'community_chest') {
    return (
      <g transform={`translate(${tx - 9}, ${ty - 11})`}>
        <rect x={0} y={4} width={18} height={13} rx={2.5} fill="#1E446E" stroke="#E2C27A" strokeWidth={1.3} />
        <path d="M0,9 L18,9" stroke="#E2C27A" strokeWidth={1.3} />
        <rect x={7.2} y={7.2} width={3.6} height={4.2} rx={0.8} fill="#E2C27A" />
      </g>
    );
  }
  if (space.kind === 'station') {
    return (
      <polygon
        points={`${tx},${ty - 7} ${tx + 7},${ty} ${tx},${ty + 7} ${tx - 7},${ty}`}
        fill="#2C2E33"
        stroke="#C8A252"
        strokeWidth={1.1}
      />
    );
  }
  if (space.kind === 'utility') {
    return (
      <circle
        cx={tx}
        cy={ty}
        r={6.5}
        fill="#5F716B"
        stroke="#E2C27A"
        strokeWidth={1.2}
      />
    );
  }
  if (space.kind === 'tax') {
    return (
      <text
        x={tx}
        y={ty + 3}
        textAnchor="middle"
        fontSize={10.5}
        fontWeight={800}
        fill="#9F2B2B"
        fontFamily="Plus Jakarta Sans, sans-serif"
      >
        -£{space.taxAmount}
      </text>
    );
  }
  return null;
}

export function BoardMap({
  state,
  markov,
  viewerId,
  heatmapMode,
  onChangeHeatmapMode,
  teleportPlayerId,
  onSelectSpace,
  onCancelTeleport,
}: BoardMapProps) {
  const activeTurnPlayer = state.players[state.currentPlayerIndex];
  const teleportPlayer = teleportPlayerId
    ? state.players.find((p) => p.id === teleportPlayerId) ?? null
    : null;

  const supply = useMemo(() => bankSupply(state), [state]);

  const playerById = useMemo(() => {
    const map = new Map<string, PlayerState>();
    for (const p of state.players) map.set(p.id, p);
    return map;
  }, [state.players]);

  const unknownPlayers = useMemo(
    () => state.players.filter((p) => !p.bankrupt && (!p.positionKnown || p.position === null)),
    [state.players],
  );

  // Threat vector (£ expected rent loss per roll for viewerId)
  const threatMap = useMemo(
    () => getThreatMap(state, viewerId, markov),
    [state, viewerId, markov],
  );

  // Normalisation caps for landing% and threat£ heatmaps
  const maxLandingNonJail = useMemo(() => {
    let best = 0.03;
    for (let id = 0; id < 40; id += 1) {
      if (id === JAIL_SPACE_ID) continue;
      if (markov.probabilities[id] > best) best = markov.probabilities[id];
    }
    return best;
  }, [markov.probabilities]);

  const maxThreat = useMemo(() => {
    let best = 4;
    for (let id = 0; id < 40; id += 1) {
      if (threatMap[id] > best) best = threatMap[id];
    }
    return best;
  }, [threatMap]);

  // 1-roll danger rings ahead of viewer (crimson) & ahead of active opponents (brass)
  const dangerRings = useMemo(() => {
    const rings: Record<number, 'danger' | 'payday'> = {};
    const viewer = state.players.find((p) => p.id === viewerId && !p.bankrupt);
    const viewerNext =
      viewer && viewer.positionKnown && viewer.position !== null
        ? getPlayerLandingDistribution(state, viewerId, markov)
        : null;

    const oppMaxNext = new Array<number>(40).fill(0);
    for (const p of state.players) {
      if (p.bankrupt || p.id === viewerId || !p.positionKnown || p.position === null) continue;
      const dist = getPlayerLandingDistribution(state, p.id, markov);
      for (let id = 0; id < 40; id += 1) {
        if (dist[id] > oppMaxNext[id]) oppMaxNext[id] = dist[id];
      }
    }

    for (let id = 0; id < 40; id += 1) {
      const own = state.ownership[id];
      if (!own || own.mortgaged) continue;
      const rent = calculateRent(state, id, 7);
      if (rent < 50) continue;

      if (own.ownerId !== viewerId && viewerNext && viewerNext[id] >= 0.05) {
        rings[id] = 'danger';
      } else if (own.ownerId === viewerId && oppMaxNext[id] >= 0.05) {
        rings[id] = 'payday';
      }
    }
    return rings;
  }, [state, viewerId, markov]);

  // Group known active player pawns by (spaceId, inJailBucket)
  const pawnClusters = useMemo(() => {
    const map = new Map<string, { spaceId: number; inJail: boolean; players: PlayerState[] }>();
    for (const p of state.players) {
      if (p.bankrupt || !p.positionKnown || p.position === null) continue;
      const bucketJail = p.position === JAIL_SPACE_ID && p.inJail;
      const key = `${p.position}:${bucketJail ? 'J' : 'N'}`;
      const existing = map.get(key);
      if (existing) {
        existing.players.push(p);
      } else {
        map.set(key, { spaceId: p.position, inJail: bucketJail, players: [p] });
      }
    }
    return Array.from(map.values());
  }, [state.players]);

  const housesTone =
    supply.housesLeft <= 3 ? 'mm-supply-crimson' : supply.housesLeft <= 8 ? 'mm-supply-amber' : '';
  const hotelsTone =
    supply.hotelsLeft <= 1 ? 'mm-supply-crimson' : supply.hotelsLeft <= 3 ? 'mm-supply-amber' : '';

  return (
    <div className="mm-board-wrap">
      {teleportPlayer && (
        <div className="mm-teleport-banner" role="alert">
          <div className="mm-row" style={{ gap: 8, minWidth: 0 }}>
            <MapPin size={16} color="var(--brass-bright)" aria-hidden="true" />
            <span style={{ fontWeight: 800, fontSize: 13 }}>
              Tap any square to move {teleportPlayer.name}
            </span>
          </div>
          {onCancelTeleport && (
            <button
              type="button"
              className="mm-btn mm-btn-felt mm-btn-xs"
              style={{ minHeight: 32 }}
              onClick={onCancelTeleport}
            >
              <X size={13} aria-hidden="true" />
              <span>Cancel</span>
            </button>
          )}
        </div>
      )}

      <div className={`mm-board-frame ${teleportPlayer ? 'mm-board-frame-teleport' : ''}`}>
        <svg
          className="mm-board-svg"
          viewBox="0 0 800 800"
          role="img"
          aria-label="Interactive UK Monopoly board"
        >
          <defs>
            <pattern
              id="mm-mort-hatch"
              width={8}
              height={8}
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1={0} y1={0} x2={0} y2={8} stroke="var(--board-hatch)" strokeWidth={3} />
            </pattern>
            <filter id="mm-pawn-shadow" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx={0} dy={1.2} stdDeviation={1.2} floodColor="#000000" floodOpacity={0.45} />
            </filter>
          </defs>

          {/* Outer felt/brass backing */}
          <rect x={0} y={0} width={800} height={800} fill="var(--board-surface)" />
          {/* Inner center court */}
          <rect
            x={112}
            y={112}
            width={576}
            height={576}
            fill="var(--board-center)"
            stroke="var(--board-line)"
            strokeWidth={1.5}
          />
          {/* Subtle decorative inner brass frame */}
          <rect
            x={124}
            y={124}
            width={552}
            height={552}
            fill="none"
            stroke="var(--brass)"
            strokeOpacity={0.45}
            strokeWidth={1.2}
          />

          {/* 40 Spaces */}
          {UK_BOARD.map((space) => {
            const rect = CELL_RECTS[space.id];
            const bar = getColourBarRect(rect);
            const own = state.ownership[space.id];
            const owner = own ? playerById.get(own.ownerId) : undefined;
            const ring = dangerRings[space.id];

            const landingProb = markov.probabilities[space.id] ?? 0;
            const threatVal = threatMap[space.id] ?? 0;

            let heatFill = 'transparent';
            let heatOpacity = 0;
            if (heatmapMode === 'landing') {
              const norm = Math.min(1, landingProb / maxLandingNonJail);
              const c = interpolateHeatColour(norm, 'landing');
              heatFill = c.fill;
              heatOpacity = c.opacity;
            } else if (heatmapMode === 'threat' && threatVal > 0) {
              const norm = Math.pow(Math.min(1, threatVal / maxThreat), 0.7);
              const c = interpolateHeatColour(norm, 'threat');
              heatFill = c.fill;
              heatOpacity = c.opacity;
            } else if (heatmapMode === 'ownership' && owner) {
              heatFill = owner.colour;
              heatOpacity = own.mortgaged ? 0.1 : 0.22;
            }

            const lines = splitShortLabel(space.shortName);
            const isCorner = rect.side === 'corner';

            // Content center coordinates (shifted away from colour bar)
            let contentX = rect.cx;
            let contentY = rect.cy;
            if (rect.side === 'bottom') contentY = rect.y + BAR + 24;
            else if (rect.side === 'top') contentY = rect.y + 34;
            else if (rect.side === 'left') contentX = rect.x + (rect.w - BAR) / 2;
            else if (rect.side === 'right') contentX = rect.x + BAR + (rect.w - BAR) / 2;

            const heatBadgeText =
              heatmapMode === 'landing'
                ? `${(landingProb * 100).toFixed(1)}%`
                : heatmapMode === 'threat' && threatVal >= 0.4
                  ? `£${threatVal >= 10 ? Math.round(threatVal) : threatVal.toFixed(1)}`
                  : null;

            return (
              <g
                key={space.id}
                className="mm-board-cell"
                onClick={() => onSelectSpace(space.id)}
                role="button"
                tabIndex={0}
                aria-label={`${space.name}${owner ? `, owned by ${owner.name}` : ''}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectSpace(space.id);
                  }
                }}
              >
                {/* Base cell */}
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  fill={isCorner ? 'var(--board-corner)' : 'var(--board-cell)'}
                  stroke="var(--board-line)"
                  strokeWidth={1.25}
                />

                {/* Heatmap / Ownership wash */}
                {heatOpacity > 0 && (
                  <rect
                    x={rect.x + 1}
                    y={rect.y + 1}
                    width={rect.w - 2}
                    height={rect.h - 2}
                    fill={heatFill}
                    fillOpacity={heatOpacity}
                  />
                )}

                {/* Colour group bar */}
                {bar && space.colourHex && space.kind === 'property' && (
                  <rect
                    x={bar.x}
                    y={bar.y}
                    width={bar.w}
                    height={bar.h}
                    fill={space.colourHex}
                    stroke="var(--board-line)"
                    strokeWidth={1.1}
                  />
                )}

                {/* Thin accent bar for Stations & Utilities */}
                {bar && (space.kind === 'station' || space.kind === 'utility') && (
                  <rect
                    x={bar.x}
                    y={bar.y}
                    width={bar.w}
                    height={bar.h}
                    fill={space.kind === 'station' ? '#2C2E33' : '#5F716B'}
                    fillOpacity={0.22}
                    stroke="var(--board-line)"
                    strokeWidth={0.8}
                  />
                )}

                {/* Houses / Hotel */}
                {bar && own && own.houses > 0 && renderBuildings(own.houses, bar, rect.side)}

                {/* Mortgaged diagonal hatch + M badge */}
                {own?.mortgaged && (
                  <g pointerEvents="none">
                    <rect
                      x={rect.x + 1}
                      y={rect.y + 1}
                      width={rect.w - 2}
                      height={rect.h - 2}
                      fill="url(#mm-mort-hatch)"
                    />
                    <rect
                      x={rect.cx - 8}
                      y={rect.cy - 8}
                      width={16}
                      height={16}
                      rx={3}
                      fill="#721919"
                      stroke="#F7F2E7"
                      strokeWidth={1}
                    />
                    <text
                      x={rect.cx}
                      y={rect.cy + 3.5}
                      textAnchor="middle"
                      fontSize={9.5}
                      fontWeight={800}
                      fill="#F7F2E7"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      M
                    </text>
                  </g>
                )}

                {/* 1-roll danger / payday ring */}
                {ring && (
                  <rect
                    className="mm-danger-ring"
                    x={rect.x + 2.5}
                    y={rect.y + 2.5}
                    width={rect.w - 5}
                    height={rect.h - 5}
                    rx={2}
                    fill="none"
                    stroke={ring === 'danger' ? '#C92F2F' : '#C8A252'}
                    strokeWidth={3.2}
                    pointerEvents="none"
                  />
                )}

                {/* Corner-specific illustrations */}
                {space.id === 0 && (
                  <g pointerEvents="none">
                    <text
                      x={rect.cx}
                      y={rect.y + 42}
                      textAnchor="middle"
                      fontSize={28}
                      fontWeight={800}
                      fill="#9F2B2B"
                      fontFamily="Fraunces, Georgia, serif"
                    >
                      GO
                    </text>
                    <text
                      x={rect.cx}
                      y={rect.y + 60}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={800}
                      fill="var(--board-text)"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      ← £200
                    </text>
                  </g>
                )}

                {space.id === 10 && (
                  <g pointerEvents="none">
                    {/* Inner barred Jail cell */}
                    <rect
                      x={rect.x + 34}
                      y={rect.y + 2}
                      width={68}
                      height={68}
                      fill="#DF7B2D"
                      fillOpacity={0.28}
                      stroke="var(--board-line)"
                      strokeWidth={1.2}
                    />
                    <line x1={rect.x + 51} y1={rect.y + 2} x2={rect.x + 51} y2={rect.y + 70} stroke="var(--board-line)" strokeWidth={1.1} strokeOpacity={0.5} />
                    <line x1={rect.x + 68} y1={rect.y + 2} x2={rect.x + 68} y2={rect.y + 70} stroke="var(--board-line)" strokeWidth={1.1} strokeOpacity={0.5} />
                    <line x1={rect.x + 85} y1={rect.y + 2} x2={rect.x + 85} y2={rect.y + 70} stroke="var(--board-line)" strokeWidth={1.1} strokeOpacity={0.5} />
                    <text
                      x={rect.x + 68}
                      y={rect.y + 64}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={800}
                      fill="var(--board-text)"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      IN JAIL
                    </text>
                    <text
                      x={rect.x + 54}
                      y={rect.y + 96}
                      textAnchor="middle"
                      fontSize={8}
                      fontWeight={800}
                      fill="var(--board-subtext)"
                      letterSpacing={0.35}
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      JUST VISITING
                    </text>
                  </g>
                )}

                {space.id === 20 && (
                  <g pointerEvents="none">
                    <text
                      x={rect.cx}
                      y={rect.y + 38}
                      textAnchor="middle"
                      fontSize={12}
                      fontWeight={800}
                      fill="#1D6B46"
                      fontFamily="Fraunces, Georgia, serif"
                    >
                      FREE
                    </text>
                    <text
                      x={rect.cx}
                      y={rect.y + 53}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={800}
                      fill="var(--board-text)"
                      fontFamily="Fraunces, Georgia, serif"
                    >
                      PARKING
                    </text>
                    <text
                      x={rect.cx}
                      y={rect.y + 70}
                      textAnchor="middle"
                      fontSize={9.5}
                      fontWeight={700}
                      fill="var(--board-subtext)"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      £0 UK rule
                    </text>
                  </g>
                )}

                {space.id === 30 && (
                  <g pointerEvents="none">
                    <text
                      x={rect.cx}
                      y={rect.y + 38}
                      textAnchor="middle"
                      fontSize={12}
                      fontWeight={800}
                      fill="#9F2B2B"
                      fontFamily="Fraunces, Georgia, serif"
                    >
                      GO TO
                    </text>
                    <text
                      x={rect.cx}
                      y={rect.y + 54}
                      textAnchor="middle"
                      fontSize={14}
                      fontWeight={800}
                      fill="var(--board-text)"
                      fontFamily="Fraunces, Georgia, serif"
                    >
                      JAIL
                    </text>
                    <text
                      x={rect.cx}
                      y={rect.y + 70}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={700}
                      fill="var(--board-subtext)"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      ↙ Directly
                    </text>
                  </g>
                )}

                {/* Non-corner labels & glyphs */}
                {!isCorner && (
                  <g pointerEvents="none">
                    {space.kind === 'chance' || space.kind === 'community_chest' ? (
                      <>
                        {renderSpaceGlyph(
                          space,
                          contentX,
                          rect.side === 'bottom'
                            ? contentY + (heatBadgeText ? 12 : 6)
                            : rect.side === 'top'
                              ? contentY + (heatBadgeText ? 16 : 6)
                              : rect.cy + (heatBadgeText ? -4 : -2),
                        )}
                        {!heatBadgeText && (
                          <text
                            x={contentX}
                            y={rect.side === 'bottom' || rect.side === 'top' ? contentY + 26 : rect.cy + 16}
                            textAnchor="middle"
                            fontSize={8.5}
                            fontWeight={700}
                            fill="var(--board-subtext)"
                            fontFamily="Plus Jakarta Sans, sans-serif"
                          >
                            {space.shortName}
                          </text>
                        )}
                      </>
                    ) : (
                      <>
                        {lines.map((line, idx) => (
                          <text
                            key={idx}
                            x={contentX}
                            y={
                              (rect.side === 'bottom'
                                ? contentY - (heatBadgeText ? 4 : 2)
                                : rect.side === 'top'
                                  ? contentY + (heatBadgeText ? 6 : -2)
                                  : rect.cy - (lines.length > 1 ? (heatBadgeText ? 13 : 8) : heatBadgeText ? 6 : 2)) +
                              idx * 10
                            }
                            textAnchor="middle"
                            fontSize={rect.side === 'left' || rect.side === 'right' ? 9.5 : 8.7}
                            fontWeight={700}
                            fill="var(--board-text)"
                            fontFamily="Plus Jakarta Sans, sans-serif"
                          >
                            {line}
                          </text>
                        ))}
                        {!heatBadgeText &&
                          (space.kind === 'station' || space.kind === 'utility' ? (
                            renderSpaceGlyph(
                              space,
                              contentX,
                              rect.side === 'bottom' || rect.side === 'top' ? contentY + 24 : rect.cy + 16,
                            )
                          ) : space.kind === 'tax' ? (
                            renderSpaceGlyph(
                              space,
                              contentX,
                              rect.side === 'bottom' || rect.side === 'top' ? contentY + 24 : rect.cy + 16,
                            )
                          ) : space.price !== undefined && heatmapMode === 'ownership' ? (
                            <text
                              x={contentX}
                              y={
                                rect.side === 'bottom' || rect.side === 'top'
                                  ? contentY + 27
                                  : rect.cy + (lines.length > 1 ? 16 : 13)
                              }
                              textAnchor="middle"
                              fontSize={8.2}
                              fontWeight={700}
                              fill="var(--board-subtext)"
                              fontFamily="Plus Jakarta Sans, sans-serif"
                            >
                              £{space.price}
                            </text>
                          ) : null)}
                      </>
                    )}
                  </g>
                )}

                {/* Heatmap metric pill */}
                {heatBadgeText && (() => {
                  const pillW = 36;
                  const pillX =
                    space.id === JAIL_SPACE_ID
                      ? rect.x + 3
                      : isCorner
                        ? rect.cx - pillW / 2
                        : contentX - pillW / 2;
                  const pillY =
                    space.id === JAIL_SPACE_ID
                      ? rect.y + 4
                      : isCorner
                        ? rect.y + 82
                        : rect.side === 'bottom'
                          ? rect.y + rect.h - 20
                          : rect.side === 'top'
                            ? rect.y + 6
                            : rect.y + rect.h - 19;
                  return (
                    <g pointerEvents="none">
                      <rect
                        x={pillX}
                        y={pillY}
                        width={pillW}
                        height={14}
                        rx={7}
                        fill={heatmapMode === 'threat' ? '#721919' : '#0D241A'}
                        fillOpacity={0.9}
                      />
                      <text
                        x={pillX + pillW / 2}
                        y={pillY + 10.2}
                        textAnchor="middle"
                        fontSize={8.2}
                        fontWeight={800}
                        fill="#F7F2E7"
                        fontFamily="Plus Jakarta Sans, sans-serif"
                      >
                        {heatBadgeText}
                      </text>
                    </g>
                  );
                })()}

                {/* Owner corner dot */}
                {owner && (
                  <circle
                    cx={rect.side === 'left' ? rect.x + 10 : rect.x + rect.w - 10}
                    cy={rect.side === 'top' ? rect.y + 10 : rect.y + rect.h - 10}
                    r={owner.id === viewerId ? 5.6 : 4.8}
                    fill={owner.colour}
                    stroke={owner.id === viewerId ? '#E2C27A' : '#F7F2E7'}
                    strokeWidth={owner.id === viewerId ? 2 : 1.4}
                    pointerEvents="none"
                  />
                )}

                {/* Hover overlay */}
                <rect
                  className="mm-cell-hover"
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  fill="#E2C27A"
                  fillOpacity={teleportPlayer ? 0.06 : 0}
                  pointerEvents="none"
                />
              </g>
            );
          })}

          {/* Clustered Player Pawns (zero overlap) */}
          <g pointerEvents="none">
            {pawnClusters.map((cluster) => {
              const rect = CELL_RECTS[cluster.spaceId];
              const anchor = getPawnAnchor(cluster.spaceId, cluster.inJail, rect);
              const offsets = clusterOffsets(cluster.players.length, anchor.spreadX, anchor.spreadY);
              const radius = cluster.players.length >= 5 ? 9.5 : 11;

              return cluster.players.map((p, idx) => {
                const [dx, dy] = offsets[idx] ?? [0, 0];
                const px = anchor.ax + dx;
                const py = anchor.ay + dy;
                const isActive = activeTurnPlayer?.id === p.id;

                return (
                  <g
                    key={p.id}
                    transform={`translate(${px}, ${py})`}
                    filter="url(#mm-pawn-shadow)"
                    aria-label={`${p.name} on ${getSpace(cluster.spaceId).name}`}
                  >
                    {isActive && (
                      <circle r={radius + 3.5} fill="none" stroke="#E2C27A" strokeWidth={2.2} />
                    )}
                    <circle
                      r={radius}
                      fill={p.colour}
                      stroke={p.id === viewerId ? '#E2C27A' : '#F7F2E7'}
                      strokeWidth={isActive ? 2.2 : 1.6}
                    />
                    <text
                      x={0}
                      y={radius * 0.36}
                      textAnchor="middle"
                      fontSize={radius * 1.15}
                      style={{ userSelect: 'none' }}
                    >
                      {p.token}
                    </text>
                  </g>
                );
              });
            })}
          </g>
        </svg>

        {/* Center Court Crisp HTML Overlay */}
        <div className="mm-board-center">
          {/* Crest */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
            <div className="mm-center-sub">Official London Edition</div>
            <div className="mm-center-crest">MAYFAIR MIND</div>
            <div
              style={{
                width: '48%',
                height: 1.5,
                background: 'linear-gradient(90deg, transparent, var(--brass), transparent)',
                marginTop: 2,
              }}
            />
          </div>

          {/* Bank Supply Counters (32 Houses / 12 Hotels) + Unknown Players */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
            <div className="mm-supply-row mm-num">
              <span
                className={`mm-supply-pill ${housesTone}`}
                title={`${supply.housesLeft} of ${BANK_TOTAL_HOUSES} green houses remaining in bank`}
              >
                <Home size={11} color={supply.housesLeft <= 3 ? '#9F2B2B' : '#1D8A4E'} aria-hidden="true" />
                <span>
                  {supply.housesLeft}/{BANK_TOTAL_HOUSES}
                </span>
              </span>
              <span
                className={`mm-supply-pill ${hotelsTone}`}
                title={`${supply.hotelsLeft} of ${BANK_TOTAL_HOTELS} red hotels remaining in bank`}
              >
                <Building2 size={11} color="#9F2B2B" aria-hidden="true" />
                <span>
                  {supply.hotelsLeft}/{BANK_TOTAL_HOTELS}
                </span>
              </span>
            </div>

            {unknownPlayers.length > 0 && (
              <div
                className="mm-supply-pill mm-supply-amber"
                style={{ fontSize: 'clamp(8px, 1.9cqw, 10.5px)' }}
                title="Players with unknown position are sampled from exact steady-state odds"
              >
                <HelpCircle size={10} aria-hidden="true" />
                <span>
                  ? {unknownPlayers.map((p) => p.name.split(' ')[0]).join(', ')}
                </span>
              </div>
            )}
          </div>

          {/* 1-tap Heatmap Segmented Control */}
          <div className="mm-board-center-interactive" style={{ width: '100%', display: 'flex', justifyContent: 'center' }}>
            <div className="mm-center-seg" role="tablist" aria-label="Board overlay mode">
              {([
                ['ownership', 'Owner'],
                ['landing', 'Landing %'],
                ['threat', 'Threat £'],
              ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={heatmapMode === mode}
                  className={`mm-center-seg-btn ${heatmapMode === mode ? 'mm-center-seg-active' : ''}`}
                  onClick={() => onChangeHeatmapMode(mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Dynamic Legend */}
          <div className="mm-board-legend">
            {heatmapMode === 'ownership' && (
              <div className="mm-row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                {state.players
                  .filter((p) => !p.bankrupt)
                  .slice(0, 6)
                  .map((p) => (
                    <span
                      key={p.id}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}
                    >
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 999,
                          background: p.colour,
                          border: p.id === viewerId ? '1.5px solid #C8A252' : '1px solid rgba(0,0,0,0.2)',
                          display: 'inline-block',
                        }}
                      />
                      <span>{p.name.split(' ')[0]}</span>
                    </span>
                  ))}
              </div>
            )}

            {heatmapMode === 'landing' && (
              <>
                <div
                  className="mm-legend-bar"
                  style={{
                    background: 'linear-gradient(90deg, rgba(35,145,92,0.45), rgb(226,176,55), rgb(178,48,48))',
                  }}
                />
                <span>Low → High exact Markov visit %</span>
              </>
            )}

            {heatmapMode === 'threat' && (
              <>
                <div
                  className="mm-legend-bar"
                  style={{
                    background: 'linear-gradient(90deg, rgba(222,166,62,0.35), rgb(165,34,38))',
                  }}
                />
                <span>Your E[Rent £] exposure per roll</span>
              </>
            )}

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, opacity: 0.88 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, border: '2px solid #C92F2F', display: 'inline-block' }} />
                <span>1-roll risk</span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, border: '2px solid #C8A252', display: 'inline-block' }} />
                <span>Target</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
