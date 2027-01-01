// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vite-plus/test';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Popup from './popup';
import * as whatsappCapture from './whatsapp/capture';
import * as whatsappExport from './whatsapp/export';
import { SilentPreflight } from './silent-video/contracts';
import {
  createOperationId,
  createRequestId,
  DownloadAcceptedResult,
  DownloadSkippedResult,
  OperationBatchOutcome,
} from './download/contracts';
import { WORKSPACE_TRANSFER_KEY } from './workspace/contracts';
import * as silentBatch from './silent-video/batch';
import * as frameExecutor from './frame-export/executor';

vi.mock('./styles.css', () => ({}));

const mockBrowser = {
  tabs: {
    query: vi
      .fn()
      .mockResolvedValue([
        { id: 1, url: 'https://www.instagram.com/p/abc123/', active: true, currentWindow: true },
      ]),
    create: vi.fn().mockResolvedValue({ id: 2 }),
    update: vi.fn().mockResolvedValue(undefined),
  },
  runtime: {
    sendMessage: vi.fn(),
    getURL: vi.fn().mockReturnValue('chrome-extension://test/popup.html'),
    getManifest: vi.fn().mockReturnValue({ version: '1.2.3' }),
    openOptionsPage: vi.fn().mockResolvedValue(undefined),
  },
  windows: { update: vi.fn().mockResolvedValue(undefined) },
  storage: {
    get: vi.fn().mockResolvedValue({}),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
  sessionStorage: {
    get: vi.fn().mockResolvedValue({}),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
};

globalThis.browser = mockBrowser as typeof globalThis.browser;

function fakeVideoMedia(video: HTMLVideoElement, duration: number) {
  let currentTime = 0;
  Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  return {
    currentTime: () => currentTime,
  };
}

describe('Popup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://www.instagram.com/p/abc123/', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({});
    window.history.replaceState({}, '', '/popup.html');
  });

  it('shows and persists the one-time WhatsApp view-receipt disclosure without capturing', async () => {
    mockBrowser.tabs.query.mockResolvedValueOnce([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValueOnce({});
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    expect(
      await screen.findByText(
        'WhatsApp controls view receipts. GramGrab does not provide anonymous viewing.'
      )
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Capture Visible Status' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() =>
      expect(mockBrowser.storage.set).toHaveBeenCalledWith({
        'whatsapp-view-receipt-acknowledged': true,
      })
    );
    expect(screen.getByRole('button', { name: 'Capture Visible Status' })).toBeDefined();
    expect(mockBrowser.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('auto-selects WhatsApp only for the exact WhatsApp Web origin', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    await act(async () => render(<Popup />));

    expect(
      (await screen.findByRole('button', { name: 'WhatsApp' })).getAttribute('aria-current')
    ).toBe('page');
    expect(screen.queryByText(/Active tab.*WhatsApp Web/i)).toBeNull();
  });

  it('shows WhatsApp Web guidance when WhatsApp Status is selected on another origin', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      {
        id: 1,
        url: 'https://web.whatsapp.com.evil.example/status',
        active: true,
        currentWindow: true,
      },
    ]);
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    expect(screen.getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
    await user.click(screen.getByRole('button', { name: 'WhatsApp' }));

    expect(screen.getByRole('heading', { name: 'Open WhatsApp Web' })).toBeDefined();
    expect(screen.getByText(/Open web\.whatsapp\.com/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Capture Visible Status' })).toBeNull();
    expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
  });

  it('does not show the acknowledged WhatsApp disclosure again', async () => {
    mockBrowser.tabs.query.mockResolvedValueOnce([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    await act(async () => render(<Popup />));

    expect(await screen.findByRole('button', { name: 'Capture Visible Status' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('renders a captured video Status as a muted hero still with a play overlay', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const download = vi.fn().mockResolvedValue({
      downloadId: 1,
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
    });
    const release = vi.fn();
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 1_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download,
      release,
    } as never);
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));

    expect(await screen.findByRole('heading', { name: 'Visible Status captured' })).toBeDefined();
    expect(screen.getByText(/one photo or video that was visible/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Capture Visible Status' })).toBeNull();
    expect(screen.queryByLabelText('Remove audio')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in tab' })).toBeNull();
    expect(document.querySelector('.media-section.solo')).not.toBeNull();
    const preview = document.querySelector('.stage-media video');
    expect(preview).not.toBeNull();
    if (!(preview instanceof HTMLVideoElement)) throw new Error('Expected a video preview.');
    expect(preview?.getAttribute('controls')).toBeNull();
    expect(preview.muted).toBe(true);
    expect(preview.autoplay).toBe(false);
    expect(preview.paused).toBe(true);
    expect(document.querySelector('.play-overlay')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(release).not.toHaveBeenCalled();
    capture.mockRestore();
  });

  it('seeks the single WhatsApp hero video and exports that selected timestamp', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 12_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const frameExport = vi
      .spyOn(whatsappExport, 'exportWhatsAppStatus')
      .mockImplementation(async (_handle, operation) =>
        DownloadAcceptedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'started',
        })
      );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    const heroVideo = document.querySelector('.stage-media video');
    if (!(heroVideo instanceof HTMLVideoElement)) throw new Error('Expected the hero video.');
    const media = fakeVideoMedia(heroVideo, 12);
    fireEvent.loadedMetadata(heroVideo);
    await user.click(screen.getByLabelText('Frame'));

    const slider = await screen.findByRole('slider', { name: 'Frame timestamp for item 01' });
    expect(slider.getAttribute('max')).toBe('11');
    expect(slider.getAttribute('aria-valuetext')).toBe('5 seconds');
    expect(media.currentTime()).toBe(5);
    expect(document.querySelectorAll('.stage-media video')).toHaveLength(1);

    fireEvent.change(slider, { target: { value: '9' } });
    await waitFor(() => expect(media.currentTime()).toBe(9));
    expect(document.querySelector('.stage-media video')).toBe(heroVideo);

    await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));
    await waitFor(() => expect(frameExport).toHaveBeenCalledOnce());
    expect(frameExport.mock.calls[0]?.[1]).toMatchObject({
      url: 'blob:visible-status',
      frameTimestampSeconds: 9,
    });

    frameExport.mockRestore();
    capture.mockRestore();
  });

  it('rotates and crops a WhatsApp photo, turning the crop with it, and exports both', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'photo',
        mimeType: 'image/jpeg',
        byteLength: 1,
        width: 1600,
        height: 900,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.jpg',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const editedExport = vi
      .spyOn(whatsappExport, 'exportWhatsAppStatus')
      .mockImplementation(async (_handle, operation) =>
        DownloadAcceptedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'started',
        })
      );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    await user.click(screen.getByRole('button', { name: 'Crop item 01' }));
    await user.click(screen.getByRole('button', { name: '1:1' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: /Rotate item 01/ }));
    await user.click(screen.getByRole('button', { name: 'Crop item 01, cropped' }));
    const turned = screen.getByRole('group', { name: /Crop area for item 01/ });
    expect(turned.style.top).toBe('21.875%');
    expect(turned.style.height).toBe('56.25%');
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));
    await waitFor(() => expect(editedExport).toHaveBeenCalledOnce());
    expect(editedExport.mock.calls[0]?.[1]).toMatchObject({
      mode: 'direct',
      mediaType: 'image',
      rotation: 90,
      crop: { x: 0, y: 0.21875, width: 1, height: 0.5625 },
    });

    editedExport.mockRestore();
    capture.mockRestore();
  });

  it.each([
    ['Re-encode affected videos', 1],
    ['Skip affected videos', 0],
  ] as const)(
    'asks before re-encoding a cropped WhatsApp video, then follows %s',
    async (choice, exports) => {
      mockBrowser.tabs.query.mockResolvedValue([
        { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
      ]);
      mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
      const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
        descriptor: {
          captureId: '123e4567-e89b-42d3-a456-426614174000',
          kind: 'video',
          mimeType: 'video/mp4',
          byteLength: 1,
          width: 640,
          height: 480,
          durationMs: 12_000,
          capturedAt: 1,
        },
        snapshot: { objectUrl: () => 'blob:visible-status' },
        filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
        download: vi.fn(),
        release: vi.fn(),
      } as never);
      const candidate = vi
        .spyOn(whatsappExport, 'whatsappReencodeCandidate')
        .mockImplementation(async (_handle, operation) => ({
          operation,
          preflight: SilentPreflight.make({
            operationId: operation.operationId,
            requestId: operation.requestId,
            audioTrackCount: 1,
            videoCodec: 'avc',
            durationSeconds: 12,
            width: 640,
            height: 480,
            copyCompatible: true,
          }),
        }));
      const editedExport = vi
        .spyOn(whatsappExport, 'exportWhatsAppStatus')
        .mockImplementation(async (_handle, operation) =>
          DownloadAcceptedResult.make({
            operationId: operation.operationId,
            requestId: operation.requestId,
            status: 'started',
          })
        );
      const user = userEvent.setup();
      await act(async () => render(<Popup />));

      await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
      await user.click(screen.getByRole('button', { name: 'Crop item 01' }));
      await user.click(screen.getByRole('button', { name: '1:1' }));
      await user.click(screen.getByRole('button', { name: 'Done' }));
      await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));

      expect(await screen.findByText(/Cropping a video re-encodes it\./)).toBeDefined();
      await user.click(screen.getByRole('button', { name: choice }));
      await waitFor(() => expect(editedExport).toHaveBeenCalledTimes(exports));
      if (exports === 0) {
        expect(await screen.findByText(/Re-encoding skipped/)).toBeDefined();
        expect(screen.getByRole('button', { name: 'Crop item 01, cropped' })).toBeDefined();
      }

      editedExport.mockRestore();
      candidate.mockRestore();
      capture.mockRestore();
    }
  );

  it('keeps the WhatsApp frame and remove-audio choices mutually exclusive', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 12_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const silentExport = vi
      .spyOn(whatsappExport, 'exportWhatsAppStatus')
      .mockImplementation(async (_handle, operation) =>
        DownloadAcceptedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'started',
        })
      );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    const heroVideo = document.querySelector('.stage-media video');
    if (!(heroVideo instanceof HTMLVideoElement)) throw new Error('Expected the hero video.');
    fakeVideoMedia(heroVideo, 12);
    fireEvent.loadedMetadata(heroVideo);

    const frameToggle = screen.getByLabelText('Frame');
    const removeAudioToggle = screen.getByLabelText('Remove audio');
    await user.click(frameToggle);
    expect((frameToggle as HTMLInputElement).checked).toBe(true);

    await user.click(removeAudioToggle);
    expect((removeAudioToggle as HTMLInputElement).checked).toBe(true);
    expect((frameToggle as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole('slider', { name: 'Frame timestamp for item 01' })).toBeNull();

    await user.click(frameToggle);
    expect((frameToggle as HTMLInputElement).checked).toBe(true);
    expect((removeAudioToggle as HTMLInputElement).checked).toBe(false);

    await user.click(removeAudioToggle);
    await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));
    await waitFor(() => expect(silentExport).toHaveBeenCalledOnce());
    expect(silentExport.mock.calls[0]?.[1]).toMatchObject({
      mode: 'silent',
      filename: 'whatsapp-visible-status-20260101T000000Z-muted.mp4',
    });

    silentExport.mockRestore();
    capture.mockRestore();
  });

  it('marks hero metadata failure and retries by re-reading the snapshot object URL', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const objectUrl = vi.fn().mockReturnValue('blob:visible-status');
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 12_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    const heroVideo = document.querySelector('.stage-media video');
    if (!(heroVideo instanceof HTMLVideoElement)) throw new Error('Expected the hero video.');
    const load = vi.fn();
    Object.defineProperty(heroVideo, 'load', { configurable: true, value: load });
    await user.click(screen.getByLabelText('Frame'));
    fireEvent.error(heroVideo);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeDefined();
    expect(screen.getByText('Could not load video metadata. Retry.')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(objectUrl).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledOnce();
    expect(await screen.findByText('Loading…')).toBeDefined();

    const retriedHeroVideo = document.querySelector('.stage-media video');
    if (!(retriedHeroVideo instanceof HTMLVideoElement))
      throw new Error('Expected the retried hero video.');
    fakeVideoMedia(retriedHeroVideo, 12);
    fireEvent.loadedMetadata(retriedHeroVideo);
    expect(
      await screen.findByRole('slider', { name: 'Frame timestamp for item 01' })
    ).toBeDefined();
    expect(screen.queryByText('Could not load video metadata. Retry.')).toBeNull();

    capture.mockRestore();
  });

  it('reloads the WhatsApp video on Retry when it fails after its metadata loaded', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 12_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const heroVideo = () => {
      const video = document.querySelector('.stage-media video');
      if (!(video instanceof HTMLVideoElement)) throw new Error('Expected the hero video.');
      return video;
    };
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    fakeVideoMedia(heroVideo(), 12);
    fireEvent.loadedMetadata(heroVideo());
    await user.click(screen.getByLabelText('Frame'));
    fireEvent.change(screen.getByRole('slider'), { target: { value: '7' } });
    fireEvent.error(heroVideo());
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    fakeVideoMedia(heroVideo(), 12);
    fireEvent.loadedMetadata(heroVideo());
    const slider = screen.getByRole<HTMLInputElement>('slider');
    expect(slider.disabled).toBe(false);
    expect(slider.value).toBe('7');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    capture.mockRestore();
  });

  it('renders a captured photo Status as a plain hero image', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'photo',
        mimeType: 'image/jpeg',
        byteLength: 1,
        width: 640,
        height: 480,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.jpg',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));

    const preview = await screen.findByAltText('Preview');
    expect(preview.tagName).toBe('IMG');
    expect(preview.getAttribute('src')).toBe('blob:visible-status');
    expect(document.querySelector('.play-overlay')).toBeNull();
    capture.mockRestore();
  });

  it('renders the existing placeholder when a captured Status cannot decode', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'photo',
        mimeType: 'image/jpeg',
        byteLength: 1,
        width: 640,
        height: 480,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.jpg',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    const preview = await screen.findByAltText('Preview');
    fireEvent.error(preview);

    await waitFor(() => {
      expect(document.querySelector('.thumb-placeholder')).not.toBeNull();
      expect(screen.queryByAltText('Preview')).toBeNull();
    });
    expect(mockBrowser.runtime.sendMessage).not.toHaveBeenCalled();
    capture.mockRestore();
  });

  it('keeps the capture operation pending through frame export and starts it on acceptance', async () => {
    mockBrowser.tabs.query.mockResolvedValue([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
    const capture = vi.spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus').mockResolvedValue({
      descriptor: {
        captureId: '123e4567-e89b-42d3-a456-426614174000',
        kind: 'video',
        mimeType: 'video/mp4',
        byteLength: 1,
        width: 640,
        height: 480,
        durationMs: 1_000,
        capturedAt: 1,
      },
      snapshot: { objectUrl: () => 'blob:visible-status' },
      filename: 'whatsapp-visible-status-20260101T000000Z.mp4',
      download: vi.fn(),
      release: vi.fn(),
    } as never);
    let resolveExport: (() => void) | undefined;
    const frameExport = vi
      .spyOn(whatsappExport, 'exportWhatsAppStatus')
      .mockImplementation(async (_handle, operation) => {
        await new Promise<void>(resolve => {
          resolveExport = resolve;
        });
        return DownloadAcceptedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'started',
        });
      });
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));
    await user.click(screen.getByLabelText('Frame'));
    await user.click(screen.getByRole('button', { name: 'Download Visible Status' }));

    await waitFor(() => expect(frameExport).toHaveBeenCalledOnce());
    const captureOptions = capture.mock.calls[0]?.[0];
    const exportOperation = frameExport.mock.calls[0]?.[1];
    expect(exportOperation?.operationId).toBe(captureOptions?.operationId);
    expect(exportOperation?.requestId).toBe(captureOptions?.requestId);
    expect(screen.getByRole('button', { name: /Downloading/i }).getAttribute('aria-busy')).toBe(
      'true'
    );
    expect(
      (screen.getByRole('button', { name: /Rotate item 01/ }) as HTMLButtonElement).disabled
    ).toBe(true);

    if (!resolveExport) throw new Error('Expected frame export to be pending.');
    resolveExport();
    expect(
      await screen.findByRole('button', { name: 'Capture another Visible Status' })
    ).toBeDefined();
    frameExport.mockRestore();
    capture.mockRestore();
  });

  it.each([
    ['not-visible', 'WHATSAPP_STATUS_NOT_VISIBLE'],
    ['unsupported', 'WHATSAPP_STATUS_UNSUPPORTED'],
  ] as const)(
    'renders %s instructions without a passive check-again action',
    async (reason, code) => {
      mockBrowser.tabs.query.mockResolvedValue([
        { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
      ]);
      mockBrowser.storage.get.mockResolvedValue({ 'whatsapp-view-receipt-acknowledged': true });
      const capture = vi
        .spyOn(whatsappCapture, 'captureWhatsAppVisibleStatus')
        .mockRejectedValue(new whatsappCapture.WhatsAppCaptureError(reason));
      const user = userEvent.setup();
      await act(async () => render(<Popup />));

      await user.click(await screen.findByRole('button', { name: 'Capture Visible Status' }));

      expect(await screen.findByText(code)).toBeDefined();
      expect(
        screen.getByText(/Open a photo or video Status|Open a supported photo or video Status/)
      ).toBeDefined();
      expect(screen.getByRole('button', { name: 'Capture Visible Status again' })).toBeDefined();
      expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open in Instagram' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Fetch source again' })).toBeNull();
      capture.mockRestore();
    }
  );

  it('dismisses the WhatsApp disclosure without starting an operation or writing History', async () => {
    mockBrowser.tabs.query.mockResolvedValueOnce([
      { id: 1, url: 'https://web.whatsapp.com/status', active: true, currentWindow: true },
    ]);
    mockBrowser.storage.get.mockResolvedValueOnce({});
    const user = userEvent.setup();
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: 'Not now' }));

    expect(screen.getByRole('button', { name: 'Review notice' })).toBeDefined();
    expect(mockBrowser.storage.set).not.toHaveBeenCalled();
    expect(mockBrowser.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('renders a WhatsApp History receipt without a source link or re-download action', async () => {
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { type: string }) =>
        message.type === 'GET_DOWNLOAD_HISTORY'
          ? {
              entries: [
                {
                  source: 'whatsapp',
                  mediaKind: 'photo',
                  timestamp: 1,
                  savedFilename: 'whatsapp-visible-status-20260101T000000Z.jpg',
                  outcome: 'accepted',
                },
              ],
            }
          : {}
    );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'History' }));

    const receipt = await screen.findByText('whatsapp-visible-status-20260101T000000Z.jpg');
    const entry = receipt.closest('.history-entry');
    if (!(entry instanceof HTMLElement)) throw new Error('Expected WhatsApp History entry.');
    expect(within(entry).getByText('WhatsApp')).toBeDefined();
    expect(within(entry).getByText('photo')).toBeDefined();
    expect(within(entry).getByText('accepted')).toBeDefined();
    expect(entry.querySelector('time')).not.toBeNull();
    expect(within(entry).queryByRole('link')).toBeNull();
    expect(within(entry).queryByRole('button', { name: /re-download/i })).toBeNull();
    expect(entry.querySelector('img')).toBeNull();
  });

  it('styles each History re-download notice by its own outcome', async () => {
    const historyEntry = (id: string) => ({
      id,
      origin: {
        kind: 'source',
        sourceUrl: 'https://www.instagram.com/instagram/',
        sourceKind: 'profile',
      },
      itemIndex: 0,
      mediaType: 'image',
      filenameHint: id,
      downloadedAt: 1,
      outcome: 'accepted',
    });
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { type: string; entryId?: string }) => {
        if (message.type === 'GET_DOWNLOAD_HISTORY')
          return { entries: [historyEntry('instagram_profile'), historyEntry('older_avatar')] };
        if (message.type !== 'REDOWNLOAD_HISTORY_ENTRY') return {};
        return message.entryId === 'older_avatar'
          ? {
              failure: {
                platform: 'instagram',
                code: 'WATCH_AVATAR_CHANGED',
                phase: 'resolving',
                scope: 'item',
              },
            }
          : {
              results: [
                DownloadAcceptedResult.make({
                  operationId: createOperationId(),
                  requestId: createRequestId(),
                  status: 'started',
                }),
              ],
            };
      }
    );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'History' }));
    const redownload = async (filename: string) => {
      const entry = (await screen.findByText(filename)).closest('.history-entry');
      if (!(entry instanceof HTMLElement)) throw new Error(`Expected History entry ${filename}.`);
      await user.click(within(entry).getByRole('button', { name: 'Re-download' }));
      return screen.findByRole('status');
    };

    const firstSuccess = await redownload('instagram_profile');
    expect(firstSuccess.textContent).toBe('Download started.');
    expect(firstSuccess.className).toBe('status-message success');

    const failure = await redownload('older_avatar');
    expect(failure.textContent).toBe(
      'Avatar changed. The account has a newer Avatar now, so this recorded one is no longer available. History was kept.'
    );
    expect(failure.className).toBe('status-message error');

    const successAfterFailure = await redownload('instagram_profile');
    expect(successAfterFailure.textContent).toBe('Download started.');
    expect(successAfterFailure.className).toBe('status-message success');
  });

  it('opens a workspace tab from the header action', async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByRole('button', { name: 'Open in tab' }));
    await waitFor(() => {
      expect(mockBrowser.tabs.create).toHaveBeenCalledWith({
        active: true,
        url: expect.stringMatching(
          /^chrome-extension:\/\/test\/popup\.html\?surface=workspace&source=https%3A%2F%2Fwww\.instagram\.com%2Fp%2Fabc123%2F&offer=/
        ),
      });
    });
  });

  it('shows a useful error when the workspace cannot be opened', async () => {
    const user = userEvent.setup();
    mockBrowser.tabs.create.mockRejectedValueOnce(new Error('tabs.create failed'));
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByRole('button', { name: 'Open in tab' }));
    await waitFor(() => {
      expect(
        screen.getByText(/Could not open the workspace: Error: tabs.create failed/)
      ).toBeDefined();
    });
  });

  it('announces history loading errors while the history view is open', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { type: string }) =>
        message.type === 'GET_DOWNLOAD_HISTORY'
          ? {
              entries: [],
              failure: {
                platform: 'instagram',
                code: 'HISTORY_VERSION_UNSUPPORTED',
                phase: 'history',
                scope: 'batch',
              },
            }
          : {}
    );
    await act(async () => render(<Popup />));

    await user.click(screen.getByRole('button', { name: 'History' }));

    expect((await screen.findByRole('status')).textContent).toBe(
      'Download history uses a newer version. Update GramGrab to read the download history in this browser profile.'
    );
  });

  it('does not transfer previous results after the draft source changes', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'a' }],
    });
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('1 item found'));

    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    const input = screen.getByPlaceholderText(/Paste an Instagram URL/i);
    await user.clear(input);
    await user.type(input, 'https://www.instagram.com/p/new-source/');
    await user.click(screen.getByRole('button', { name: 'Open in tab' }));

    await waitFor(() => {
      expect(mockBrowser.sessionStorage.set).toHaveBeenLastCalledWith(
        expect.objectContaining({
          'workspace-transfer-v1': expect.objectContaining({
            url: 'https://www.instagram.com/p/new-source/',
            fetchedUrl: '',
            mediaItems: [],
            frameExportSettings: {},
          }),
        })
      );
    });
  });

  it('crops in the popup and keeps the open crop when the session moves to a tab', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [
        { url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'a' },
        { url: 'https://instagram.com/b.jpg', type: 'image', filenameHint: 'b' },
      ],
    });
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('2 items found'));

    await user.click(screen.getByRole('button', { name: 'Open item 02' }));
    await user.click(screen.getByRole('button', { name: 'Crop item 02' }));
    await user.click(screen.getByRole('button', { name: '1:1' }));
    expect(screen.getByRole('group', { name: /Crop area for item 02/ })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Open in tab' }));

    await waitFor(() =>
      expect(mockBrowser.sessionStorage.set).toHaveBeenLastCalledWith(
        expect.objectContaining({
          'workspace-transfer-v1': expect.objectContaining({
            cropIndex: 1,
            mediaItems: [
              expect.objectContaining({ index: 0 }),
              expect.objectContaining({ index: 1, crop: expect.any(Object) }),
            ],
          }),
        })
      )
    );
  });

  it('crops in place in the workspace and keeps the crop on its subject through a turn', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    window.history.replaceState({}, '', '/popup.html?surface=workspace');
    mockBrowser.sessionStorage.get.mockResolvedValueOnce({
      [WORKSPACE_TRANSFER_KEY]: {
        version: 4,
        acquisition: { kind: 'source' },
        createdAt: now,
        expiresAt: now + 60_000,
        url: 'https://www.instagram.com/p/abc123/',
        fetchedUrl: 'https://www.instagram.com/p/abc123/',
        status: 'done',
        message: 'Ready',
        mediaItems: [
          {
            index: 0,
            type: 'image',
            url: 'https://instagram.com/image.jpg',
            filenameHint: 'image',
            selected: true,
            width: 1600,
            height: 900,
          },
        ],
        frameExportSettings: {},
        removeAudioIndexes: [],
        cropIndex: 0,
      },
    });
    await act(async () => render(<Popup />));

    await user.click(await screen.findByRole('button', { name: '1:1' }));
    const area = screen.getByRole('group', { name: /Crop area for item 01/ });
    expect(area.style.width).toBe('56.25%');
    area.focus();
    await user.keyboard('{ArrowLeft}');
    expect(area.style.left).toBe('20.875%');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('toolbar', { name: 'Crop' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Crop item 01, cropped' }).getAttribute('aria-pressed')
    ).toBe('true');

    await user.click(screen.getByRole('button', { name: /Rotate item 01/ }));
    await user.click(screen.getByRole('button', { name: 'Crop item 01, cropped' }));
    const turned = screen.getByRole('group', { name: /Crop area for item 01/ });
    expect(turned.style.top).toBe('20.875%');
    expect(turned.style.height).toBe('56.25%');
    window.history.replaceState({}, '', '/popup.html');
  });

  it('offers to link a second login on the Watches page while none is linked', async () => {
    const user = userEvent.setup();
    Object.assign(mockBrowser, { linkedLogin: {} });
    try {
      await act(async () => render(<Popup />));
      await user.click(await screen.findByRole('button', { name: /link a second login/i }));
      expect(mockBrowser.runtime.openOptionsPage).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(mockBrowser, 'linkedLogin');
    }
  });

  it('shows the login picker by username only while a second login is linked, and fetches as the chosen login', async () => {
    const user = userEvent.setup();
    const { rerender } = await act(async () => render(<Popup />));
    expect(screen.queryByRole('combobox', { name: /login/i })).toBeNull();

    Object.assign(mockBrowser, {
      linkedLogin: {
        isAllowedIncognitoAccess: vi.fn(),
        getAllCookieStores: vi.fn(),
        getAllCookies: vi.fn(),
        onHeadersReceived: { addListener: vi.fn() },
      },
    });
    mockBrowser.storage.get.mockResolvedValue({
      'linked-instagram-login': { version: 1, accountId: '3003', cookies: {} },
    });
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { type: string }) =>
        message.type === 'LOGIN_NAMES' ? { main: 'instagram', linked: 'creators' } : { media: [] }
    );
    try {
      rerender(<></>);
      await act(async () => rerender(<Popup />));
      const picker = await screen.findByRole('combobox', { name: /login/i });
      expect(await screen.findByRole('option', { name: '@creators' })).toBeDefined();
      expect(screen.getByRole('option', { name: '@instagram' })).toBeDefined();
      expect(screen.queryByRole('button', { name: /link a second login/i })).toBeNull();
      await user.selectOptions(picker, 'linked');
      await user.click(screen.getByText('Fetch Media'));

      await waitFor(() =>
        expect(mockBrowser.runtime.sendMessage).toHaveBeenCalledWith({
          type: 'FETCH_MEDIA',
          url: 'https://www.instagram.com/p/abc123/',
          login: 'linked',
        })
      );
    } finally {
      Reflect.deleteProperty(mockBrowser, 'linkedLogin');
      mockBrowser.storage.get.mockResolvedValue({});
      (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockReset();
    }
  });

  it('switches to Instants, replaces URL results, and renders attributed media', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        media: [{ url: 'https://media.example/source.jpg', type: 'image', filenameHint: 'source' }],
      })
      .mockResolvedValueOnce({
        acquisition: 'instants',
        media: [
          {
            url: 'https://media.example/instant.jpg',
            type: 'image',
            filenameHint: 'creator_instant_1',
            creatorUsername: 'creator',
            sharedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
          },
        ],
      });
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));
    await screen.findByText('source');

    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    expect(screen.queryByText('source')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load Instants' }));

    await waitFor(() => {
      expect(mockBrowser.runtime.sendMessage).toHaveBeenCalledWith({
        type: 'FETCH_INSTANTS',
        login: 'main',
      });
      expect(screen.getByText('@creator')).toBeDefined();
      expect(screen.getByText('12m ago')).toBeDefined();
    });
  });

  it('shows when each Story of a multi-item result expires before any is opened', async () => {
    const user = userEvent.setup();
    const story = (name: string, hours: number) => ({
      url: `https://media.example/${name}.jpg`,
      type: 'image',
      filenameHint: name,
      expiresAt: new Date(Date.now() + hours * 60 * 60_000 + 60_000).toISOString(),
    });
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({
      media: [story('first', 3), story('second', 7)],
    });
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));

    expect(await screen.findByText('Expires in 3h')).toBeDefined();
    expect(screen.getByText('Expires in 7h')).toBeDefined();
  });

  it('renders an empty active Instants feed as a successful empty state', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      acquisition: 'instants',
      media: [],
    });
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Load Instants' }));
    expect(await screen.findByText('No active Instants.')).toBeDefined();
  });

  it('fetches the detected URL and displays its media items', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [
        { url: 'https://instagram.com/img1.jpg', type: 'image', filenameHint: 'abc123' },
        { url: 'https://instagram.com/img2.jpg', type: 'image', filenameHint: 'abc123' },
      ],
      error: undefined,
    });

    await act(async () => {
      render(<Popup />);
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue('https://www.instagram.com/p/abc123/')).toBeDefined();
    });

    const fetchButton = screen.getByText('Fetch Media');
    await user.click(fetchButton);

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('2 items found'));
    expect(mockBrowser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'FETCH_MEDIA',
      url: 'https://www.instagram.com/p/abc123/',
      login: 'main',
    });
  });

  it('returns to fetched items, edits and source after a new source finds nothing', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/popup.html?surface=workspace');
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({
      media: [{ url: 'https://media.example/a.mp4', type: 'video', filenameHint: 'a' }],
    });
    await act(async () => render(<Popup />));
    await user.type(
      screen.getByLabelText('Instagram source URL'),
      'https://www.instagram.com/p/first/'
    );
    await user.click(screen.getByText('Fetch Media'));
    await user.click(await screen.findByLabelText('Remove audio'));

    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    const source = screen.getByLabelText<HTMLInputElement>('Instagram source URL');
    await user.clear(source);
    await user.type(source, 'https://www.instagram.com/p/empty/');
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({ media: [] });
    await user.click(screen.getByText('Fetch Media'));
    await screen.findByText('No downloadable media found.');
    await user.click(screen.getByRole('button', { name: /Back to your item/ }));

    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Remove audio' }).checked).toBe(
      true
    );
    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    expect(screen.getByLabelText<HTMLInputElement>('Instagram source URL').value).toBe(
      'https://www.instagram.com/p/first/'
    );
  });

  it('ignores a preview reply for items that were set aside', async () => {
    const user = userEvent.setup();
    const preview = Promise.withResolvers<{ previewUrl: string }>();
    const photo = (name: string) => ({
      media: [{ url: `https://media.example/${name}.jpg`, type: 'image', filenameHint: name }],
    });
    mockBrowser.runtime.sendMessage
      .mockResolvedValueOnce(photo('first'))
      .mockReturnValueOnce(preview.promise)
      .mockResolvedValueOnce(photo('second'));
    await act(async () => render(<Popup />));
    const source = screen.getByLabelText<HTMLInputElement>('Instagram source URL');
    await user.clear(source);
    await user.type(source, 'https://www.instagram.com/p/first/');
    await user.click(screen.getByText('Fetch Media'));
    fireEvent.error(await screen.findByAltText('Preview'));
    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    await user.click(screen.getByText('Fetch Media'));
    await screen.findByText('second');

    await act(async () => preview.resolve({ previewUrl: 'data:image/jpeg;base64,Zmlyc3Q=' }));

    expect(screen.getByAltText('Preview').getAttribute('src')).toBe(
      'https://media.example/second.jpg'
    );
  });

  it('starts a newly fetched source without the choices made for the previous one', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/popup.html?surface=workspace');
    const video = (name: string) => ({
      media: [{ url: `https://media.example/${name}.mp4`, type: 'video', filenameHint: name }],
    });
    mockBrowser.runtime.sendMessage
      .mockResolvedValueOnce(video('first'))
      .mockResolvedValueOnce(video('second'));
    await act(async () => render(<Popup />));
    const fetchSource = async (name: string) => {
      const input = screen.getByLabelText('Instagram source URL');
      await user.clear(input);
      await user.type(input, `https://www.instagram.com/p/${name}/`);
      await user.click(screen.getByText('Fetch Media'));
      await screen.findByText(name);
    };

    await fetchSource('first');
    await user.click(screen.getByLabelText('Remove audio'));
    await user.click(screen.getByRole('button', { name: 'Crop item 01' }));
    expect(screen.getByRole('toolbar', { name: 'Crop' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Back to home' }));
    await fetchSource('second');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Remove audio' }).checked).toBe(
      false
    );
    expect(screen.queryByRole('toolbar', { name: 'Crop' })).toBeNull();
  });

  it('returns focus to the link after a failed fetch and clears the error on the next edit', async () => {
    const user = userEvent.setup();
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({
      failure: { code: 'SOURCE_USERNAME_UNRESOLVED', phase: 'source', scope: 'batch' },
    });
    await act(async () => render(<Popup />));
    const source = screen.getByLabelText('Instagram source URL');
    await user.clear(source);
    await user.type(source, 'https://www.instagram.com/p/first/{Enter}');
    await screen.findByText(/SOURCE_USERNAME_UNRESOLVED/);
    expect(document.activeElement).toBe(source);

    await user.keyboard('x');

    expect(screen.queryByText(/SOURCE_USERNAME_UNRESOLVED/)).toBeNull();
  });

  it('names the edits of each item in the grid', async () => {
    const user = userEvent.setup();
    const video = (name: string) => ({
      url: `https://media.example/${name}.mp4`,
      type: 'video',
      filenameHint: name,
    });
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({ media: [video('a'), video('b')] });
    await act(async () => render(<Popup />));
    const source = screen.getByLabelText('Instagram source URL');
    await user.clear(source);
    await user.type(source, 'https://www.instagram.com/p/first/{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Open item 01' }));
    await user.click(screen.getByLabelText('Remove audio'));
    await user.click(screen.getByRole('button', { name: /^Rotate item 01/ }));

    expect(
      screen.getByRole('button', { name: 'Open item 01, No audio, Rotated 90°' })
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Open item 02' })).toBeDefined();
  });

  it('puts a removed History entry back with Undo', async () => {
    const user = userEvent.setup();
    const entry = {
      id: 'frame-1',
      origin: {
        kind: 'source',
        sourceUrl: 'https://www.instagram.com/p/first/',
        sourceKind: 'post',
      },
      itemIndex: 0,
      mediaType: 'video',
      filenameHint: 'first',
      exportMode: 'frame',
      frameTimestampSeconds: 5,
      downloadedAt: 1,
      outcome: 'accepted',
    };
    mockBrowser.runtime.sendMessage.mockImplementation(async (message: { type: string }) =>
      message.type === 'DELETE_HISTORY_ENTRY' ? { entries: [] } : { entries: [entry] }
    );
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'History' }));
    await screen.findByText('Frame at 00:05');
    await user.click(screen.getByRole('button', { name: 'Remove item 1 from history' }));
    await waitFor(() => expect(screen.queryByText('Frame at 00:05')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByText('Frame at 00:05')).toBeDefined();
    expect(mockBrowser.runtime.sendMessage).toHaveBeenLastCalledWith({
      type: 'RESTORE_HISTORY_ENTRY',
      entry,
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('offers no Undo for a History entry once History is cleared', async () => {
    const user = userEvent.setup();
    const removal = Promise.withResolvers<{ entries: [] }>();
    const entry = {
      id: 'photo-1',
      origin: { kind: 'instants' },
      itemIndex: 0,
      mediaType: 'image',
      filenameHint: 'first',
      downloadedAt: 1,
      outcome: 'accepted',
    };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockBrowser.runtime.sendMessage.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'DELETE_HISTORY_ENTRY') return removal.promise;
      return message.type === 'GET_DOWNLOAD_HISTORY' ? { entries: [entry] } : {};
    });
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'History' }));
    await user.click(await screen.findByRole('button', { name: 'Remove item 1 from history' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await act(async () => removal.resolve({ entries: [] }));

    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('displays error message from fetch', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: undefined,
      failure: {
        code: 'SOURCE_USERNAME_UNRESOLVED',
        phase: 'source',
        scope: 'batch',
      },
    });

    await act(async () => {
      render(<Popup />);
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue('https://www.instagram.com/p/abc123/')).toBeDefined();
    });

    const fetchButton = screen.getByText('Fetch Media');
    await user.click(fetchButton);

    await waitFor(() => {
      expect(screen.getAllByText(/Source unavailable/)).not.toHaveLength(0);
    });
    await user.click(screen.getByRole('button', { name: 'Open in Instagram' }));
    expect(mockBrowser.tabs.create).toHaveBeenCalledWith({
      url: 'https://www.instagram.com/p/abc123/',
    });
  });

  it('retains typed source failures for refetch and diagnostics actions', async () => {
    const user = userEvent.setup();
    let fetches = 0;
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: { type: string }) => {
        if (message.type !== 'FETCH_MEDIA') return {};
        fetches++;
        return fetches === 1
          ? {
              media: undefined,
              failure: {
                code: 'SOURCE_NETWORK_FAILED',
                phase: 'source',
                scope: 'batch',
              },
            }
          : {
              media: undefined,
              failure: {
                code: 'IG_RESPONSE_SHAPE_UNKNOWN',
                phase: 'source',
                scope: 'batch',
                cause: { message: 'schema detail' },
              },
            };
      }
    );
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));
    await user.click(screen.getByRole('button', { name: 'Fetch source again' }));
    expect(fetches).toBe(2);
    const diagnostics = await screen.findByRole('button', { name: 'Copy diagnostics' });
    await user.click(diagnostics);
    expect(screen.getByRole('dialog', { name: 'Diagnostics preview' })).toBeDefined();
    expect(screen.getByText(/structural media URL metadata/)).toBeDefined();
    expect(screen.queryByText(/schema detail/)).toBeNull();
  });

  it('shows an animated spinner while fetching media', async () => {
    const user = userEvent.setup();
    let resolveFetch: (value: unknown) => void;
    const fetchPromise = new Promise(resolve => {
      resolveFetch = resolve;
    });
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockReturnValue(fetchPromise);

    await act(async () => {
      render(<Popup />);
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue('https://www.instagram.com/p/abc123/')).toBeDefined();
    });

    const fetchButton = screen.getByText('Fetch Media');
    await user.click(fetchButton);

    const loadingButton = screen.getByRole('button', { name: 'Fetching…' });
    expect(loadingButton.getAttribute('aria-busy')).toBe('true');
    expect(loadingButton.querySelector('.btn-spinner')).not.toBeNull();

    await act(async () => {
      resolveFetch!({ media: [], error: undefined });
    });
  });

  it('shows an animated spinner while downloading media', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      (message: { type: string }) => {
        if (message.type === 'FETCH_MEDIA')
          return Promise.resolve({
            media: [{ url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'first' }],
          });
        if (message.type === 'DOWNLOAD_MEDIA') return new Promise(() => {});
        return Promise.resolve({});
      }
    );

    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Fetch Media' }));
    await user.click(await screen.findByRole('button', { name: 'Download 1 Selected' }));

    const loadingButton = screen.getByRole('button', { name: 'Downloading…' });
    expect(loadingButton.getAttribute('aria-busy')).toBe('true');
    expect(loadingButton.querySelector('.btn-spinner')).not.toBeNull();
  });

  it('shows a spinner in the workspace download action', async () => {
    window.history.replaceState(
      {},
      '',
      '/popup.html?surface=workspace&source=https%3A%2F%2Fwww.instagram.com%2Fp%2Fabc123%2F'
    );
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      (message: { type: string }) => {
        if (message.type === 'FETCH_MEDIA')
          return Promise.resolve({
            media: [{ url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'first' }],
          });
        if (message.type === 'DOWNLOAD_MEDIA') return new Promise(() => {});
        return Promise.resolve({});
      }
    );

    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Fetch Media' }));
    await user.click(await screen.findByRole('button', { name: 'Download 1 Selected' }));

    const loadingButton = document.querySelector('.download-button');
    expect(loadingButton?.getAttribute('aria-busy')).toBe('true');
    expect(loadingButton?.querySelector('.btn-spinner')).not.toBeNull();
    window.history.replaceState({}, '', '/popup.html');
  });

  it('shows "No media found" when fetch returns empty', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [],
      error: undefined,
    });

    await act(async () => {
      render(<Popup />);
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue('https://www.instagram.com/p/abc123/')).toBeDefined();
    });

    const fetchButton = screen.getByText('Fetch Media');
    await user.click(fetchButton);

    await waitFor(() => {
      expect(screen.getByText('No downloadable media found.')).toBeDefined();
    });
  });

  it('toggles every item with "Select all"', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [
        { url: 'https://instagram.com/img1.jpg', type: 'image', filenameHint: 'abc123' },
        { url: 'https://instagram.com/img2.jpg', type: 'image', filenameHint: 'def456' },
      ],
      error: undefined,
    });

    await act(async () => {
      render(<Popup />);
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue('https://www.instagram.com/p/abc123/')).toBeDefined();
    });

    const fetchButton = screen.getByText('Fetch Media');
    await user.click(fetchButton);

    await waitFor(() => {
      expect(screen.getByText(/Download 2 Selected/)).toBeDefined();
    });

    const selectAllCheckbox = screen.getByLabelText('Select all');
    await user.click(selectAllCheckbox);

    await waitFor(() => {
      expect(screen.getByText('Download Selected')).toBeDefined();
    });

    await user.click(selectAllCheckbox);
    expect(screen.getByText(/Download 2 Selected/)).toBeDefined();
  });

  it('retries only the failed operation with its captured request and filename', async () => {
    const user = userEvent.setup();
    let downloadCalls = 0;
    const submissions: { operationId: string; requestId: string; filename: string }[][] = [];
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string; filename: string }[];
      }) => {
        if (message.type === 'FETCH_MEDIA')
          return {
            media: [
              { url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'first' },
              { url: 'https://instagram.com/b.jpg', type: 'image', filenameHint: 'second' },
            ],
          };
        if (message.type !== 'DOWNLOAD_MEDIA') return {};
        const operations = message.operations ?? [];
        submissions.push(operations);
        downloadCalls++;
        return {
          results: operations.map((operation, index) =>
            downloadCalls === 1 && index === 1
              ? {
                  operationId: operation.operationId,
                  requestId: operation.requestId,
                  status: 'failed',
                  failure: {
                    code: 'MEDIA_NETWORK_FAILED',
                    phase: 'media-transfer',
                    scope: 'item',
                  },
                }
              : {
                  operationId: operation.operationId,
                  requestId: operation.requestId,
                  status: 'started',
                }
          ),
        };
      }
    );
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    await user.click(screen.getByText('Download 2 Selected'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry 1 failed' })).toBeDefined()
    );
    expect(screen.getByText('MEDIA_NETWORK_FAILED')).toBeDefined();
    const firstSubmission = submissions[0]!;
    await user.click(screen.getByRole('button', { name: 'Retry 1 failed' }));
    await waitFor(() => expect(screen.getByText(/2 started, 0 failed/)).toBeDefined());
    expect(submissions).toHaveLength(2);
    expect(submissions[1]?.[0]?.operationId).toBe(firstSubmission[1]?.operationId);
    expect(submissions[1]?.[0]?.requestId).not.toBe(firstSubmission[1]?.requestId);
    expect(submissions[1]?.[0]?.filename).toBe(firstSubmission[1]?.filename);
  });

  it('refreshes an expired Instant by media identity before retrying its download', async () => {
    const user = userEvent.setup();
    let instantFetches = 0;
    const submissions: { itemIndex: number; mediaId?: string; url: string }[][] = [];
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: {
          operationId: string;
          requestId: string;
          itemIndex: number;
          mediaId?: string;
          url: string;
        }[];
      }) => {
        if (message.type === 'FETCH_INSTANTS') {
          instantFetches++;
          return {
            acquisition: 'instants',
            media:
              instantFetches === 1
                ? [
                    {
                      itemIndex: 0,
                      mediaId: 'instant-1',
                      url: 'https://instagram.com/stale.jpg',
                      type: 'image',
                      filenameHint: 'creator_instant-1',
                    },
                  ]
                : [
                    {
                      itemIndex: 0,
                      mediaId: 'other',
                      url: 'https://instagram.com/other.jpg',
                      type: 'image',
                      filenameHint: 'other',
                    },
                    {
                      itemIndex: 1,
                      mediaId: 'instant-1',
                      url: 'https://instagram.com/fresh.jpg',
                      type: 'image',
                      filenameHint: 'creator_instant-1',
                    },
                  ],
          };
        }
        if (message.type !== 'DOWNLOAD_MEDIA') return {};
        const operations = message.operations ?? [];
        submissions.push(operations);
        return {
          results: operations.map(operation => ({
            operationId: operation.operationId,
            requestId: operation.requestId,
            status: submissions.length === 1 ? 'failed' : 'started',
            ...(submissions.length === 1
              ? {
                  failure: {
                    code: 'BROWSER_DOWNLOAD_NETWORK_FAILED',
                    phase: 'browser-download',
                    scope: 'item',
                  },
                }
              : {}),
          })),
        };
      }
    );

    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Load Instants' }));
    await user.click(screen.getByRole('button', { name: 'Download 1 Selected' }));
    await user.click(screen.getByRole('button', { name: 'Refresh feed and retry' }));

    await waitFor(() => expect(screen.getByText(/1 started, 0 failed/)).toBeDefined());
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual([
      expect.objectContaining({
        itemIndex: 1,
        mediaId: 'instant-1',
        url: 'https://instagram.com/fresh.jpg',
      }),
    ]);
  });

  it('announces an Instant refresh error without clearing the existing results', async () => {
    const user = userEvent.setup();
    let instantFetches = 0;
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type === 'FETCH_INSTANTS') {
          instantFetches++;
          return instantFetches === 1
            ? {
                media: [
                  {
                    itemIndex: 0,
                    mediaId: 'instant-1',
                    url: 'https://instagram.com/stale.jpg',
                    type: 'image',
                    filenameHint: 'creator_instant-1',
                  },
                ],
              }
            : { error: 'offline' };
        }
        if (message.type !== 'DOWNLOAD_MEDIA') return {};
        const operation = message.operations?.[0];
        return operation
          ? {
              results: [
                {
                  operationId: operation.operationId,
                  requestId: operation.requestId,
                  status: 'failed',
                  failure: {
                    code: 'BROWSER_DOWNLOAD_NETWORK_FAILED',
                    phase: 'browser-download',
                    scope: 'item',
                  },
                },
              ],
            }
          : { results: [] };
      }
    );

    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Load Instants' }));
    await user.click(screen.getByRole('button', { name: 'Download 1 Selected' }));
    await user.click(screen.getByRole('button', { name: 'Refresh feed and retry' }));

    expect(await screen.findByText('GramGrab could not refresh active Instants.')).toBeDefined();
    expect(screen.getByText('creator_instant-1')).toBeDefined();
  });

  it('still reports the failed download when a refresh finds no active Instants', async () => {
    const user = userEvent.setup();
    let fetches = 0;
    mockBrowser.runtime.sendMessage.mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type === 'FETCH_INSTANTS')
          return {
            media:
              ++fetches === 1
                ? [
                    {
                      itemIndex: 0,
                      mediaId: 'instant-1',
                      url: 'https://instagram.com/stale.jpg',
                      type: 'image',
                      filenameHint: 'stale',
                    },
                  ]
                : [],
          };
        return {
          results: message.operations?.map(({ operationId, requestId }) => ({
            operationId,
            requestId,
            status: 'failed',
            failure: {
              code: 'BROWSER_DOWNLOAD_NETWORK_FAILED',
              phase: 'browser-download',
              scope: 'item',
            },
          })),
        };
      }
    );
    await act(async () => render(<Popup />));
    await user.click(screen.getByRole('button', { name: 'Load Instants' }));
    await user.click(screen.getByRole('button', { name: 'Download 1 Selected' }));
    await user.click(screen.getByRole('button', { name: 'Refresh feed and retry' }));

    expect(await screen.findByRole('button', { name: 'Load Instants' })).toBeDefined();
    const summary = screen.getByText(/0 started, 1 failed/).closest('section');
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });

  it('offers the same failed-item retry in the workspace surface', async () => {
    window.history.replaceState(
      {},
      '',
      '/popup.html?surface=workspace&source=https%3A%2F%2Fwww.instagram.com%2Fp%2Fabc123%2F'
    );
    const user = userEvent.setup();
    let attempts = 0;
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type === 'FETCH_MEDIA')
          return {
            media: [{ url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'first' }],
          };
        if (message.type === 'DOWNLOAD_MEDIA') {
          attempts++;
          const operation = message.operations?.[0];
          if (!operation) return { results: [] };
          return {
            results: [
              attempts === 1
                ? {
                    operationId: operation.operationId,
                    requestId: operation.requestId,
                    status: 'failed',
                    failure: {
                      code: 'MEDIA_NETWORK_FAILED',
                      phase: 'media-transfer',
                      scope: 'item',
                    },
                  }
                : {
                    operationId: operation.operationId,
                    requestId: operation.requestId,
                    status: 'started',
                  },
            ],
          };
        }
        return {};
      }
    );
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    await user.click(screen.getByRole('button', { name: 'Download 1 Selected' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry 1 failed' })).toBeDefined()
    );
    await user.click(screen.getByRole('button', { name: 'Retry 1 failed' }));
    await waitFor(() => expect(screen.getByText(/1 started, 0 failed/)).toBeDefined());
    window.history.replaceState({}, '', '/popup.html');
  });

  it('exports the default second when its video could not be measured first', async () => {
    const exportFrame = vi
      .spyOn(frameExecutor, 'executeFrameExport')
      .mockImplementation(async ({ operationId, requestId }) =>
        DownloadAcceptedResult.make({ operationId, requestId, status: 'started' })
      );
    const fetchVideo = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 403 }));
    onTestFinished(() => {
      exportFrame.mockRestore();
      fetchVideo.mockRestore();
    });
    mockBrowser.runtime.sendMessage.mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' }],
    });
    const user = userEvent.setup();
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));
    await user.click(await screen.findByLabelText('Frame'));
    await screen.findByRole('button', { name: 'Retry' });
    await user.click(screen.getByText('Download 1 Selected'));

    await waitFor(() => expect(exportFrame).toHaveBeenCalledOnce());
    expect(exportFrame.mock.calls[0]?.[0].frameTimestampSeconds).toBe(5);
  });

  it('exports a chosen Frame after a hand-off before its video is opened', async () => {
    const now = Date.now();
    const exportFrame = vi
      .spyOn(frameExecutor, 'executeFrameExport')
      .mockImplementation(async ({ operationId, requestId }) =>
        DownloadAcceptedResult.make({ operationId, requestId, status: 'started' })
      );
    onTestFinished(() => {
      exportFrame.mockRestore();
      window.history.replaceState({}, '', '/popup.html');
    });
    window.history.replaceState({}, '', '/popup.html?surface=workspace');
    mockBrowser.sessionStorage.get.mockResolvedValueOnce({
      [WORKSPACE_TRANSFER_KEY]: {
        version: 4,
        acquisition: { kind: 'source' },
        createdAt: now,
        expiresAt: now + 60_000,
        url: 'https://www.instagram.com/p/abc123/',
        fetchedUrl: 'https://www.instagram.com/p/abc123/',
        status: 'done',
        message: 'Ready',
        mediaItems: ['photo', 'clip'].map((filenameHint, index) => ({
          index,
          type: index === 0 ? 'image' : 'video',
          url: `https://instagram.com/${filenameHint}`,
          filenameHint,
          selected: index === 1,
        })),
        frameExportSettings: { 1: { enabled: true, timestampSeconds: 7 } },
        removeAudioIndexes: [],
      },
    });
    const user = userEvent.setup();
    await act(async () => render(<Popup />));
    const [download] = await screen.findAllByRole('button', { name: 'Download 1 Selected' });
    await user.click(download!);

    await waitFor(() => expect(screen.getByText(/1 started, 0 failed/)).toBeDefined());
    expect(exportFrame.mock.calls[0]?.[0]).toMatchObject({
      displayIndex: 1,
      frameTimestampSeconds: 7,
    });
  });

  it('runs a transferred auto-start download only once', async () => {
    const now = Date.now();
    window.history.replaceState({}, '', '/popup.html?surface=workspace');
    mockBrowser.sessionStorage.get.mockResolvedValueOnce({
      [WORKSPACE_TRANSFER_KEY]: {
        version: 4,
        acquisition: { kind: 'source' },
        createdAt: now,
        expiresAt: now + 60_000,
        url: 'https://www.instagram.com/p/abc123/',
        fetchedUrl: 'https://www.instagram.com/p/abc123/',
        status: 'done',
        message: 'Ready',
        mediaItems: [
          {
            index: 0,
            type: 'image',
            url: 'https://instagram.com/image.jpg',
            filenameHint: 'image',
            selected: true,
          },
        ],
        frameExportSettings: {},
        removeAudioIndexes: [],
        autoStartDownload: true,
      },
    });
    let downloadCalls = 0;
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type !== 'DOWNLOAD_MEDIA') return {};
        downloadCalls++;
        const operation = message.operations?.[0];
        return operation
          ? {
              results: [
                {
                  operationId: operation.operationId,
                  requestId: operation.requestId,
                  status: 'started',
                },
              ],
            }
          : { results: [] };
      }
    );

    await act(async () => render(<Popup />));

    await waitFor(() => expect(screen.getByText(/1 started, 0 failed/)).toBeDefined());
    expect(downloadCalls).toBe(1);
    window.history.replaceState({}, '', '/popup.html');
  });

  it('renders a batch storage prerequisite failure and downloads not-attempted originals', async () => {
    window.history.replaceState(
      {},
      '',
      '/popup.html?surface=workspace&source=https%3A%2F%2Fwww.instagram.com%2Fp%2Fabc123%2F'
    );
    class IdleWorker {
      addEventListener(): void {}
      terminate(): void {}
    }
    vi.stubGlobal('Worker', IdleWorker);
    Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true });
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type === 'FETCH_MEDIA')
          return {
            media: [
              { url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' },
            ],
          };
        if (message.type === 'DOWNLOAD_MEDIA') {
          const operation = message.operations?.[0];
          return operation
            ? {
                results: [
                  {
                    operationId: operation.operationId,
                    requestId: operation.requestId,
                    status: 'started',
                  },
                ],
              }
            : { results: [] };
        }
        return {};
      }
    );
    const user = userEvent.setup();
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));
    await user.click(screen.getByLabelText('Remove audio'));
    await user.click(screen.getByRole('button', { name: 'Download 1 Selected' }));
    await waitFor(() => {
      expect(screen.getByText('SILENT_STORAGE_UNAVAILABLE')).toBeDefined();
      expect(screen.getByText(/1 not attempted/)).toBeDefined();
      expect(screen.getByRole('button', { name: 'Download original' })).toBeDefined();
    });
    await user.click(screen.getByRole('button', { name: 'Download original' }));
    await waitFor(() => expect(screen.getByText(/1 started, 0 failed/)).toBeDefined());
    window.history.replaceState({}, '', '/popup.html');
  });

  describe('a photo that fails beside a video still being prepared', () => {
    async function startMixedBatch() {
      window.history.replaceState(
        {},
        '',
        '/popup.html?surface=workspace&source=https%3A%2F%2Fwww.instagram.com%2Fp%2Fabc123%2F'
      );
      const photo = Promise.withResolvers<void>();
      const inspection = Promise.withResolvers<void>();
      const processing = Promise.withResolvers<void>();
      mockBrowser.runtime.sendMessage.mockImplementation(
        async (message: {
          type: string;
          operations?: { operationId: string; requestId: string }[];
        }) => {
          if (message.type === 'FETCH_MEDIA')
            return {
              media: [
                { url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' },
                { url: 'https://instagram.com/photo.jpg', type: 'image', filenameHint: 'photo' },
              ],
            };
          if (message.type !== 'DOWNLOAD_MEDIA') return {};
          await photo.promise;
          return {
            results: message.operations?.map(({ operationId, requestId }) => ({
              operationId,
              requestId,
              status: 'failed',
              failure: {
                code: 'DOWNLOAD_UNEXPECTED_FAILURE',
                phase: 'browser-download',
                scope: 'item',
              },
            })),
          };
        }
      );
      const video = vi
        .spyOn(silentBatch, 'runSilentVideoBatch')
        .mockImplementation(async (operations, approveReencode) => {
          await inspection.promise;
          await approveReencode(
            operations.map(operation => ({
              operation,
              preflight: SilentPreflight.make({
                operationId: operation.operationId,
                requestId: operation.requestId,
                audioTrackCount: 1,
                videoCodec: 'av1',
                durationSeconds: 1,
                width: 16,
                height: 16,
                copyCompatible: false,
              }),
            }))
          );
          await processing.promise;
          return OperationBatchOutcome.make({
            outcomes: operations.map(({ operationId, requestId }) =>
              DownloadSkippedResult.make({
                operationId,
                requestId,
                status: 'skipped',
                code: 'SILENT_REENCODE_DECLINED',
              })
            ),
          });
        });
      onTestFinished(() => {
        video.mockRestore();
        window.history.replaceState({}, '', '/popup.html');
      });
      const user = userEvent.setup();
      await act(async () => render(<Popup />));
      await user.click(screen.getByText('Fetch Media'));
      await user.click(screen.getByLabelText('Remove audio'));
      await user.click(screen.getByRole('button', { name: 'Download 2 Selected' }));
      const summary = document.querySelector('.download-attempt-summary');
      if (!summary) throw new Error('Expected the attempt summary.');
      return { user, summary, photo, inspection, processing };
    }

    it('is announced at once', async () => {
      const { summary, photo } = await startMixedBatch();

      await act(async () => photo.resolve());

      await waitFor(() => expect(summary.textContent).toMatch(/0 started, 1 failed, 0 skipped/));
      expect(document.activeElement).toBe(summary);
      expect(summary.getAttribute('aria-busy')).toBe('true');
    });

    it('waits for an open re-encode question, then is announced', async () => {
      const { user, summary, photo, inspection, processing } = await startMixedBatch();
      await act(async () => inspection.resolve());
      const approve = await screen.findByRole('button', { name: 'Re-encode affected videos' });

      await act(async () => photo.resolve());
      await waitFor(() => expect(summary.textContent).toMatch(/0 started, 1 failed, 0 skipped/));
      expect(document.activeElement).toBe(approve);
      const retry = screen.getByRole('button', { name: 'Retry 1 failed' });
      expect(retry).toHaveProperty('disabled', true);

      await user.click(screen.getByRole('button', { name: 'Skip affected videos' }));
      expect(document.activeElement).toBe(summary);
      expect(summary.getAttribute('aria-busy')).toBe('true');

      await act(async () => processing.resolve());
      await waitFor(() => expect(summary.textContent).toMatch(/0 started, 1 failed, 1 skipped/));
      expect(retry).toHaveProperty('disabled', false);
    });

    it('leaves focus in an open diagnostics preview when another item fails', async () => {
      const { user, summary, photo, inspection, processing } = await startMixedBatch();
      await act(async () => inspection.resolve());
      await user.click(await screen.findByRole('button', { name: 'Skip affected videos' }));
      await act(async () => photo.resolve());
      const trigger = await screen.findByRole('button', { name: 'Copy diagnostics' });
      await user.click(trigger);
      const preview = screen.getByRole('dialog', { name: 'Diagnostics preview' });

      await act(async () => processing.reject(new Error('The media worker stopped.')));

      await waitFor(() => expect(summary.textContent).toMatch(/0 started, 2 failed, 0 skipped/));
      expect(preview.contains(document.activeElement)).toBe(true);
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    });

    it('is announced once, so a later result leaves focus where the person moved it', async () => {
      const { user, summary, photo, inspection, processing } = await startMixedBatch();
      await act(async () => inspection.resolve());
      await user.click(await screen.findByRole('button', { name: 'Skip affected videos' }));
      await act(async () => photo.resolve());
      await waitFor(() => expect(document.activeElement).toBe(summary));
      const history = screen.getByRole('button', { name: 'History' });
      act(() => history.focus());

      await act(async () => processing.resolve());

      await waitFor(() => expect(summary.textContent).toMatch(/0 started, 1 failed, 1 skipped/));
      expect(document.activeElement).toBe(history);
    });
  });

  it('previews diagnostics before copying and restores focus to the trigger', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (message: {
        type: string;
        operations?: { operationId: string; requestId: string }[];
      }) => {
        if (message.type === 'FETCH_MEDIA')
          return {
            media: [{ url: 'https://instagram.com/a.jpg', type: 'image', filenameHint: 'a' }],
          };
        const operation = message.operations?.[0];
        return operation
          ? {
              results: [
                {
                  operationId: operation.operationId,
                  requestId: operation.requestId,
                  status: 'failed',
                  failure: {
                    code: 'DOWNLOAD_UNEXPECTED_FAILURE',
                    phase: 'browser-download',
                    scope: 'item',
                    cause: { message: 'technical detail' },
                  },
                },
              ],
            }
          : {};
      }
    );
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    await act(async () => render(<Popup />));
    await user.click(screen.getByText('Fetch Media'));
    await user.click(screen.getByText('Download 1 Selected'));
    const trigger = await screen.findByRole('button', { name: 'Copy diagnostics' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Diagnostics preview' })).toBeDefined();
    expect(screen.getByText(/structural media URL metadata/)).toBeDefined();
    expect(screen.queryByText(/technical detail/)).toBeNull();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.click(trigger);
    const copyButtons = screen.getAllByRole('button', { name: 'Copy diagnostics' });
    const copyButton = copyButtons.at(-1);
    if (!copyButton) throw new Error('Expected the diagnostics copy button.');
    await user.click(copyButton);
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(expect.any(String)));
    const copied = clipboard.writeText.mock.calls.at(-1)?.[0];
    expect(copied).toContain('"diagnosticsVersion": 2');
    expect(copied).not.toContain('technical detail');
  });

  it('plays a video preview without changing its selection, and pauses it to pick a Frame', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' }],
      error: undefined,
    });

    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));

    await waitFor(() => {
      expect(screen.getByText('Frame')).toBeDefined();
    });

    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue();
    onTestFinished(() => {
      play.mockRestore();
      pause.mockRestore();
    });
    await user.click(screen.getByRole('button', { name: 'Play item 01' }));

    expect(play).toHaveBeenCalledOnce();
    expect(screen.getByLabelText<HTMLInputElement>('Frame').checked).toBe(false);
    pause.mockClear();
    await user.click(screen.getByLabelText('Frame'));
    expect(pause).toHaveBeenCalledOnce();
    expect(screen.getByLabelText<HTMLInputElement>('Select all').checked).toBe(true);
  });

  it('fetches a video without preview metadata in the popup and reports a refused link', async () => {
    const user = userEvent.setup();
    const fetchVideo = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 403, statusText: 'Forbidden' }));
    onTestFinished(() => fetchVideo.mockRestore());
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' }],
      error: undefined,
    });
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    await user.click(await screen.findByLabelText('Frame'));

    expect(
      await screen.findByText(
        'Media link expired. Fetch the source again to get a fresh media link.'
      )
    ).toBeDefined();
    expect(fetchVideo).toHaveBeenCalledWith('https://instagram.com/video.mp4', {
      credentials: 'omit',
    });
  });

  it('loads video previews in CORS mode so a CDN Cross-Origin-Resource-Policy cannot block them', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' }],
      error: undefined,
    });
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    expect(document.querySelector('video')?.crossOrigin).toBe('anonymous');
  });

  it('uses an accessible, timestamped frame selector for video exports', async () => {
    const user = userEvent.setup();
    (mockBrowser.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      media: [{ url: 'https://instagram.com/video.mp4', type: 'video', filenameHint: 'clip' }],
      error: undefined,
    });
    await act(async () => {
      render(<Popup />);
    });
    await user.click(screen.getByText('Fetch Media'));
    const preview = document.querySelector('video')!;
    Object.defineProperty(preview, 'duration', { configurable: true, value: 12 });
    await user.click(screen.getByLabelText('Frame'));

    const slider = screen.getByRole('slider', { name: 'Frame timestamp for item 01' });
    expect(slider.getAttribute('aria-valuetext')).toBe('5 seconds');
    expect(screen.getByText('00:05')).toBeDefined();
    fireEvent.change(slider, { target: { value: '6' } });
    expect(slider.getAttribute('aria-valuetext')).toBe('6 seconds');
    fireEvent.change(slider, { target: { value: '0' } });
    await user.click(screen.getByLabelText('Frame'));
    await user.click(screen.getByLabelText('Frame'));
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('0 seconds');
  });
});
