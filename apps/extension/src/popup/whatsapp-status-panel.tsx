import type { ReactNode } from 'react';
import type { OperationFailure } from '../errors/contracts';
import { presentationForFailure } from '../errors/presentation';
import { Icon, type IconName } from '../ui/icon';
import { Ring } from '../ui/ring';
import { LoadingButtonLabel } from './loading-button-label';
import { MediaListSection, type MediaListActions, type MediaListModel } from './media-list';
import type { useWhatsAppCapture } from './use-whatsapp-capture';
import type { WhatsAppDisclosureState } from './use-whatsapp-disclosure';
import { editOf, type WhatsAppCaptureState } from './whatsapp-capture-state';

type WhatsAppCapture = ReturnType<typeof useWhatsAppCapture>;

type PanelProps = {
  eligible: boolean;
  capture: WhatsAppCapture;
  disabled: boolean;
  onVideoRef: (index: number, el: HTMLVideoElement | null) => void;
  onCopyDiagnostics: (trigger: HTMLButtonElement) => void;
};

export function WhatsAppStatusPanel({
  eligible,
  capture,
  disabled,
  onVideoRef,
  onCopyDiagnostics,
}: PanelProps) {
  if (!eligible)
    return (
      <CaptureShell titleId="whatsapp-title" title="Open WhatsApp Web" icon="status">
        <p>Open web.whatsapp.com, then open the photo or video Status you want to capture.</p>
      </CaptureShell>
    );

  const edit = editOf(capture.state);
  if (!edit)
    return (
      <WhatsAppCaptureSection
        capture={capture}
        disabled={disabled}
        onCopyDiagnostics={onCopyDiagnostics}
      />
    );

  const model: MediaListModel = {
    mediaItems: [edit.item],
    itemRuntimes: capture.itemRuntimes,
    allSelected: edit.item.selected,
    frameExportSettings: capture.frameSettings,
    removeAudioIndexes: capture.removeAudioIndexes,
    attempt: undefined,
    ...(edit.cropping ? { cropIndex: edit.item.index } : {}),
  };
  const actions: MediaListActions = {
    onPreviewError: capture.previewError,
    onToggle: capture.toggleItem,
    onRotate: capture.rotate,
    onCrop: capture.toggleCrop,
    onChangeCrop: capture.changeCrop,
    onToggleAll: capture.toggleItem,
    onToggleExportFrame: capture.toggleFrame,
    onToggleRemoveAudio: capture.toggleRemoveAudio,
    onChangeFrameTimestamp: (_index, timestampSeconds) =>
      capture.changeFrameTimestamp(timestampSeconds),
    onRetryFrame: capture.retryFrameMetadata,
    onVideoRef,
    onVideoMetadata: (_index, durationSeconds) => capture.setFrameDuration(durationSeconds),
    onIntrinsicDimensions: () => {},
  };
  const isDownloading = capture.state._tag === 'Downloading';
  return (
    <>
      <header className="captured-header">
        <h1 id="whatsapp-title">Visible Status captured</h1>
        <p>
          This is the one photo or video that was visible when you captured it. It stays here until
          the download starts or you close GramGrab.
        </p>
      </header>
      <MediaListSection model={model} actions={actions} layout="solo" disabled={disabled} />
      <div className="popup-dock">
        <p className="capture-progress" role="status">
          {capture.state.message}
        </p>
        <button
          type="button"
          className="btn download-button"
          onClick={() => void capture.download()}
          disabled={!edit.item.selected || disabled}
          aria-busy={isDownloading}
        >
          {isDownloading ? (
            <LoadingButtonLabel>Downloading…</LoadingButtonLabel>
          ) : (
            'Download Visible Status'
          )}
        </button>
      </div>
    </>
  );
}

function WhatsAppCaptureSection({
  capture,
  disabled,
  onCopyDiagnostics,
}: Omit<PanelProps, 'eligible' | 'onVideoRef'>) {
  if (capture.disclosure === 'acknowledged')
    return (
      <WhatsAppCaptureReady
        capture={capture}
        disabled={disabled}
        onCopyDiagnostics={onCopyDiagnostics}
      />
    );
  return (
    <ViewReceiptDisclosure
      disclosure={capture.disclosure}
      onAcknowledge={() => void capture.acknowledge()}
      onDismiss={capture.dismissDisclosure}
      onReview={capture.reviewDisclosure}
    />
  );
}

const CAPTURE_ICON: Partial<Record<WhatsAppCaptureState['_tag'], IconName>> = {
  Failed: 'alert',
  Started: 'check',
};

function CaptureButton({ capture, disabled }: Pick<PanelProps, 'capture' | 'disabled'>) {
  const { state } = capture;
  return (
    <button
      type="button"
      className="btn"
      onClick={() => void capture.capture()}
      disabled={disabled || state._tag === 'Ready' || state._tag === 'Downloading'}
      aria-busy={state._tag === 'Capturing'}
    >
      {captureButtonLabel(state)}
    </button>
  );
}

function CaptureDetail({
  capture: { failure, state },
  onCopyDiagnostics,
}: Pick<PanelProps, 'capture' | 'onCopyDiagnostics'>) {
  if (!failure)
    return (
      <>
        <p>{state.message}</p>
        <p className="capture-note">
          One click captures only the already-visible photo or video. GramGrab holds it until you
          download it or close the popup.
        </p>
      </>
    );
  const { explanation, actions } = presentationForFailure(failure);
  return (
    <>
      <p>{explanation}</p>
      <CaptureFailure
        failure={failure}
        canCopyDiagnostics={actions.includes('copy-diagnostics')}
        onCopyDiagnostics={onCopyDiagnostics}
      />
    </>
  );
}

function WhatsAppCaptureReady({
  capture,
  disabled,
  onCopyDiagnostics,
}: Omit<PanelProps, 'eligible' | 'onVideoRef'>) {
  const state = capture.state;
  const presentation = capture.failure ? presentationForFailure(capture.failure) : undefined;
  return (
    <CaptureShell
      title={presentation?.title ?? 'Capture the Visible Status'}
      icon={CAPTURE_ICON[state._tag] ?? 'status'}
      busy={state._tag === 'Capturing'}
      complete={state._tag === 'Started'}
      actions={
        canCaptureAgain(state, presentation) && (
          <CaptureButton capture={capture} disabled={disabled} />
        )
      }
    >
      <CaptureDetail capture={capture} onCopyDiagnostics={onCopyDiagnostics} />
    </CaptureShell>
  );
}

/** After a failure, the presentation's recovery policy decides whether a retry is offered. */
function canCaptureAgain(
  state: WhatsAppCaptureState,
  presentation: ReturnType<typeof presentationForFailure> | undefined
): boolean {
  if (state._tag !== 'Failed') return true;
  if (!presentation?.actions.includes('retry-operation')) return false;
  return presentation.retry !== 'once' || state.operation.manualRetryCount === 0;
}

function captureButtonLabel(state: WhatsAppCaptureState) {
  switch (state._tag) {
    case 'Capturing':
      return <LoadingButtonLabel>Capturing…</LoadingButtonLabel>;
    case 'Downloading':
      return <LoadingButtonLabel>Downloading…</LoadingButtonLabel>;
    case 'Started':
      return 'Capture another Visible Status';
    case 'Failed':
      return 'Capture Visible Status again';
    default:
      return 'Capture Visible Status';
  }
}

function CaptureFailure({
  failure,
  canCopyDiagnostics,
  onCopyDiagnostics,
}: {
  failure: OperationFailure;
  canCopyDiagnostics: boolean;
  onCopyDiagnostics: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <div className="capture-failure" role="status">
      <code>{failure.code}</code>
      {canCopyDiagnostics && (
        <button
          type="button"
          className="soft-button"
          onClick={event => onCopyDiagnostics(event.currentTarget)}
        >
          Copy diagnostics
        </button>
      )}
    </div>
  );
}

function CaptureShell({
  titleId = 'whatsapp-capture-title',
  title,
  icon,
  busy = false,
  complete = false,
  actions,
  children,
}: {
  titleId?: string;
  title: string;
  icon: IconName;
  busy?: boolean;
  complete?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="capture-shell" aria-labelledby={titleId}>
      <div className="capture-body">
        <Ring remaining={complete ? 1 : 0} busy={busy}>
          <span className="capture-icon">
            <Icon name={icon} />
          </span>
        </Ring>
        <h1 id={titleId}>{title}</h1>
        {children}
      </div>
      {actions}
    </section>
  );
}

function ViewReceiptDisclosure({
  disclosure,
  onAcknowledge,
  onDismiss,
  onReview,
}: {
  disclosure: WhatsAppDisclosureState;
  onAcknowledge: () => void;
  onDismiss: () => void;
  onReview: () => void;
}) {
  const title = 'Before using WhatsApp Status';
  if (disclosure === 'checking')
    return (
      <CaptureShell title={title} icon="status" busy>
        <p>Preparing the capture notice…</p>
      </CaptureShell>
    );
  if (disclosure === 'dismissed')
    return (
      <CaptureShell
        title={title}
        icon="status"
        actions={
          <button type="button" className="btn" onClick={onReview}>
            Review notice
          </button>
        }
      >
        <p>Review the view-receipt notice before capturing a Visible Status.</p>
      </CaptureShell>
    );
  return (
    <CaptureShell
      title={title}
      icon="status"
      actions={
        <>
          <button type="button" className="btn" onClick={onAcknowledge}>
            Continue
          </button>
          <button type="button" className="link-button" onClick={onDismiss}>
            Not now
          </button>
        </>
      }
    >
      <p role="status">
        WhatsApp controls view receipts. GramGrab does not provide anonymous viewing.
      </p>
    </CaptureShell>
  );
}
