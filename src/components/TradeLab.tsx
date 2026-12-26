import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Sparkles,
  ThumbsDown,
  TrendingUp,
} from 'lucide-react';
import { GROUP_LABELS, getSpace, isColourGroup, mortgageTransferFee, unmortgageCost } from '../data/ukBoard.ts';
import { getCoachingCue } from '../engine/psychology.ts';
import { tradeSuggestionKey } from '../engine/advisor.ts';
import { groupHasBuildings } from '../engine/rules.ts';
import { computeWinWinFrontier, evaluateTrade, findTopTrades } from '../engine/trades.ts';
import type { GameState, MarkovResult, TradeProposal } from '../types/game.ts';

export interface TradeLabProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  onExecuteTrade: (proposal: TradeProposal, fairGapTo: number) => void;
  onRejectTrade: (fromPlayerId: string, toPlayerId: string, fairGapTo: number, reason: string) => void;
  onDismissSuggestion?: (key: string) => void;
  /** Pre-load the builder with this proposal (e.g. "Tweak" on a suggested trade). */
  initialProposal?: TradeProposal;
  /** Default proposing player when no proposal is supplied. */
  initialFromId?: string;
}

export function TradeLab({
  state,
  markov,
  viewerId,
  onExecuteTrade,
  onRejectTrade,
  onDismissSuggestion,
  initialProposal,
  initialFromId,
}: TradeLabProps) {
  const [tab, setTab] = useState<'suggested' | 'builder'>(
    initialProposal || (initialFromId && initialFromId !== viewerId) ? 'builder' : 'suggested',
  );

  const activeAll = useMemo(
    () => state.players.filter((p) => !p.bankrupt),
    [state.players],
  );
  const viewer = state.players.find((p) => p.id === viewerId) ?? activeAll[0] ?? state.players[0];

  const [fromId, setFromId] = useState<string>(
    initialProposal?.fromPlayerId ?? initialFromId ?? viewerId,
  );
  const fromPlayer = activeAll.find((p) => p.id === fromId) ?? viewer;
  const partners = useMemo(
    () => activeAll.filter((p) => p.id !== fromPlayer?.id),
    [activeAll, fromPlayer?.id],
  );

  const [partnerId, setPartnerId] = useState<string>(initialProposal?.toPlayerId ?? partners[0]?.id ?? '');
  const activePartner = partners.find((o) => o.id === partnerId) ?? partners[0];

  const [offeringIds, setOfferingIds] = useState<number[]>(initialProposal?.offering.propertyIds ?? []);
  const [requestingIds, setRequestingIds] = useState<number[]>(initialProposal?.requesting.propertyIds ?? []);
  // Signed cash: positive = Side A pays Side B, negative = Side B pays Side A
  const [signedCash, setSignedCash] = useState<number>(
    initialProposal ? initialProposal.offering.cash - initialProposal.requesting.cash : 0,
  );
  const [offerGoojf, setOfferGoojf] = useState<number>(initialProposal?.offering.goojfCards ?? 0);
  const [requestGoojf, setRequestGoojf] = useState<number>(initialProposal?.requesting.goojfCards ?? 0);
  const [mortgagedChoices, setMortgagedChoices] = useState<
    Record<number, 'unmortgage_now' | 'keep_mortgaged'>
  >(initialProposal?.mortgagedChoices ?? {});

  const suggestions = useMemo(() => {
    const dismissed = new Set(state.dismissedSuggestions ?? []);
    return findTopTrades(state, viewerId, 6, markov)
      .filter((s) => !dismissed.has(tradeSuggestionKey(s.proposal)))
      .slice(0, 3);
  }, [state, viewerId, markov]);

  const ownedBy = (pid: string | undefined) =>
    pid
      ? Object.entries(state.ownership)
          .filter(([, o]) => o.ownerId === pid)
          .map(([id]) => Number(id))
          .sort((a, b) => a - b)
      : [];

  const fromProps = ownedBy(fromPlayer?.id);
  const partnerProps = ownedBy(activePartner?.id);

  const cleanProposal: TradeProposal = useMemo(() => {
    const offerCash = signedCash > 0 ? signedCash : 0;
    const reqCash = signedCash < 0 ? Math.abs(signedCash) : 0;
    return {
      id: `builder_${fromPlayer?.id ?? 'none'}_${activePartner?.id ?? 'none'}`,
      fromPlayerId: fromPlayer?.id ?? viewerId,
      toPlayerId: activePartner?.id ?? '',
      offering: { cash: offerCash, propertyIds: offeringIds, goojfCards: offerGoojf },
      requesting: { cash: reqCash, propertyIds: requestingIds, goojfCards: requestGoojf },
      mortgagedChoices,
    };
  }, [fromPlayer?.id, viewerId, activePartner?.id, signedCash, offeringIds, requestingIds, offerGoojf, requestGoojf, mortgagedChoices]);

  const frontier = useMemo(
    () => computeWinWinFrontier(state, cleanProposal, markov),
    [state, cleanProposal, markov],
  );

  const evaluation = useMemo(
    () => evaluateTrade(state, cleanProposal, markov),
    [state, cleanProposal, markov],
  );

  const selectedMortgagedIds = useMemo(() => {
    return [...offeringIds, ...requestingIds].filter((id) => state.ownership[id]?.mortgaged);
  }, [offeringIds, requestingIds, state.ownership]);

  const toggleProp = (id: number, side: 'offer' | 'request') => {
    const space = getSpace(id);
    if (space.group && isColourGroup(space.group) && groupHasBuildings(state, space.group)) {
      return;
    }
    if (side === 'offer') {
      setOfferingIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    } else {
      setRequestingIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    }
  };

  const loadIntoBuilder = (proposal: TradeProposal) => {
    setFromId(proposal.fromPlayerId);
    setPartnerId(proposal.toPlayerId);
    setOfferingIds(proposal.offering.propertyIds);
    setRequestingIds(proposal.requesting.propertyIds);
    setOfferGoojf(proposal.offering.goojfCards);
    setRequestGoojf(proposal.requesting.goojfCards);
    setSignedCash(proposal.offering.cash - proposal.requesting.cash);
    setMortgagedChoices(proposal.mortgagedChoices ?? {});
    setTab('builder');
  };

  if (!fromPlayer || partners.length === 0) {
    return (
      <div
        className="mm-card"
        style={{
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 16,
          padding: 18,
          textAlign: 'center',
        }}
      >
        No active opponents left to trade with.
      </div>
    );
  }

  const sliderMin = Math.min(-600, Math.floor((frontier.minCash - 100) / 50) * 50);
  const sliderMax = Math.max(600, Math.ceil((frontier.maxCash + 100) / 50) * 50);
  const acceptPct = Math.round(evaluation.acceptanceProbability * 100);
  const hasAnyItem =
    offeringIds.length > 0 || requestingIds.length > 0 || offerGoojf > 0 || requestGoojf > 0 || signedCash !== 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Sub-tabs */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {[
          { id: 'suggested' as const, label: `Suggested (${suggestions.length})` },
          { id: 'builder' as const, label: 'Trade Builder' },
        ].map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              style={{
                minHeight: 44,
                borderRadius: 12,
                border: active ? '1.5px solid #e2c27a' : '1px solid rgba(255,255,255,0.16)',
                background: active ? 'var(--cream)' : 'rgba(255,255,255,0.08)',
                color: active ? 'var(--ink)' : '#f7f2e7',
                fontWeight: 800,
                fontSize: 13.5,
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Suggested Top 3 */}
      {tab === 'suggested' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {suggestions.length === 0 ? (
            <div
              className="mm-card"
              style={{
                background: 'var(--cream)',
                color: 'var(--ink)',
                borderRadius: 16,
                padding: 18,
              }}
            >
              <div style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, fontWeight: 700 }}>
                No monopoly-creating swaps yet
              </div>
              <p style={{ margin: '6px 0 12px', fontSize: 12.5, opacity: 0.78 }}>
                Once more title deeds are bought or auctioned, Mayfair Mind automatically finds top 1-for-1, 2-for-1, and cash buyout deals.
              </p>
              <button
                type="button"
                onClick={() => setTab('builder')}
                style={{
                  minHeight: 44,
                  padding: '0 16px',
                  borderRadius: 11,
                  border: 'none',
                  background: '#123124',
                  color: '#e2c27a',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Open Custom Builder
              </button>
            </div>
          ) : (
            suggestions.map((sug, idx) => {
              const target = state.players.find((p) => p.id === sug.proposal.toPlayerId);
              const pct = Math.round(sug.evaluation.acceptanceProbability * 100);
              return (
                <article
                  key={sug.id}
                  className="mm-card"
                  style={{
                    background: 'var(--cream)',
                    color: 'var(--ink)',
                    borderRadius: 16,
                    padding: 14,
                    border: idx === 0 ? '1.5px solid var(--brass)' : '1px solid rgba(200,162,82,0.35)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: '#8f6c22', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        #{idx + 1} Pick · with {target?.token} {target?.name}
                      </div>
                      <h3 style={{ fontFamily: "'Fraunces', Georgia, serif", fontSize: 17, margin: '2px 0 0' }}>
                        {sug.headline}
                      </h3>
                    </div>
                    <span
                      style={{
                        padding: '4px 9px',
                        borderRadius: 999,
                        background: pct >= 60 ? '#165b3d' : pct >= 40 ? '#8f6c22' : '#9f2b2b',
                        color: '#fffdf9',
                        fontWeight: 800,
                        fontSize: 11.5,
                        fontVariantNumeric: 'tabular-nums',
                        flexShrink: 0,
                      }}
                    >
                      {pct}% accept
                    </span>
                  </div>

                  <p style={{ margin: 0, fontSize: 12.5, opacity: 0.82, lineHeight: 1.4 }}>{sug.rationale}</p>

                  <div
                    style={{
                      display: 'flex',
                      gap: 10,
                      fontSize: 12,
                      fontWeight: 800,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span style={{ color: sug.evaluation.netWinProbDeltaFrom >= 0 ? '#165b3d' : '#9f2b2b' }}>
                      You: {sug.evaluation.netWinProbDeltaFrom >= 0 ? '+' : ''}
                      {(sug.evaluation.netWinProbDeltaFrom * 100).toFixed(1)}% Win
                    </span>
                    <span style={{ opacity: 0.72 }}>
                      Them: {sug.evaluation.netWinProbDeltaTo >= 0 ? '+' : ''}
                      {(sug.evaluation.netWinProbDeltaTo * 100).toFixed(1)}%
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginTop: 2, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => {
                        const fairGap =
                          sug.evaluation.toBreakdown.effectiveValue -
                          sug.evaluation.fromBreakdown.effectiveValue;
                        onRejectTrade(
                          sug.proposal.fromPlayerId,
                          sug.proposal.toPlayerId,
                          fairGap,
                          `Declined suggested trade (${pct}% est. odds)`,
                        );
                        onDismissSuggestion?.(tradeSuggestionKey(sug.proposal));
                      }}
                      style={{
                        flex: '0 1 auto',
                        minHeight: 46,
                        padding: '0 12px',
                        borderRadius: 10,
                        border: '1px solid rgba(159,43,43,0.45)',
                        background: 'rgba(159,43,43,0.08)',
                        color: '#7a1c1c',
                        fontWeight: 800,
                        fontSize: 13,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                      }}
                    >
                      <ThumbsDown size={14} />
                      Declined
                    </button>
                    <button
                      type="button"
                      onClick={() => loadIntoBuilder(sug.proposal)}
                      style={{
                        flex: 1,
                        minHeight: 46,
                        borderRadius: 10,
                        border: '1px solid rgba(18,49,36,0.2)',
                        background: '#fffdf9',
                        color: '#14261c',
                        fontWeight: 800,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      Tweak
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onExecuteTrade(
                          sug.proposal,
                          sug.evaluation.toBreakdown.effectiveValue - sug.evaluation.fromBreakdown.effectiveValue,
                        )
                      }
                      style={{
                        flex: 1.2,
                        minHeight: 46,
                        borderRadius: 10,
                        border: 'none',
                        background: '#123124',
                        color: '#e2c27a',
                        fontWeight: 800,
                        fontSize: 13,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                      }}
                    >
                      <Check size={15} />
                      Accepted
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {/* Tab 2: Custom Builder */}
      {tab === 'builder' && (
        <div
          className="mm-card"
          style={{
            background: 'var(--cream)',
            color: 'var(--ink)',
            borderRadius: 18,
            padding: 14,
            border: '1px solid rgba(200,162,82,0.4)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* Side A & Side B pickers (supports any two players trading, incl. Lucy ↔ Jay) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', opacity: 0.65, marginBottom: 5 }}>
                From (Side A)
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {activeAll.map((pl) => {
                  const selected = pl.id === fromPlayer?.id;
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        if (pl.id === fromPlayer?.id) return;
                        setFromId(pl.id);
                        setOfferingIds([]);
                        setOfferGoojf(0);
                        setSignedCash(0);
                        setMortgagedChoices({});
                        if (partnerId === pl.id) {
                          const nextB = activeAll.find((x) => x.id !== pl.id);
                          setPartnerId(nextB?.id ?? '');
                          setRequestingIds([]);
                          setRequestGoojf(0);
                        }
                      }}
                      style={{
                        minHeight: 38,
                        padding: '0 10px',
                        borderRadius: 10,
                        border: selected ? `2px solid ${pl.colour}` : '1px solid rgba(18,49,36,0.2)',
                        background: selected ? pl.colour : '#fffdf9',
                        color: selected ? '#f7f2e7' : '#14261c',
                        fontWeight: 800,
                        fontSize: 12,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span>{pl.token}</span>
                      <span>{pl.name}</span>
                      <span style={{ opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>£{pl.cash}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', opacity: 0.65, marginBottom: 5 }}>
                With (Side B)
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {partners.map((opp) => {
                  const selected = opp.id === activePartner?.id;
                  return (
                    <button
                      key={opp.id}
                      type="button"
                      onClick={() => {
                        if (opp.id === activePartner?.id) return;
                        setPartnerId(opp.id);
                        setRequestingIds([]);
                        setRequestGoojf(0);
                        setSignedCash(0);
                        setMortgagedChoices({});
                      }}
                      style={{
                        minHeight: 38,
                        padding: '0 10px',
                        borderRadius: 10,
                        border: selected ? `2px solid ${opp.colour}` : '1px solid rgba(18,49,36,0.2)',
                        background: selected ? opp.colour : '#fffdf9',
                        color: selected ? '#f7f2e7' : '#14261c',
                        fontWeight: 800,
                        fontSize: 12,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span>{opp.token}</span>
                      <span>{opp.name}</span>
                      <span style={{ opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>£{opp.cash}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Two-sided Property Pills */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {[
              { label: `${fromPlayer.id === viewerId ? 'You' : fromPlayer.name} Give${fromPlayer.id === viewerId ? '' : 's'}`, ids: fromProps, selected: offeringIds, side: 'offer' as const, goojfMax: fromPlayer.goojfCards, goojfVal: offerGoojf, setGoojf: setOfferGoojf },
              { label: `${activePartner?.name ?? 'They'} Gives`, ids: partnerProps, selected: requestingIds, side: 'request' as const, goojfMax: activePartner?.goojfCards ?? 0, goojfVal: requestGoojf, setGoojf: setRequestGoojf },
            ].map((col) => (
              <div
                key={col.side}
                style={{
                  padding: 9,
                  borderRadius: 12,
                  background: '#efe7d6',
                  border: '1px solid rgba(18,49,36,0.12)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 800 }}>{col.label}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 190, overflowY: 'auto' }}>
                  {col.ids.length === 0 ? (
                    <span style={{ fontSize: 11, opacity: 0.6 }}>No deeds</span>
                  ) : (
                    col.ids.map((id) => {
                      const sp = getSpace(id);
                      const isMort = state.ownership[id]?.mortgaged;
                      const blocked = sp.group && isColourGroup(sp.group) && groupHasBuildings(state, sp.group);
                      const active = col.selected.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          disabled={Boolean(blocked)}
                          title={blocked ? `Sell buildings on ${GROUP_LABELS[sp.group!]} first` : sp.name}
                          onClick={() => toggleProp(id, col.side)}
                          style={{
                            minHeight: 36,
                            padding: '4px 7px',
                            borderRadius: 8,
                            border: active ? '2px solid #165b3d' : '1px solid rgba(18,49,36,0.14)',
                            background: active ? 'rgba(22,91,61,0.16)' : '#fffdf9',
                            color: '#14261c',
                            opacity: blocked ? 0.45 : 1,
                            cursor: blocked ? 'not-allowed' : 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            textAlign: 'left',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          <span
                            style={{
                              width: 7,
                              height: 20,
                              borderRadius: 3,
                              background: sp.colourHex ?? '#2c2e33',
                              flexShrink: 0,
                            }}
                          />
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {sp.shortName}
                          </span>
                          {isMort && <span style={{ fontSize: 9.5, color: '#9f2b2b', fontWeight: 800 }}>M</span>}
                        </button>
                      );
                    })
                  )}
                </div>
                {col.goojfMax > 0 && (
                  <button
                    type="button"
                    onClick={() => col.setGoojf(col.goojfVal > 0 ? 0 : 1)}
                    style={{
                      minHeight: 34,
                      borderRadius: 8,
                      border: col.goojfVal > 0 ? '1.5px solid #8f6c22' : '1px solid rgba(18,49,36,0.2)',
                      background: col.goojfVal > 0 ? 'rgba(200,162,82,0.22)' : '#fffdf9',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {col.goojfVal > 0 ? '✓ ' : ''}GOOJF Card
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* 10% UK Mortgaged Transfer Choice */}
          {selectedMortgagedIds.length > 0 && (
            <div
              style={{
                padding: 10,
                borderRadius: 12,
                background: 'rgba(200,162,82,0.14)',
                border: '1px solid rgba(200,162,82,0.5)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 800 }}>
                UK 10% Mortgaged Transfer Choice (saves 5% if lifted immediately)
              </div>
              {selectedMortgagedIds.map((id) => {
                const sp = getSpace(id);
                const choice = mortgagedChoices[id] ?? 'unmortgage_now';
                return (
                  <div
                    key={id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ fontWeight: 700 }}>{sp.shortName}</span>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button
                        type="button"
                        onClick={() => setMortgagedChoices((p) => ({ ...p, [id]: 'unmortgage_now' }))}
                        style={{
                          minHeight: 32,
                          padding: '0 8px',
                          borderRadius: 7,
                          border: 'none',
                          background: choice === 'unmortgage_now' ? '#165b3d' : '#e6dfd0',
                          color: choice === 'unmortgage_now' ? '#f7f2e7' : '#14261c',
                          fontWeight: 700,
                          fontSize: 11,
                          cursor: 'pointer',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        Unmortgage £{unmortgageCost(sp)}
                      </button>
                      <button
                        type="button"
                        onClick={() => setMortgagedChoices((p) => ({ ...p, [id]: 'keep_mortgaged' }))}
                        style={{
                          minHeight: 32,
                          padding: '0 8px',
                          borderRadius: 7,
                          border: 'none',
                          background: choice === 'keep_mortgaged' ? '#8f6c22' : '#e6dfd0',
                          color: choice === 'keep_mortgaged' ? '#fffdf9' : '#14261c',
                          fontWeight: 700,
                          fontSize: 11,
                          cursor: 'pointer',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        Keep £{mortgageTransferFee(sp)}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Win-Win Cash Sweetener Frontier Slider */}
          <div
            style={{
              padding: 11,
              borderRadius: 12,
              background: '#fffdf9',
              border: '1px solid rgba(18,49,36,0.16)',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <TrendingUp size={14} />
                Win-Win Cash Frontier
              </span>
              <strong style={{ fontSize: 14, color: signedCash > 0 ? '#9f2b2b' : signedCash < 0 ? '#165b3d' : '#14261c' }}>
                {signedCash > 0
                  ? `${fromPlayer.id === viewerId ? 'You pay' : `${fromPlayer.name} pays`} £${signedCash}`
                  : signedCash < 0
                    ? `${activePartner?.name ?? 'They'} pay${activePartner ? 's' : ''} £${Math.abs(signedCash)}`
                    : 'No cash'}
              </strong>
            </div>
            <input
              type="range"
              min={sliderMin}
              max={sliderMax}
              step={5}
              value={signedCash}
              onChange={(e) => setSignedCash(Number(e.target.value))}
              style={{ width: '100%', accentColor: '#123124' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, opacity: 0.78, flexWrap: 'wrap', gap: 4 }}>
              <span>Min: {frontier.minCash >= 0 ? `£${frontier.minCash}` : `-£${Math.abs(frontier.minCash)}`}</span>
              <button
                type="button"
                onClick={() => setSignedCash(frontier.fairSplitCash)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  fontSize: 10.5,
                  fontWeight: 800,
                  color: '#1e4e82',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                Fair £{frontier.fairSplitCash}
              </button>
              <button
                type="button"
                onClick={() => setSignedCash(frontier.recommendedCash)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  fontSize: 10.5,
                  fontWeight: 800,
                  color: '#165b3d',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                Best £{frontier.recommendedCash}
              </button>
              <span>Max: £{frontier.maxCash}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
              {[-100, -25, 25, 100].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSignedCash((v) => v + d)}
                  style={{
                    minHeight: 34,
                    borderRadius: 8,
                    border: '1px solid rgba(18,49,36,0.18)',
                    background: '#efe7d6',
                    color: '#14261c',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {d > 0 ? `+£${d}` : `-£${Math.abs(d)}`}
                </button>
              ))}
            </div>
          </div>

          {/* Live Readout & Acceptance Gauge */}
          {(() => {
            const verdictMeta: Record<
              typeof evaluation.verdict,
              { label: string; bg: string; color: string }
            > = {
              smash_accept: { label: 'SMASH ACCEPT', bg: '#16a34a', color: '#ffffff' },
              strong_yes: { label: 'STRONG YES', bg: '#15803d', color: '#f7f2e7' },
              fair: { label: 'FAIR DEAL', bg: '#c8a252', color: '#12241b' },
              slightly_worse: { label: 'SLIGHTLY WORSE', bg: '#b45309', color: '#fffdf9' },
              decline: { label: 'DECLINE', bg: '#b91c1c', color: '#ffffff' },
            };
            const vm = hasAnyItem ? verdictMeta[evaluation.verdict] : null;
            return (
              <div
                style={{
                  padding: 12,
                  borderRadius: 13,
                  background: '#123124',
                  color: '#f7f2e7',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                {vm && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '3px 10px',
                        borderRadius: 999,
                        background: vm.bg,
                        color: vm.color,
                        fontSize: 11,
                        fontWeight: 900,
                        letterSpacing: '0.05em',
                      }}
                    >
                      {vm.label}
                    </span>
                    <span style={{ fontSize: 11.5, opacity: 0.9, flex: '1 1 160px', textAlign: 'right' }}>
                      {evaluation.summary}
                    </span>
                  </div>
                )}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontVariantNumeric: 'tabular-nums' }}>
              <div>
                <div style={{ fontSize: 10.5, opacity: 0.72 }}>{fromPlayer.id === viewerId ? 'Your' : `${fromPlayer.name}'s`} ΔWin%</div>
                <div style={{ fontSize: 19, fontWeight: 800, color: evaluation.netWinProbDeltaFrom >= 0 ? '#7ae0aa' : '#f29b9b' }}>
                  {evaluation.netWinProbDeltaFrom >= 0 ? '+' : ''}
                  {(evaluation.netWinProbDeltaFrom * 100).toFixed(1)}%
                </div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 10.5, opacity: 0.72 }}>{activePartner ? `${activePartner.name}'s` : 'Their'} ΔWin%</div>
                <div style={{ fontSize: 17, fontWeight: 800, color: '#e2c27a' }}>
                  {evaluation.netWinProbDeltaTo >= 0 ? '+' : ''}
                  {(evaluation.netWinProbDeltaTo * 100).toFixed(1)}%
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 10.5, opacity: 0.72 }}>Accept Odds</div>
                <div style={{ fontSize: 19, fontWeight: 800, color: acceptPct >= 60 ? '#7ae0aa' : acceptPct >= 40 ? '#e2c27a' : '#f29b9b' }}>
                  {acceptPct}%
                </div>
              </div>
            </div>

            <div style={{ height: 7, borderRadius: 999, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${acceptPct}%`,
                  height: '100%',
                  background: acceptPct >= 60 ? '#3ecf8e' : acceptPct >= 40 ? '#e2c27a' : '#e05a5a',
                  transition: 'width 180ms ease',
                }}
              />
            </div>

            <div style={{ fontSize: 11.5, opacity: 0.9, display: 'flex', alignItems: 'flex-start', gap: 6, lineHeight: 1.38 }}>
              <Sparkles size={14} style={{ flexShrink: 0, marginTop: 2, color: '#e2c27a' }} />
              <span>{activePartner ? getCoachingCue(activePartner, 'trade') : evaluation.summary}</span>
            </div>

            {evaluation.warnings.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {evaluation.warnings.map((w, i) => (
                  <div key={i} style={{ fontSize: 11, color: '#ffd08a', display: 'flex', alignItems: 'flex-start', gap: 5 }}>
                    <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
            );
          })()}

          {/* Actions */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 8 }}>
            <button
              type="button"
              disabled={!activePartner}
              onClick={() => {
                if (!activePartner) return;
                onRejectTrade(
                  fromPlayer.id,
                  activePartner.id,
                  evaluation.toBreakdown.effectiveValue - evaluation.fromBreakdown.effectiveValue,
                  `Declined trade proposal (${acceptPct}% est. odds)`,
                );
              }}
              style={{
                minHeight: 46,
                borderRadius: 11,
                border: '1px solid rgba(159,43,43,0.45)',
                background: 'rgba(159,43,43,0.08)',
                color: '#7a1c1c',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
              }}
            >
              <ThumbsDown size={15} />
              They Declined
            </button>
            <button
              type="button"
              disabled={!hasAnyItem || !activePartner}
              onClick={() => {
                if (!activePartner) return;
                onExecuteTrade(
                  cleanProposal,
                  evaluation.toBreakdown.effectiveValue - evaluation.fromBreakdown.effectiveValue,
                );
                setOfferingIds([]);
                setRequestingIds([]);
                setSignedCash(0);
                setOfferGoojf(0);
                setRequestGoojf(0);
              }}
              style={{
                minHeight: 46,
                borderRadius: 11,
                border: 'none',
                background: hasAnyItem ? '#165b3d' : '#9aa8a0',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 13.5,
                cursor: hasAnyItem ? 'pointer' : 'not-allowed',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
              }}
            >
              <ArrowLeftRight size={15} />
              Execute Trade
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
