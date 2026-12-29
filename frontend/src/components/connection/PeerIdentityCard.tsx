import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Loader2, Share2 } from 'lucide-react';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useI18n } from '../../i18n/I18nContext';
import { logger } from '../../utils/logger';
import { cn } from '../../utils/cn';
import { buildAliasLink } from '../../utils/aliasLink';

/** Key into the `identity` translations. */
type Feedback = 'copied' | 'copyFailed' | 'linkCopied' | 'shareFailed';

const FEEDBACK_MS = 1500;

export function PeerIdentityCard() {
  const displayName = useConnectionStore((s) => s.displayName);
  const connectionState = useConnectionStore((s) => s.connectionState);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const feedbackTimer = useRef<number | null>(null);
  const { t } = useI18n();

  useEffect(() => {
    return () => {
      if (feedbackTimer.current) window.clearTimeout(feedbackTimer.current);
    };
  }, []);

  const showFeedback = (next: Feedback | null) => {
    if (feedbackTimer.current) window.clearTimeout(feedbackTimer.current);
    setFeedback(next);
    if (next) feedbackTimer.current = window.setTimeout(() => setFeedback(null), FEEDBACK_MS);
  };

  const handleCopy = async () => {
    if (!displayName) return;
    showFeedback(null);
    try {
      await navigator.clipboard.writeText(displayName);
      showFeedback('copied');
    } catch (err) {
      logger.warn('[Identity] Clipboard write failed:', err);
      showFeedback('copyFailed');
    }
  };

  const handleShare = async () => {
    if (!displayName) return;
    showFeedback(null);
    const url = buildAliasLink(window.location.origin, displayName);
    try {
      // Share menu only on phones and tablets; on a computer the link is just copied.
      if (typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ url });
      } else {
        await navigator.clipboard.writeText(url);
        showFeedback('linkCopied');
      }
    } catch (err) {
      // The user closed the share menu.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      logger.warn('[Identity] Sharing the alias link failed:', err);
      showFeedback('shareFailed');
    }
  };

  const isOnline = connectionState === 'connected';
  const statusLabel = isOnline ? t.identity.online : connectionState === 'connecting' ? t.identity.connecting : t.identity.offline;

  return (
    <section
      aria-labelledby="identity-title"
      className="flex flex-col items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:flex-row sm:items-center"
    >
      <div>
        <h2 id="identity-title" className="text-xs font-medium text-slate-400">
          {t.identity.title}
        </h2>
        {displayName ? (
          <p className="font-mono text-sm font-semibold tracking-wide">{displayName}</p>
        ) : (
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
            <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
            {t.identity.connecting}
          </p>
        )}
      </div>

      <div className="flex w-full flex-wrap items-center justify-end gap-3 sm:w-auto">
        <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs text-slate-400">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 rounded-full',
              isOnline ? 'bg-emerald-500' : connectionState === 'connecting' ? 'bg-amber-500 motion-safe:animate-pulse' : 'bg-red-500'
            )}
          />
          <span>{statusLabel}</span>
        </div>

        {displayName ? (
          <div className="relative flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              aria-label={t.identity.copyAriaLabel}
              className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              {feedback === 'copied' ? (
                <Check aria-hidden="true" className="size-3.5 text-emerald-400" />
              ) : (
                <Copy aria-hidden="true" className="size-3.5" />
              )}
              <span>{t.identity.copyButton}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleShare()}
              aria-label={t.identity.shareAriaLabel}
              className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              {feedback === 'linkCopied' ? (
                <Check aria-hidden="true" className="size-3.5 text-emerald-400" />
              ) : (
                <Share2 aria-hidden="true" className="size-3.5" />
              )}
              <span>{t.identity.shareButton}</span>
            </button>
            {/* Live region outside the buttons: a button's children are not reliably announced */}
            <span
              role="status"
              className={cn(
                'absolute top-full right-0 z-10 mt-2 text-xs whitespace-nowrap',
                feedback ? 'rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5' : null,
                feedback === 'copyFailed' || feedback === 'shareFailed' ? 'text-red-400' : 'text-emerald-400'
              )}
            >
              {feedback ? t.identity[feedback] : ''}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
