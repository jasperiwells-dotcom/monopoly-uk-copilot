import { useMemo } from 'react';
import { AlertTriangle, Brain, Home, Layers, TrendingUp } from 'lucide-react';
import { ARCHETYPE_LIST } from '../data/archetypes.ts';
import { getCardById } from '../data/cards.ts';
import { GROUP_LABELS, getSpace } from '../data/ukBoard.ts';
import { computeBuildRecommendations, computeHousingShortageStatus } from '../engine/housing.ts';
import { computeUnmortgageOptions } from '../engine/liquidation.ts';
import { getCoachingCue, getTraitSummary } from '../engine/psychology.ts';
import type { ArchetypeId, GameState, MarkovResult, PlayerWinStats } from '../types/game.ts';

export interface AnalyticsViewProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  winStats: PlayerWinStats[];
  onBuildHouse: (playerId: string, spaceId: number) => void;
  onUnmortgage: (playerId: string, spaceId: number) => void;
  onChangeArchetype: (playerId: string, archetype: ArchetypeId) => void;
}

export function AnalyticsView({
  state,
  markov,
  viewerId,
  winStats,
  onBuildHouse,
  onUnmortgage,
  onChangeArchetype,
}: AnalyticsViewProps) {
  const shortage = useMemo(() => computeHousingShortageStatus(state), [state]);
  const builds = useMemo(
    () => computeBuildRecommendations(state, viewerId, markov),
    [state, viewerId, markov],
  );
  const unmortgages = useMemo(
    () => computeUnmortgageOptions(state, viewerId, markov),
    [state, viewerId, markov],
  );

  // Merge Build & Unmortgage Queue head-to-head by ΔEV / £
  const actionQueue = useMemo(() => {
    const items: Array<{
      id: string;
      kind: 'build' | 'unmortgage';
      spaceId: number;
      title: string;
      cost: number;
      roi: number;
      note: string;
      warning?: boolean;
      canTap: boolean;
    }> = [];
    const viewer = state.players.find((p) => p.id === viewerId);
    const cash = viewer?.cash ?? 0;

    for (const b of builds) {
      const sp = getSpace(b.spaceId);
      items.push({
        id: `b_${b.spaceId}_${b.toHouses}`,
        kind: 'build',
        spaceId: b.spaceId,
        title: `${sp.shortName}: ${b.fromHouses}→${b.toHouses === 5 ? 'Hotel' : `${b.toHouses}H`}`,
        cost: b.cost,
        roi: b.roiRatio,
        note: b.reasoning,
        warning: b.triggersHousingFreeze || b.priority === 'avoid',
        canTap: cash >= b.cost && b.priority !== 'avoid',
      });
    }
    for (const u of unmortgages) {
      const sp = getSpace(u.spaceId);
      items.push({
        id: `u_${u.spaceId}`,
        kind: 'unmortgage',
        spaceId: u.spaceId,
        title: `Unmortgage ${sp.shortName}`,
        cost: u.unmortgageCost,
        roi: u.roi,
        note: u.reasoning,
        warning: false,
        canTap: cash >= u.unmortgageCost,
      });
    }
    return items.sort((a, b) => {
      if (Boolean(a.warning) !== Boolean(b.warning)) return a.warning ? 1 : -1;
      return b.roi - a.roi;
    });
  }, [builds, unmortgages, state.players, viewerId]);

  // Card deck hazard analysis
  const deckStats = useMemo(() => {
    return (['chance', 'community_chest'] as const).map((kind) => {
      const d = state.decks[kind];
      const remainingCards = d.remaining.map((id) => getCardById(id)).filter((c): c is NonNullable<typeof c> => Boolean(c));
      const total = Math.max(1, remainingCards.length);
      const lethalCount = remainingCards.filter(
        (c) =>
          c.effect.type === 'repairs' ||
          c.id === 'ch_mayfair' ||
          c.id === 'ch_trafalgar' ||
          c.effect.type === 'nearestStation2x' ||
          c.effect.type === 'nearestUtility10x' ||
          c.effect.type === 'goToJail',
      ).length;
      const holder = d.goojfHeldBy
        ? state.players.find((p) => p.id === d.goojfHeldBy)?.name ?? 'Player'
        : null;
      return {
        kind,
        label: kind === 'chance' ? 'Chance' : 'Community Chest',
        remainingCards,
        lethalPct: (lethalCount / total) * 100,
        holder,
      };
    });
  }, [state.decks, state.players]);

  // Win% SVG multi-line chart points
  const chartHistory = useMemo(() => {
    if (state.winHistory.length >= 2) return state.winHistory;
    if (winStats.length === 0) return [];
    return [
      { turn: Math.max(0, state.turn - 1), stats: winStats },
      { turn: state.turn, stats: winStats },
    ];
  }, [state.winHistory, state.turn, winStats]);

  const W = 360;
  const H = 148;
  const PAD = 22;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Win% History Chart */}
      <section
        className="mm-card"
        style={{
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 16,
          padding: 14,
          border: '1px solid rgba(200,162,82,0.4)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
            <TrendingUp size={16} />
            Win% Trajectory
          </h3>
          <span style={{ fontSize: 11, opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>
            {state.winHistory.length} snapshots
          </span>
        </div>

        <svg
          viewBox={`0 0 ${W} ${H}`}
          style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 10, background: 'rgba(18,49,36,0.05)' }}
          role="img"
          aria-label="Win probability history chart"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((yVal) => {
            const y = H - PAD - yVal * (H - PAD * 2);
            return (
              <g key={yVal}>
                <line x1={PAD} y1={y} x2={W - 12} y2={y} stroke="rgba(18,49,36,0.12)" strokeDasharray="3 3" />
                <text x={4} y={y + 3} fontSize={8.5} fill="#4a5a50">
                  {Math.round(yVal * 100)}%
                </text>
              </g>
            );
          })}

          {state.players.map((p) => {
            if (chartHistory.length < 2) return null;
            const d = chartHistory
              .map((snap, i) => {
                const stat = snap.stats.find((s) => s.playerId === p.id);
                const prob = stat?.winProbability ?? 0;
                const x = PAD + (i / (chartHistory.length - 1)) * (W - PAD - 12);
                const y = H - PAD - prob * (H - PAD * 2);
                return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
              })
              .join(' ');
            return (
              <path
                key={p.id}
                d={d}
                fill="none"
                stroke={p.colour}
                strokeWidth={p.id === viewerId ? 2.8 : 1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={p.bankrupt ? 0.35 : 0.92}
              />
            );
          })}
        </svg>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
          {state.players.map((p) => {
            const pct = (winStats.find((s) => s.playerId === p.id)?.winProbability ?? 0) * 100;
            return (
              <span key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                <span style={{ width: 9, height: 9, borderRadius: 99, background: p.colour }} />
                {p.name}: {pct.toFixed(0)}%
              </span>
            );
          })}
        </div>
      </section>

      {/* Build & Unmortgage Queue */}
      <section
        className="mm-card"
        style={{
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 16,
          padding: 14,
          border: '1px solid rgba(200,162,82,0.4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Home size={16} />
            Build &amp; Unmortgage Queue
          </h3>
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: 999,
              background: shortage.isExhausted ? '#9f2b2b' : shortage.isCritical ? '#b68a2e' : '#123124',
              color: '#f7f2e7',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {shortage.housesLeft}/32 H · {shortage.hotelsLeft}/12 Ht
          </span>
        </div>

        {shortage.warning && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 10,
              background: 'rgba(159,43,43,0.1)',
              border: '1px solid rgba(159,43,43,0.35)',
              fontSize: 11.5,
              fontWeight: 700,
              color: '#7a1c1c',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <AlertTriangle size={14} />
            <span>{shortage.warning}</span>
          </div>
        )}

        {actionQueue.length === 0 ? (
          <div style={{ fontSize: 12.5, opacity: 0.75 }}>
            No monopolies ready to build or mortgaged deeds to lift yet.
          </div>
        ) : (
          actionQueue.slice(0, 6).map((item) => {
            const sp = getSpace(item.spaceId);
            return (
              <div
                key={item.id}
                style={{
                  padding: '9px 11px',
                  borderRadius: 12,
                  border: item.warning ? '1.5px solid #9f2b2b' : '1px solid rgba(18,49,36,0.14)',
                  background: item.warning ? 'rgba(159,43,43,0.06)' : '#fffdf9',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 800, fontSize: 12.5 }}>
                    {item.warning ? '⚠ ' : ''}
                    {item.title}{' '}
                    <span style={{ opacity: 0.65, fontSize: 11 }}>
                      {sp.group ? GROUP_LABELS[sp.group] : ''}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.78, marginTop: 2 }}>{item.note}</div>
                </div>
                <button
                  type="button"
                  disabled={!item.canTap}
                  onClick={() =>
                    item.kind === 'build'
                      ? onBuildHouse(viewerId, item.spaceId)
                      : onUnmortgage(viewerId, item.spaceId)
                  }
                  style={{
                    minHeight: 40,
                    padding: '0 11px',
                    borderRadius: 9,
                    border: 'none',
                    background: item.canTap ? '#165b3d' : '#c6cdc8',
                    color: '#f7f2e7',
                    fontWeight: 800,
                    fontSize: 11.5,
                    cursor: item.canTap ? 'pointer' : 'not-allowed',
                    flexShrink: 0,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  £{item.cost}
                </button>
              </div>
            );
          })
        )}
      </section>

      {/* Card Deck Tracker */}
      <section
        className="mm-card"
        style={{
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 16,
          padding: 14,
          border: '1px solid rgba(200,162,82,0.4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <h3 style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Layers size={16} />
          Card Deck Tracker
        </h3>
        {deckStats.map((ds) => (
          <div
            key={ds.kind}
            style={{
              padding: 10,
              borderRadius: 12,
              background: '#fffdf9',
              border: '1px solid rgba(18,49,36,0.14)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>
              <strong>
                {ds.label} ({ds.remainingCards.length}/16 left)
              </strong>
              <span style={{ color: '#9f2b2b', fontWeight: 800, fontSize: 11.5 }}>
                {ds.lethalPct.toFixed(0)}% high-impact
              </span>
            </div>
            {ds.holder && (
              <div style={{ fontSize: 11, fontWeight: 700, color: '#8f6c22' }}>
                GOOJF held outside deck by {ds.holder}
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {ds.remainingCards.map((c) => (
                <span
                  key={c.id}
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background:
                      c.effect.type === 'repairs' || c.id === 'ch_mayfair' || c.id === 'ch_trafalgar'
                        ? 'rgba(159,43,43,0.14)'
                        : 'rgba(18,49,36,0.07)',
                    color:
                      c.effect.type === 'repairs' || c.id === 'ch_mayfair' || c.id === 'ch_trafalgar'
                        ? '#7a1c1c'
                        : '#253b30',
                  }}
                >
                  {c.title}
                </span>
              ))}
            </div>
          </div>
        ))}
      </section>

      {/* Player Psychology Profiles */}
      <section
        className="mm-card"
        style={{
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 16,
          padding: 14,
          border: '1px solid rgba(200,162,82,0.4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <h3 style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Brain size={16} />
          Opponent Psychology Profiles
        </h3>
        {state.players
          .filter((p) => !p.bankrupt)
          .map((p) => {
            const traits = getTraitSummary(p);
            return (
              <div
                key={p.id}
                style={{
                  padding: 11,
                  borderRadius: 12,
                  background: '#fffdf9',
                  border: '1px solid rgba(18,49,36,0.14)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ fontWeight: 800, fontSize: 13.5 }}>
                    {p.token} {p.name}
                    {p.id === viewerId ? ' (You)' : ''}
                  </div>
                  <select
                    value={p.archetype}
                    onChange={(e) => onChangeArchetype(p.id, e.target.value as ArchetypeId)}
                    aria-label={`Archetype for ${p.name}`}
                    style={{
                      minHeight: 34,
                      borderRadius: 8,
                      border: '1px solid rgba(18,49,36,0.2)',
                      padding: '0 8px',
                      fontSize: 12,
                      fontWeight: 700,
                      background: '#efe7d6',
                      color: '#14261c',
                    }}
                  >
                    {ARCHETYPE_LIST.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.emoji} {a.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ fontSize: 11.5, opacity: 0.78 }}>{getCoachingCue(p, 'general')}</div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                  {traits.slice(0, 6).map((t) => (
                    <div key={t.key} style={{ fontSize: 10.5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        <span>{t.label}</span>
                        <span>{Math.round(t.value * 100)}%</span>
                      </div>
                      <div style={{ height: 5, borderRadius: 99, background: 'rgba(18,49,36,0.1)', marginTop: 2, overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${Math.round(t.value * 100)}%`,
                            height: '100%',
                            background: p.colour,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {p.psychology.events.length > 0 && (
                  <div style={{ fontSize: 10.5, opacity: 0.72, borderTop: '1px solid rgba(18,49,36,0.08)', paddingTop: 5 }}>
                    Recent: {p.psychology.events.slice(0, 2).map((e) => `T${e.turn} ${e.note}`).join(' · ')}
                  </div>
                )}
              </div>
            );
          })}
      </section>
    </div>
  );
}
