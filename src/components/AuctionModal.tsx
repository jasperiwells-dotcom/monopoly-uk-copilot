import { useMemo, useState } from 'react';
import { Gavel, ShieldAlert, Sparkles, X } from 'lucide-react';
import { ARCHETYPES } from '../data/archetypes.ts';
import { GROUP_LABELS, getSpace } from '../data/ukBoard.ts';
import { computeAuctionAdvice } from '../engine/ev.ts';
import { getCoachingCue } from '../engine/psychology.ts';
import type { GameState, MarkovResult } from '../types/game.ts';

export interface AuctionModalProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  spaceId: number;
  onRecordAuction: (spaceId: number, winnerId: string, price: number) => void;
  onClose: () => void;
}

const STEP_PRESETS = [-50, -10, -1, 1, 10, 50];

export function AuctionModal({
  state,
  markov,
  viewerId,
  spaceId,
  onRecordAuction,
  onClose,
}: AuctionModalProps) {
  const space = getSpace(spaceId);
  const advice = useMemo(
    () => computeAuctionAdvice(state, viewerId, spaceId, markov),
    [state, viewerId, spaceId, markov],
  );

  const activePlayers = state.players.filter((p) => !p.bankrupt);
  const [winnerId, setWinnerId] = useState<string>(viewerId || activePlayers[0]?.id || '');
  const [price, setPrice] = useState<number>(
    Math.max(1, Math.min(1500, advice.openingBid || Math.round((space.price ?? 100) * 0.5))),
  );

  const winner = activePlayers.find((p) => p.id === winnerId) ?? activePlayers[0];
  const rivals = activePlayers.filter((p) => p.id !== viewerId);
  const maxRivalCash = rivals.reduce((max, r) => Math.max(max, r.cash), 0);
  const clampedPrice = Math.max(1, Math.min(winner?.cash ?? 1500, Math.round(price)));
  const overFace = clampedPrice - (space.price ?? 0);

  return (
    <div
      className="mm-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 18, 13, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 85,
        padding: 12,
      }}
    >
      <div
        className="mm-sheet"
        style={{
          width: '100%',
          maxWidth: 520,
          maxHeight: 'calc(100dvh - 24px)',
          overflowY: 'auto',
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 18,
          border: '1.5px solid var(--brass)',
          padding: '13px 15px',
          boxShadow: '0 20px 54px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 14,
                height: 44,
                borderRadius: 6,
                background: space.colourHex ?? '#2c2e33',
                flexShrink: 0,
              }}
            />
            <div>
              <h2
                style={{
                  fontFamily: "'Fraunces', Georgia, serif",
                  fontSize: 20,
                  margin: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Gavel size={18} />
                {space.name}
              </h2>
              <div style={{ fontSize: 12, opacity: 0.75, fontVariantNumeric: 'tabular-nums' }}>
                {space.group ? GROUP_LABELS[space.group] : ''} · Face £{space.price ?? 0} · Official auction starts £1
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close auction modal"
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              border: '1px solid rgba(18,49,36,0.18)',
              background: '#fffdf9',
              color: '#14261c',
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Completing / Blocking badges */}
        {(advice.completesUserMonopoly || advice.blocksOpponentMonopoly) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {advice.completesUserMonopoly && (
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: '#165b3d',
                  color: '#f7f2e7',
                  fontSize: 11.5,
                  fontWeight: 800,
                }}
              >
                ★ Completes Your Monopoly
              </span>
            )}
            {advice.blocksOpponentMonopoly && (
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: '#9f2b2b',
                  color: '#fffdf9',
                  fontSize: 11.5,
                  fontWeight: 800,
                }}
              >
                🛡 Blocks Rival Monopoly (Denial £{advice.denialValue})
              </span>
            )}
          </div>
        )}

        {/* Bid KPI Row */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 8,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {[
            { label: 'Opening Bid', value: `£${advice.openingBid}`, bg: '#fffdf9', fg: '#14261c' },
            { label: 'Max Bid', value: `£${advice.recommendedMaxBid}`, bg: '#123124', fg: '#e2c27a' },
            { label: 'Walk-Away', value: `£${advice.walkAwayBid}`, bg: 'rgba(159,43,43,0.1)', fg: '#7a1c1c' },
          ].map((k) => (
            <div
              key={k.label}
              style={{
                borderRadius: 11,
                padding: '7px 6px',
                background: k.bg,
                color: k.fg,
                border: '1px solid rgba(18,49,36,0.16)',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, opacity: 0.78 }}>{k.label}</div>
              <div style={{ fontSize: 19, fontWeight: 800, marginTop: 1 }}>{k.value}</div>
            </div>
          ))}
        </div>

        {/* Advice & Psychology */}
        <div
          style={{
            borderRadius: 12,
            padding: '10px 12px',
            background: 'rgba(200,162,82,0.13)',
            border: '1px solid rgba(200,162,82,0.45)',
            fontSize: 12.5,
            lineHeight: 1.4,
          }}
        >
          <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, marginBottom: 3 }}>
            <Sparkles size={13} />
            {advice.reasoning}
          </div>
          <div style={{ fontSize: 11.5, opacity: 0.82, fontVariantNumeric: 'tabular-nums' }}>
            Richest rival cash ceiling: <strong>£{maxRivalCash}</strong> · Strategic value: £{advice.strategicValue}
          </div>
        </div>

        {/* Rival Cash Caps & Psychology Bidding Cues */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', opacity: 0.65 }}>
            Rival Ceilings &amp; Read
          </div>
          {rivals.map((r) => (
            <div
              key={r.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '5px 9px',
                borderRadius: 9,
                background: '#fffdf9',
                border: '1px solid rgba(18,49,36,0.12)',
                fontSize: 11.5,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 800 }}>
                  {r.token} {r.name}{' '}
                  <span style={{ opacity: 0.65, fontWeight: 600 }}>
                    {ARCHETYPES[r.archetype].emoji}
                  </span>
                </div>
                <div style={{ fontSize: 10.5, opacity: 0.72, marginTop: 1, lineHeight: 1.28 }}>
                  {getCoachingCue(r, 'auction')}
                </div>
              </div>
              <div style={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                £{r.cash}
              </div>
            </div>
          ))}
        </div>

        {/* Record Result */}
        <div
          style={{
            borderRadius: 13,
            padding: 10,
            background: '#efe7d6',
            border: '1px solid rgba(18,49,36,0.16)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 800 }}>Record Winning Bid</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {activePlayers.map((p) => {
              const selected = p.id === winnerId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setWinnerId(p.id)}
                  style={{
                    minHeight: 38,
                    padding: '0 10px 0 6px',
                    borderRadius: 10,
                    border: selected ? '2px solid var(--brass)' : '1px solid rgba(18,49,36,0.18)',
                    background: selected ? p.colour : '#fffdf9',
                    color: selected ? '#f7f2e7' : '#14261c',
                    boxShadow: selected ? '0 2px 8px rgba(18,49,36,0.28)' : 'none',
                    fontWeight: 800,
                    fontSize: 12,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: '50%',
                      background: selected ? 'rgba(247,242,231,0.92)' : 'rgba(18,49,36,0.06)',
                      display: 'inline-grid',
                      placeItems: 'center',
                      fontSize: 14,
                      lineHeight: 1,
                      flexShrink: 0,
                    }}
                  >
                    {p.token}
                  </span>
                  <span>{p.name}</span>
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <input
              type="range"
              min={1}
              max={Math.max(1, Math.min(1500, winner?.cash ?? 1500))}
              value={clampedPrice}
              onChange={(e) => setPrice(Number(e.target.value))}
              style={{ flex: 1, accentColor: '#123124' }}
            />
            <div style={{ textAlign: 'right', minWidth: 82, fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ fontSize: 20, fontWeight: 800, lineHeight: 1.1 }}>£{clampedPrice}</div>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 800,
                  color: overFace > 0 ? '#9f2b2b' : overFace < 0 ? '#165b3d' : '#4a5a50',
                }}
              >
                {overFace > 0 ? `+£${overFace} over face` : overFace < 0 ? `£${Math.abs(overFace)} bargain` : 'Face value'}
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 5 }}>
            {STEP_PRESETS.map((delta) => (
              <button
                key={delta}
                type="button"
                onClick={() =>
                  setPrice((prev) =>
                    Math.max(1, Math.min(winner?.cash ?? 1500, prev + delta)),
                  )
                }
                style={{
                  minHeight: 36,
                  borderRadius: 8,
                  border: '1px solid rgba(18,49,36,0.2)',
                  background: '#fffdf9',
                  color: '#14261c',
                  fontWeight: 800,
                  fontSize: 12,
                  cursor: 'pointer',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {delta > 0 ? `+${delta}` : delta}
              </button>
            ))}
          </div>

          {clampedPrice > advice.walkAwayBid && winnerId === viewerId && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                fontWeight: 700,
                color: '#8f2424',
              }}
            >
              <ShieldAlert size={14} />
              Above your EV walk-away bid (£{advice.walkAwayBid}). Consider letting a rival overpay.
            </div>
          )}

          <button
            type="button"
            disabled={!winner || winner.cash < clampedPrice}
            onClick={() => {
              if (!winner) return;
              onRecordAuction(spaceId, winner.id, clampedPrice);
              onClose();
            }}
            style={{
              minHeight: 46,
              borderRadius: 12,
              border: 'none',
              background: '#123124',
              color: '#e2c27a',
              fontWeight: 800,
              fontSize: 14,
              cursor: winner && winner.cash >= clampedPrice ? 'pointer' : 'not-allowed',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            Confirm Auction: {winner?.name}{' '}
            {winner?.name.trim().toLowerCase() === 'you' ? 'pay' : 'pays'} £{clampedPrice}
          </button>
        </div>
      </div>
    </div>
  );
}
