import { useMemo, useState } from 'react';
import { Dices, Layers, ShieldAlert, X } from 'lucide-react';
import { getDeckCards } from '../data/cards.ts';
import { getPlayerBuildingCounts } from '../engine/rules.ts';
import type { CardDeckKind, CardDef, GameState } from '../types/game.ts';

export interface CardDrawerProps {
  state: GameState;
  initialDeck: CardDeckKind;
  playerId: string;
  onDrawCard: (deck: CardDeckKind, cardId: string, utilityDiceRoll?: number) => void;
  onSkipCard: (deck: CardDeckKind) => void;
  onClose: () => void;
}

type CardBucket = 'Move' | 'Rent-Bonus' | 'Cash' | 'Repairs' | 'GOOJF' | 'Other';

function bucketCard(card: CardDef): CardBucket {
  switch (card.effect.type) {
    case 'moveTo':
    case 'moveRelative':
    case 'goToJail':
      return 'Move';
    case 'nearestStation2x':
    case 'nearestUtility10x':
      return 'Rent-Bonus';
    case 'cash':
    case 'fromEachPlayer':
    case 'toEachPlayer':
      return 'Cash';
    case 'repairs':
      return 'Repairs';
    case 'goojf':
      return 'GOOJF';
    default:
      return 'Other';
  }
}

function isHighImpact(card: CardDef): boolean {
  return (
    card.id === 'ch_mayfair' ||
    card.id === 'ch_trafalgar' ||
    card.id === 'ch_repairs' ||
    card.id === 'cc_repairs' ||
    card.effect.type === 'nearestStation2x' ||
    card.effect.type === 'nearestUtility10x'
  );
}

const BUCKET_ORDER: CardBucket[] = ['Move', 'Rent-Bonus', 'Cash', 'Repairs', 'GOOJF', 'Other'];

export function CardDrawer({
  state,
  initialDeck,
  playerId,
  onDrawCard,
  onSkipCard,
  onClose,
}: CardDrawerProps) {
  const [deck, setDeck] = useState<CardDeckKind>(initialDeck);
  const [pendingUtilityCard, setPendingUtilityCard] = useState<CardDef | null>(null);

  const player = state.players.find((p) => p.id === playerId) ?? state.players[state.currentPlayerIndex];
  const deckState = state.decks[deck];
  const allCards = useMemo(() => getDeckCards(deck), [deck]);
  const remainingSet = useMemo(() => new Set(deckState.remaining), [deckState.remaining]);
  const counts = player ? getPlayerBuildingCounts(state, player.id) : { houses: 0, hotels: 0 };

  const grouped = useMemo(() => {
    const map: Record<CardBucket, CardDef[]> = {
      Move: [],
      'Rent-Bonus': [],
      Cash: [],
      Repairs: [],
      GOOJF: [],
      Other: [],
    };
    for (const card of allCards) {
      map[bucketCard(card)].push(card);
    }
    return map;
  }, [allCards]);

  const holderName = deckState.goojfHeldBy
    ? state.players.find((p) => p.id === deckState.goojfHeldBy)?.name ?? 'Player'
    : null;

  const handleCardTap = (card: CardDef) => {
    if (card.effect.type === 'nearestUtility10x') {
      setPendingUtilityCard(card);
      return;
    }
    onDrawCard(deck, card.id);
    onClose();
  };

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
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 80,
        padding: 10,
      }}
    >
      <div
        className="mm-sheet"
        style={{
          width: '100%',
          maxWidth: 560,
          maxHeight: '86dvh',
          overflowY: 'auto',
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 20,
          border: '1.5px solid var(--brass)',
          padding: 16,
          boxShadow: '0 20px 54px rgba(0,0,0,0.45)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <h2
              style={{
                fontFamily: "'Fraunces', Georgia, serif",
                fontSize: 20,
                margin: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <Layers size={18} />
              Card Drawer
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.76, fontVariantNumeric: 'tabular-nums' }}>
              {deckState.remaining.length}/16 remaining
              {holderName ? ` — GOOJF held outside by ${holderName}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card drawer"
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

        {/* Deck switcher */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 12 }}>
          {(['chance', 'community_chest'] as CardDeckKind[]).map((d) => {
            const active = deck === d;
            const rem = state.decks[d].remaining.length;
            return (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setDeck(d);
                  setPendingUtilityCard(null);
                }}
                style={{
                  minHeight: 44,
                  borderRadius: 12,
                  border: active
                    ? `2px solid ${d === 'chance' ? '#c25711' : '#1e4e82'}`
                    : '1px solid rgba(18,49,36,0.16)',
                  background: active
                    ? d === 'chance'
                      ? 'rgba(240,127,34,0.15)'
                      : 'rgba(30,78,130,0.14)'
                    : '#fffdf9',
                  color: '#14261c',
                  fontWeight: 800,
                  fontSize: 13,
                  cursor: 'pointer',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {d === 'chance' ? 'Chance' : 'Community Chest'} ({rem}/16)
              </button>
            );
          })}
        </div>

        {/* Utility 10x fresh roll prompt */}
        {pendingUtilityCard ? (
          <div
            style={{
              marginTop: 14,
              padding: 14,
              borderRadius: 14,
              background: 'rgba(200,162,82,0.16)',
              border: '1.5px solid var(--brass)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 14 }}>
              <Dices size={16} />
              Nearest Utility (10×) — Tap fresh dice sum
            </div>
            <p style={{ margin: '4px 0 10px', fontSize: 12, opacity: 0.78 }}>
              Official UK rule: pay owner 10× fresh dice roll regardless of owning 1 or 2 utilities.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 6 }}>
              {[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((sum) => (
                <button
                  key={sum}
                  type="button"
                  onClick={() => {
                    onDrawCard(deck, pendingUtilityCard.id, sum);
                    setPendingUtilityCard(null);
                    onClose();
                  }}
                  style={{
                    minHeight: 44,
                    borderRadius: 10,
                    border: '1px solid rgba(18,49,36,0.2)',
                    background: '#123124',
                    color: '#f7f2e7',
                    fontWeight: 800,
                    fontSize: 13,
                    cursor: 'pointer',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div>{sum}</div>
                  <div style={{ fontSize: 10, opacity: 0.75 }}>£{sum * 10}</div>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPendingUtilityCard(null)}
              style={{
                marginTop: 10,
                minHeight: 38,
                padding: '0 12px',
                borderRadius: 9,
                border: '1px solid rgba(18,49,36,0.2)',
                background: '#fffdf9',
                color: '#14261c',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Back to cards
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 14 }}>
            {BUCKET_ORDER.map((bucket) => {
              const list = grouped[bucket];
              if (list.length === 0) return null;
              return (
                <div key={bucket}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 800,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      opacity: 0.62,
                      marginBottom: 6,
                    }}
                  >
                    {bucket}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(156px, 1fr))', gap: 7 }}>
                    {list.map((card) => {
                      const inDeck = remainingSet.has(card.id);
                      const high = isHighImpact(card) && inDeck;
                      const repairBill =
                        card.effect.type === 'repairs'
                          ? counts.houses * card.effect.perHouse + counts.hotels * card.effect.perHotel
                          : null;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() => handleCardTap(card)}
                          style={{
                            textAlign: 'left',
                            padding: '9px 10px',
                            minHeight: 54,
                            borderRadius: 12,
                            border: high
                              ? '1.5px solid #9f2b2b'
                              : inDeck
                                ? '1px solid rgba(18,49,36,0.18)'
                                : '1px dashed rgba(18,49,36,0.18)',
                            background: high
                              ? 'rgba(159,43,43,0.08)'
                              : inDeck
                                ? '#fffdf9'
                                : 'rgba(18,49,36,0.04)',
                            color: '#14261c',
                            opacity: inDeck ? 1 : 0.56,
                            cursor: 'pointer',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: 3,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                            <span style={{ fontWeight: 800, fontSize: 12.5 }}>{card.title}</span>
                            {high && <ShieldAlert size={13} color="#9f2b2b" />}
                          </div>
                          <div style={{ fontSize: 10.5, opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>
                            {!inDeck
                              ? 'Already drawn'
                              : repairBill !== null
                                ? `Cost for ${player?.name ?? 'you'}: £${repairBill}`
                                : card.effect.type === 'cash'
                                  ? `${card.effect.delta >= 0 ? '+' : '-'}£${Math.abs(card.effect.delta)}`
                                  : card.effect.type === 'moveTo'
                                    ? `→ Sq ${card.effect.spaceId}`
                                    : card.effect.type === 'goojf'
                                      ? 'Stays outside deck'
                                      : card.effect.type === 'repairs'
                                        ? `£${card.effect.perHouse}/H · £${card.effect.perHotel}/Ht`
                                        : 'High impact'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button
            type="button"
            onClick={() => {
              onSkipCard(deck);
              onClose();
            }}
            style={{
              minHeight: 44,
              padding: '0 16px',
              borderRadius: 11,
              border: '1px solid rgba(18,49,36,0.2)',
              background: '#ebe3d0',
              color: '#14261c',
              fontWeight: 800,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            Skip Card
          </button>
        </div>
      </div>
    </div>
  );
}
