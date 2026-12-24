import { useMemo, useState } from 'react';
import { Crown, Info, X } from 'lucide-react';
import type { GameState, PlayerState, PlayerWinStats } from '../types/game.ts';

export type LiquidityRiskLevel = 'safe' | 'tight' | 'danger' | 'critical';

export interface WinProbStripProps {
  players: PlayerState[];
  winStats: PlayerWinStats[];
  confidenceMargin: number;
  winHistory: GameState['winHistory'];
  isRefining: boolean;
  viewerId: string;
  liquidityRisks?: Record<string, LiquidityRiskLevel>;
  onSelectPlayer?: (id: string) => void;
}

function formatPct(prob: number): string {
  const pct = prob * 100;
  return pct >= 99.95 ? '100%' : pct < 0.05 ? '0.0%' : `${pct.toFixed(1)}%`;
}

function formatDeltaPct(delta: number): string {
  const pts = delta * 100;
  if (Math.abs(pts) < 0.1) return '0.0';
  return `${pts > 0 ? '+' : ''}${pts.toFixed(1)}`;
}

function formatGBP(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs.toLocaleString('en-GB');
  return amount < 0 ? `-£${formatted}` : `£${formatted}`;
}

function riskLabel(risk: LiquidityRiskLevel | undefined): string {
  switch (risk) {
    case 'critical':
      return 'Critical cash crunch';
    case 'danger':
      return 'High liquidity danger';
    case 'tight':
      return 'Tight buffer';
    default:
      return 'Healthy buffer';
  }
}

interface SparklineProps {
  values: number[];
  colour: string;
}

function MiniSparkline({ values, colour }: SparklineProps) {
  const width = 44;
  const height = 18;
  const pad = 2;

  const points = useMemo(() => {
    const slice = values.slice(-18);
    if (slice.length < 2) return null;
    const min = Math.min(...slice);
    const max = Math.max(...slice);
    const span = Math.max(0.08, max - min);
    const coords = slice.map((val, idx) => {
      const x = pad + (idx / (slice.length - 1)) * (width - pad * 2);
      const y = height - pad - ((val - min) / span) * (height - pad * 2);
      return { x, y };
    });
    const line = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const last = coords[coords.length - 1];
    const area = `${line} L${last.x.toFixed(1)},${height - pad} L${coords[0].x.toFixed(1)},${height - pad} Z`;
    return { line, area, last };
  }, [values]);

  if (!points) return null;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0, overflow: 'visible' }}
    >
      <path d={points.area} fill={colour} fillOpacity={0.2} />
      <path
        d={points.line}
        fill="none"
        stroke={colour}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={points.last.x}
        cy={points.last.y}
        r={2.3}
        fill="#F7F2E7"
        stroke={colour}
        strokeWidth={1.2}
      />
    </svg>
  );
}

export function WinProbStrip({
  players,
  winStats,
  confidenceMargin,
  winHistory,
  isRefining,
  viewerId,
  liquidityRisks,
  onSelectPlayer,
}: WinProbStripProps) {
  const [inspectedId, setInspectedId] = useState<string | null>(null);

  const activePlayers = useMemo(
    () => players.filter((p) => !p.bankrupt),
    [players],
  );

  const statById = useMemo(() => {
    const map = new Map<string, PlayerWinStats>();
    for (const s of winStats) {
      map.set(s.playerId, s);
    }
    return map;
  }, [winStats]);

  const leaderId = useMemo(() => {
    let bestId: string | null = null;
    let bestProb = -1;
    for (const p of activePlayers) {
      const prob = statById.get(p.id)?.winProbability ?? 0;
      if (prob > bestProb) {
        bestProb = prob;
        bestId = p.id;
      }
    }
    return bestProb > 0 ? bestId : null;
  }, [activePlayers, statById]);

  const prevStatById = useMemo(() => {
    const map = new Map<string, PlayerWinStats>();
    if (winHistory.length === 0) return map;
    const refEntry =
      winHistory.length >= 2
        ? winHistory[winHistory.length - 2]
        : winHistory[0];
    for (const s of refEntry.stats) {
      map.set(s.playerId, s);
    }
    return map;
  }, [winHistory]);

  const historySeriesById = useMemo(() => {
    const map = new Map<string, number[]>();
    if (winHistory.length < 2) return map;
    for (const p of activePlayers) {
      const series: number[] = [];
      for (const entry of winHistory) {
        const hit = entry.stats.find((s) => s.playerId === p.id);
        if (hit) series.push(hit.winProbability);
      }
      if (series.length >= 2) {
        map.set(p.id, series);
      }
    }
    return map;
  }, [activePlayers, winHistory]);

  const ciPct = Math.max(0.1, confidenceMargin * 100);
  const inspectedPlayer = activePlayers.find((p) => p.id === inspectedId) ?? null;
  const inspectedStat = inspectedPlayer ? statById.get(inspectedPlayer.id) ?? null : null;

  return (
    <section className="mm-win-strip" aria-label="Live Win Probabilities">
      <div className="mm-win-strip-head">
        <span className="mm-win-strip-label">
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: 'var(--brass-bright)',
              display: 'inline-block',
            }}
          />
          Live Win Odds
        </span>

        <span className="mm-win-ci mm-num" title="95% Monte Carlo confidence half-width">
          {isRefining && <span className="mm-refine-dot" aria-hidden="true" />}
          <span>{isRefining ? 'Refining' : '95% CI'} ±{ciPct.toFixed(1)}%</span>
        </span>
      </div>

      <div className="mm-win-grid">
        {activePlayers.map((player) => {
          const stat = statById.get(player.id);
          const prob = stat?.winProbability ?? (activePlayers.length > 0 ? 1 / activePlayers.length : 0);
          const prevProb = prevStatById.get(player.id)?.winProbability;
          const delta = prevProb !== undefined ? prob - prevProb : 0;
          const absDeltaPts = Math.abs(delta * 100);
          const risk = liquidityRisks?.[player.id];
          const series = historySeriesById.get(player.id);
          const isViewer = player.id === viewerId;
          const isLeader = player.id === leaderId && activePlayers.length > 1;
          const isInspected = player.id === inspectedId;

          const tileClass = [
            'mm-win-tile',
            isViewer ? 'mm-win-tile-viewer' : '',
            isInspected ? 'mm-win-tile-selected' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const deltaClass =
            absDeltaPts < 0.1
              ? 'mm-win-delta mm-win-delta-flat mm-num'
              : delta > 0
                ? 'mm-win-delta mm-win-delta-pos mm-num'
                : 'mm-win-delta mm-win-delta-neg mm-num';

          const sparkColour = isViewer ? '#E2C27A' : player.colour || '#E2C27A';

          return (
            <button
              key={player.id}
              type="button"
              className={tileClass}
              onClick={() => setInspectedId((curr) => (curr === player.id ? null : player.id))}
              aria-expanded={isInspected}
              aria-label={`${player.name}: ${formatPct(prob)} win chance`}
            >
              <div className="mm-between" style={{ width: '100%', gap: 6 }}>
                <div className="mm-row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                  <span
                    className="mm-win-token"
                    style={{ background: player.colour }}
                    aria-hidden="true"
                  >
                    {player.token}
                  </span>
                  <span className="mm-win-name">{player.name}</span>
                  {isViewer && (
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 800,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--brass-bright)',
                        flexShrink: 0,
                      }}
                    >
                      You
                    </span>
                  )}
                </div>

                <div className="mm-row" style={{ gap: 4, flexShrink: 0 }}>
                  {isLeader && (
                    <Crown size={12} color="#E2C27A" aria-label="Leader" />
                  )}
                  {risk && risk !== 'safe' && (
                    <span
                      className={`mm-liq-dot mm-liq-${risk}`}
                      title={riskLabel(risk)}
                      aria-label={riskLabel(risk)}
                    />
                  )}
                </div>
              </div>

              <div className="mm-between" style={{ width: '100%', alignItems: 'flex-end', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 5, minWidth: 0 }}>
                  <span className="mm-win-pct mm-num">{formatPct(prob)}</span>
                  {winHistory.length >= 1 && (
                    <span className={deltaClass}>{formatDeltaPct(delta)}</span>
                  )}
                </div>
                {series && <MiniSparkline values={series} colour={sparkColour} />}
              </div>
            </button>
          );
        })}
      </div>

      {inspectedPlayer && (
        <div className="mm-win-inspector" role="region" aria-label={`${inspectedPlayer.name} odds details`}>
          <div className="mm-between">
            <div className="mm-row" style={{ gap: 6 }}>
              <Info size={13} color="var(--brass-bright)" />
              <strong style={{ color: 'var(--brass-bright)' }}>{inspectedPlayer.name}</strong>
              <span className="mm-num" style={{ color: 'var(--on-felt-muted)' }}>
                {inspectedStat
                  ? `${formatPct(inspectedStat.winProbability)} ± ${ciPct.toFixed(1)}%`
                  : 'Simulating…'}
              </span>
            </div>
            <button
              type="button"
              className="mm-btn mm-btn-felt mm-btn-xs"
              style={{ minHeight: 26, padding: '0 6px' }}
              onClick={() => setInspectedId(null)}
              aria-label="Close odds inspector"
            >
              <X size={12} />
            </button>
          </div>

          {inspectedStat && (
            <div className="mm-win-inspector-grid mm-num">
              <div>
                <div style={{ fontSize: 10, color: 'var(--on-felt-soft)' }}>Net Worth</div>
                <div style={{ fontWeight: 800 }}>{formatGBP(inspectedStat.netWorth)}</div>
              </div>
              <div>
                <div style={{ fontSize: 10, color: 'var(--on-felt-soft)' }}>E[Income]/turn</div>
                <div style={{ fontWeight: 800 }}>{formatGBP(inspectedStat.expectedIncomePerTurn)}</div>
              </div>
              <div>
                <div style={{ fontSize: 10, color: 'var(--on-felt-soft)' }}>Bust Risk</div>
                <div
                  style={{
                    fontWeight: 800,
                    color: inspectedStat.bankruptcyRisk >= 0.35 ? '#F4AAAA' : 'var(--on-felt)',
                  }}
                >
                  {formatPct(inspectedStat.bankruptcyRisk)}
                </div>
              </div>
            </div>
          )}

          <div className="mm-between" style={{ gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--on-felt-muted)' }}>
              Liquidity: <strong style={{ color: 'var(--on-felt)' }}>{riskLabel(liquidityRisks?.[inspectedPlayer.id])}</strong>
            </span>
            {onSelectPlayer && (
              <button
                type="button"
                className="mm-btn mm-btn-brass mm-btn-xs"
                style={{ minHeight: 28 }}
                onClick={() => onSelectPlayer(inspectedPlayer.id)}
              >
                Inspect Profile
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
