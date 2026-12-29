import { useId, useState } from 'react';
import { FileIcon } from 'lucide-react';
import { useTransferStore, type OfferStorage, type ReceiveDestination } from '../../stores/useTransferStore';
import type { TransferOfferPayload } from '../../types/transfer.types';
import { formatBytes } from '../../utils/formatters';
import { useI18n } from '../../i18n/I18nContext';
import { format } from '../../i18n/translations';
import { logger } from '../../utils/logger';
import { Modal } from '../ui/Modal';

/** Files buffered in memory above this size can exhaust the tab (about 2x at completion). */
const MEMORY_WARNING_BYTES = 1024 ** 3;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** The destination can be chosen when files go to OPFS and the browser has the save dialog. */
function canChooseDestination(storage: OfferStorage | null): boolean {
  return storage?.mode === 'opfs' && window.isSecureContext && typeof window.showSaveFilePicker === 'function';
}

export function IncomingTransferModal() {
  const pendingOffer = useTransferStore((s) => s.pendingOffer);
  const rejectOffer = useTransferStore((s) => s.rejectOffer);
  const { t } = useI18n();

  const reject = () => {
    if (pendingOffer) rejectOffer(pendingOffer.offerId);
  };

  return (
    <Modal open={pendingOffer !== null} title={t.incomingTransfer.title} onDismiss={reject}>
      {pendingOffer ? <OfferPrompt key={pendingOffer.offerId} offer={pendingOffer} onReject={reject} /> : null}
    </Modal>
  );
}

interface OfferPromptProps {
  readonly offer: TransferOfferPayload;
  readonly onReject: () => void;
}

function OfferPrompt({ offer, onReject }: OfferPromptProps) {
  const storage = useTransferStore((s) => s.offerStorage);
  const acceptOffer = useTransferStore((s) => s.acceptOffer);
  const rejectOffer = useTransferStore((s) => s.rejectOffer);
  const { t } = useI18n();
  const perFileId = useId();
  const [acceptFailed, setAcceptFailed] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [perFile, setPerFile] = useState(false);
  const [perFileHandles, setPerFileHandles] = useState<(FileSystemFileHandle | null)[]>(() => offer.files.map(() => null));

  const filesCount = offer.files.length;
  const chooseDestination = canChooseDestination(storage);
  const canPickFolder = typeof window.showDirectoryPicker === 'function';
  // Per-file destinations are the only choice for a batch when the folder picker is missing.
  const usePerFile = chooseDestination && filesCount > 1 && (perFile || !canPickFolder);
  const missingDestination = usePerFile && perFileHandles.some((handle) => handle === null);

  const senderName = offer.senderName || t.incomingTransfer.unknownSender;
  const summary =
    filesCount === 1
      ? format(t.incomingTransfer.wantsToSendSingular, { name: senderName })
      : format(t.incomingTransfer.wantsToSendPlural, { name: senderName, count: filesCount });
  const largeMemoryFiles = storage?.mode === 'memory' ? offer.files.filter((file) => file.size > MEMORY_WARNING_BYTES) : [];

  let storageNote: string | null = null;
  if (storage) {
    if (!chooseDestination) storageNote = t.incomingTransfer.saveAsDownload;
    else if (usePerFile) storageNote = t.incomingTransfer.saveToChosenFiles;
    else if (filesCount > 1) storageNote = t.incomingTransfer.saveToChosenFolder;
    else storageNote = t.incomingTransfer.saveToChosenFile;
  }
  // Browsers do not report real free disk space, so there is no check: show what is needed.
  // With OPFS each file is on disk twice until it is copied or downloaded.
  const diskNeeded = storage ? offer.totalBytes * (storage.mode === 'opfs' ? 2 : 1) : null;

  const reportPickerError = (err: unknown) => {
    logger.error('[Transfer] Could not open the destination dialog:', err);
    setAcceptFailed(true);
  };

  // Each dialog needs its own click: the browser allows one picker per user activation.
  const chooseFileDestination = async (index: number) => {
    const file = offer.files[index];
    if (!file || !window.showSaveFilePicker) return;
    setAcceptFailed(false);
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: file.name });
      setPerFileHandles((handles) => handles.map((current, i) => (i === index ? handle : current)));
    } catch (err) {
      // Cancelling one file's dialog only leaves that file without a destination.
      if (!isAbortError(err)) reportPickerError(err);
    }
  };

  /** Opens the dialog the accept click needs. Returns null when the user cancelled it. */
  const pickDestination = async (): Promise<ReceiveDestination | null> => {
    if (!chooseDestination) return { kind: 'none' };
    if (usePerFile) {
      const handles = perFileHandles.filter((handle) => handle !== null);
      return { kind: 'perFile', handles };
    }
    try {
      if (filesCount === 1 && window.showSaveFilePicker) {
        return { kind: 'file', handle: await window.showSaveFilePicker({ suggestedName: offer.files[0]?.name }) };
      }
      if (window.showDirectoryPicker) {
        // readwrite now, inside the click, so the copy does not need a second permission prompt.
        return { kind: 'folder', handle: await window.showDirectoryPicker({ mode: 'readwrite' }) };
      }
    } catch (err) {
      if (isAbortError(err)) return null;
      throw err;
    }
    return { kind: 'none' };
  };

  // The picker needs the click's user activation: open it before any other await.
  const handleAccept = async () => {
    setAcceptFailed(false);
    setIsAccepting(true);
    try {
      const destination = await pickDestination();
      if (!destination) {
        // Cancelling the save dialog or folder picker rejects the offer (storage-writer spec).
        rejectOffer(offer.offerId, 'File destination selection cancelled by user');
        return;
      }
      await acceptOffer(offer.offerId, destination);
    } catch (err) {
      logger.error('[Transfer] Could not accept offer:', err);
      setAcceptFailed(true);
    } finally {
      setIsAccepting(false);
    }
  };

  const acceptDisabled = isAccepting || storage === null || missingDestination;

  return (
    <>
      <p className="text-sm text-slate-300">{summary}</p>

      <ul className="max-h-48 space-y-2 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70 p-2">
        {offer.files.map((file, index) => {
          const handle = perFileHandles[index];
          return (
            <li
              key={file.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <FileIcon aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
                <span className="truncate font-medium text-slate-200">{file.name}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="font-mono text-slate-400">{formatBytes(file.size)}</span>
                {usePerFile ? (
                  <button
                    type="button"
                    onClick={() => void chooseFileDestination(index)}
                    aria-label={format(t.incomingTransfer.chooseDestinationFor, { name: file.name })}
                    className="max-w-32 cursor-pointer truncate rounded-md border border-slate-700 bg-slate-800 px-2 py-1 font-medium text-slate-300 transition hover:bg-slate-700"
                  >
                    {handle ? handle.name : t.incomingTransfer.chooseDestination}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="space-y-2 text-xs">
        <p className="flex items-center justify-between">
          <span className="text-slate-400">{t.incomingTransfer.totalSize}</span>
          <span className="font-mono font-semibold text-slate-200">{formatBytes(offer.totalBytes)}</span>
        </p>
        {diskNeeded !== null ? (
          <p className="flex items-center justify-between">
            <span className="text-slate-400">{t.incomingTransfer.diskSpaceNeeded}</span>
            <span className="font-mono font-semibold text-slate-200">{formatBytes(diskNeeded)}</span>
          </p>
        ) : null}
        {chooseDestination && filesCount > 1 && canPickFolder ? (
          <p className="flex items-center gap-2">
            <input
              id={perFileId}
              type="checkbox"
              checked={perFile}
              onChange={(event) => setPerFile(event.target.checked)}
              className="size-4 accent-indigo-500"
            />
            <label htmlFor={perFileId} className="text-slate-300">
              {t.incomingTransfer.perFileDestinations}
            </label>
          </p>
        ) : null}
        {storageNote ? <p className="text-slate-400">{storageNote}</p> : null}
        {largeMemoryFiles.length > 0 ? (
          <p className="font-medium text-amber-300">
            {format(t.incomingTransfer.memoryWarning, {
              files: largeMemoryFiles.map((file) => `${file.name} (${formatBytes(file.size)})`).join(', '),
            })}
          </p>
        ) : null}
      </div>

      {acceptFailed ? (
        <p role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 p-2.5 text-xs text-red-300">
          {t.incomingTransfer.acceptFailed}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onReject}
          disabled={isAccepting}
          className="flex-1 cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
        >
          {t.incomingTransfer.rejectButton}
        </button>
        <button
          type="button"
          onClick={() => void handleAccept()}
          disabled={acceptDisabled}
          className="flex-1 cursor-pointer rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t.incomingTransfer.acceptButton}
        </button>
      </div>
    </>
  );
}
