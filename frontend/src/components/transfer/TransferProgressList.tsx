import { useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Loader2, X, XCircle } from 'lucide-react';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useTransferStore } from '../../stores/useTransferStore';
import type { TransferProgress, TransferStatus } from '../../types/transfer.types';
import { formatBytes, formatEta, formatSpeed } from '../../utils/formatters';
import { useI18n } from '../../i18n/I18nContext';
import { format, type AppTranslations } from '../../i18n/translations';
import { cn } from '../../utils/cn';

const FINISHED_STATUSES: readonly TransferStatus[] = ['completed', 'cancelled', 'failed'];
/** Status changes read out by the live region. */
const ANNOUNCED_STATUSES: readonly TransferStatus[] = ['saving', ...FINISHED_STATUSES];

function statusLabel(status: TransferStatus, t: AppTranslations): string {
  switch (status) {
    case 'completed':
      return t.transfers.statusCompleted;
    case 'cancelled':
      return t.transfers.statusCancelled;
    case 'failed':
      return t.transfers.statusFailed;
    case 'pending_approval':
    case 'idle':
      return t.transfers.statusWaitingApproval;
    case 'queued':
      return t.transfers.statusQueued;
    case 'saving':
      return t.transfers.statusSaving;
    case 'transferring':
      return '';
  }
}

/** Announces transfers that just finished through one polite live region. */
function useFinishedAnnouncement(transfers: Record<string, TransferProgress>, t: AppTranslations): string {
  const [previous, setPrevious] = useState<Record<string, TransferProgress>>({});
  const [announcement, setAnnouncement] = useState('');

  // Compared during render, not in an effect, so the announcement does not need a second render.
  if (transfers !== previous) {
    setPrevious(transfers);
    const finished: string[] = [];
    for (const transfer of Object.values(transfers)) {
      const before: TransferStatus | undefined = previous[transfer.fileId]?.status;
      if (before !== transfer.status && ANNOUNCED_STATUSES.includes(transfer.status)) {
        const error = transfer.errorKey ? ` ${t.errors[transfer.errorKey]}` : '';
        finished.push(`${transfer.name}: ${statusLabel(transfer.status, t)}.${error}`);
      }
    }
    if (finished.length > 0) {
      setAnnouncement(finished.join(' '));
    }
  }

  return announcement;
}

function TransferRow({ item }: { readonly item: TransferProgress }) {
  const cancelTransfer = useTransferStore((s) => s.cancelTransfer);
  const { t } = useI18n();
  const nameId = `transfer-${item.fileId}`;

  const isUpload = item.direction === 'upload';
  const showReconnecting = useConnectionStore((s) => s.showReconnecting);
  const isTransferring = item.status === 'transferring';
  const isPaused = isTransferring && showReconnecting;
  const isActive = isTransferring || item.status === 'pending_approval' || item.status === 'queued';
  const DirectionIcon = isUpload ? ArrowUp : ArrowDown;

  return (
    <li className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-950 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <DirectionIcon aria-hidden="true" className={cn('size-4 shrink-0', isUpload ? 'text-blue-400' : 'text-emerald-400')} />
          <div className="min-w-0">
            <p id={nameId} className="truncate text-xs font-semibold text-slate-200">
              <span className="sr-only">{isUpload ? t.transfers.sending : t.transfers.receiving}: </span>
              {item.name}
            </p>
            <p className="font-mono text-[11px] text-slate-400">
              {format(t.transfers.bytesProgress, {
                done: formatBytes(item.transferredBytes),
                total: formatBytes(item.totalBytes),
              })}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {isTransferring ? (
            <div className="text-right">
              <span className="font-mono text-xs font-semibold text-indigo-400">{item.percent}%</span>
              {isPaused ? (
                <p className="text-[11px] text-amber-400">{t.transfers.statusPaused}</p>
              ) : (
                <p className="flex justify-end gap-2 text-[11px] text-slate-400">
                  <span>{formatSpeed(item.speedBytesPerSec)}</span>
                  <span>{format(t.transfers.timeLeft, { time: formatEta(item.etaSeconds) })}</span>
                </p>
              )}
            </div>
          ) : (
            <span
              className={cn(
                'flex items-center gap-1 text-xs font-medium',
                item.status === 'completed' && 'text-emerald-400',
                item.status === 'failed' && 'text-red-400',
                (item.status === 'cancelled' || item.status === 'queued') && 'text-slate-400',
                (item.status === 'pending_approval' || item.status === 'saving') && 'text-amber-400'
              )}
            >
              {item.status === 'completed' ? <CheckCircle2 aria-hidden="true" className="size-3.5" /> : null}
              {item.status === 'failed' || item.status === 'cancelled' ? <XCircle aria-hidden="true" className="size-3.5" /> : null}
              {item.status === 'pending_approval' || item.status === 'saving' ? (
                <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
              ) : null}
              {statusLabel(item.status, t)}
            </span>
          )}

          {isActive ? (
            <button
              type="button"
              onClick={() => cancelTransfer(item.fileId)}
              aria-label={format(t.transfers.cancel, { name: item.name })}
              className="flex size-7 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-400 transition hover:bg-slate-800 hover:text-red-400"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {item.errorKey ? <p className="text-[11px] text-red-300">{t.errors[item.errorKey]}</p> : null}

      <progress
        className={cn(
          'transfer-progress',
          item.status === 'completed' && '[--progress-color:var(--color-emerald-500)]',
          (item.status === 'failed' || item.status === 'cancelled') && '[--progress-color:var(--color-slate-600)]'
        )}
        max={100}
        value={item.percent}
        aria-labelledby={nameId}
      />
    </li>
  );
}

export function TransferProgressList() {
  const transfers = useTransferStore((s) => s.transfers);
  const clearFinished = useTransferStore((s) => s.clearFinished);
  const { t } = useI18n();
  const transferList = Object.values(transfers);
  const announcement = useFinishedAnnouncement(transfers, t);

  const hasFinished = transferList.some((item) => FINISHED_STATUSES.includes(item.status));

  return (
    <>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {transferList.length > 0 ? (
        <section aria-labelledby="transfers-title" className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
          <div className="flex items-center justify-between">
            <h2 id="transfers-title" className="text-base font-semibold">
              {t.transfers.title} ({transferList.length})
            </h2>
            {hasFinished ? (
              <button
                type="button"
                onClick={clearFinished}
                className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700"
              >
                {t.transfers.clearFinished}
              </button>
            ) : null}
          </div>

          <ul className="space-y-3">
            {transferList.map((item) => (
              <TransferRow key={item.fileId} item={item} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
