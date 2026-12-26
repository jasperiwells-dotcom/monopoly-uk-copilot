import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  X,
} from 'lucide-react';
import type { AdvisorVerdict, SuggestedAction, TradeProposal } from '../types/game.ts';

export interface HeroAdvisorAlert {
  id: string;
  tone: 'amber' | 'crimson' | 'emerald' | 'navy';
  title: string;
  detail: string;
}

export interface HeroAdvisorProps {
  verdict: AdvisorVerdict;
  alerts?: HeroAdvisorAlert[];
  onPrimaryAction?: () => void;
  onExecuteSuggestion?: (action: SuggestedAction) => void;
  onDismissSuggestion?: (action: SuggestedAction) => void;
  onTweakTrade?: (proposal: TradeProposal) => void;
}

function formatWinDelta(delta: number): string {
  const pts = delta * 100;
  if (Math.abs(pts) < 0.05) return '0.0% Win';
  return `${pts > 0 ? '+' : ''}${pts.toFixed(1)}% Win`;
}

function AlertIcon({ tone }: { tone: HeroAdvisorAlert['tone'] }) {
  if (tone === 'crimson') return <ShieldAlert size={12} aria-hidden="true" />;
  if (tone === 'amber') return <AlertTriangle size={12} aria-hidden="true" />;
  if (tone === 'emerald') return <Sparkles size={12} aria-hidden="true" />;
  return <Info size={12} aria-hidden="true" />;
}

export function HeroAdvisor({
  verdict,
  alerts,
  onPrimaryAction,
  onExecuteSuggestion,
  onDismissSuggestion,
  onTweakTrade,
}: HeroAdvisorProps) {
  const [showMath, setShowMath] = useState(false);
  const [activeAlertId, setActiveAlertId] = useState<string | null>(null);

  const hasMath = verdict.mathBreakdown.length > 0;
  const activeAlert = alerts?.find((a) => a.id === activeAlertId) ?? null;

  const badgeClass = `mm-pill mm-pill-${verdict.badgeTone}`;
  const cardClass = `mm-card mm-hero mm-hero-${verdict.badgeTone}`;
  const hasDelta = verdict.winProbDelta !== undefined;
  const deltaPositive = (verdict.winProbDelta ?? 0) >= 0;
  const sug = verdict.suggestedAction;

  return (
    <article className={cardClass} aria-label="Mayfair Mind Advisor Verdict">
      <div className="mm-stack" style={{ gap: 9 }}>
        <div className="mm-between" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <div className="mm-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className={badgeClass}>{verdict.badge}</span>
            {hasDelta && (
              <span
                className={`mm-pill mm-num ${
                  Math.abs((verdict.winProbDelta ?? 0) * 100) < 0.05
                    ? 'mm-pill-neutral'
                    : deltaPositive
                      ? 'mm-pill-emerald'
                      : 'mm-pill-crimson'
                }`}
              >
                {formatWinDelta(verdict.winProbDelta ?? 0)}
              </span>
            )}
          </div>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              color: 'var(--ink-soft)',
            }}
          >
            Advisor
          </span>
        </div>

        <div className="mm-stack-sm" style={{ gap: 4 }}>
          <h2 className="mm-hero-headline">{verdict.headline}</h2>
          <p className="mm-hero-summary">{verdict.summary}</p>
        </div>

        {alerts && alerts.length > 0 && (
          <div className="mm-stack-sm" style={{ gap: 6 }}>
            <div className="mm-row-wrap">
              {alerts.map((alert) => {
                const isOpen = alert.id === activeAlertId;
                return (
                  <button
                    key={alert.id}
                    type="button"
                    className={`mm-alert-chip mm-pill-${alert.tone}`}
                    style={{
                      outline: isOpen ? '2px solid var(--brass)' : 'none',
                      outlineOffset: 1,
                    }}
                    onClick={() => setActiveAlertId((curr) => (curr === alert.id ? null : alert.id))}
                    aria-expanded={isOpen}
                  >
                    <AlertIcon tone={alert.tone} />
                    <span>{alert.title}</span>
                  </button>
                );
              })}
            </div>
            {activeAlert && (
              <div className="mm-alert-detail" role="status">
                <strong>{activeAlert.title}: </strong>
                <span>{activeAlert.detail}</span>
              </div>
            )}
          </div>
        )}

        {(sug || onPrimaryAction || hasMath) && (
          <div className="mm-row" style={{ gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
            {sug && onExecuteSuggestion && onDismissSuggestion ? (
              <>
                <button
                  type="button"
                  className="mm-btn mm-btn-primary"
                  style={{ flex: '1 1 130px', minHeight: 46 }}
                  onClick={() => onExecuteSuggestion(sug)}
                >
                  <Check size={16} aria-hidden="true" />
                  <span>
                    {sug.kind === 'trade'
                      ? 'Accepted'
                      : sug.kind === 'build'
                        ? `Build £${sug.cost}`
                        : `Lift £${sug.cost}`}
                  </span>
                </button>
                <button
                  type="button"
                  className="mm-btn mm-btn-ghost"
                  style={{
                    minHeight: 46,
                    border: '1px solid rgba(159,43,43,0.4)',
                    color: '#8a1e1e',
                    background: 'rgba(159,43,43,0.07)',
                    flex: '0 1 auto',
                  }}
                  onClick={() => onDismissSuggestion(sug)}
                >
                  {sug.kind === 'trade' ? <ThumbsDown size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}
                  <span>{sug.kind === 'trade' ? 'Declined' : 'Skip'}</span>
                </button>
                {sug.kind === 'trade' && onTweakTrade && (
                  <button
                    type="button"
                    className="mm-btn mm-btn-ghost"
                    style={{
                      minHeight: 46,
                      border: '1px solid var(--cream-border-strong)',
                    }}
                    onClick={() => onTweakTrade(sug.proposal)}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    <span>Tweak</span>
                  </button>
                )}
              </>
            ) : (
              onPrimaryAction &&
              verdict.actionLabel && (
                <button
                  type="button"
                  className="mm-btn mm-btn-primary"
                  style={{ flex: '1 1 160px', minHeight: 46 }}
                  onClick={onPrimaryAction}
                >
                  <span>{verdict.actionLabel}</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              )
            )}

            {hasMath && (
              <button
                type="button"
                className="mm-btn mm-btn-ghost"
                style={{
                  minHeight: 46,
                  border: '1px solid var(--cream-border-strong)',
                  flex: '0 0 auto',
                }}
                onClick={() => setShowMath((v) => !v)}
                aria-expanded={showMath}
              >
                <Calculator size={14} aria-hidden="true" />
                <span>Math</span>
                {showMath ? (
                  <ChevronUp size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        )}

        {hasMath && showMath && (
          <div className="mm-math-drawer" role="region" aria-label="Mathematical breakdown">
            {verdict.mathBreakdown.map((item, idx) => {
              const toneClass = item.tone ? `mm-tone-${item.tone}` : 'mm-tone-neutral';
              return (
                <div key={`${item.label}-${idx}`} className="mm-math-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="mm-math-label">{item.label}</div>
                    {item.detail && <div className="mm-math-detail">{item.detail}</div>}
                  </div>
                  <div className={`mm-math-value mm-num ${toneClass}`}>{item.value}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}
