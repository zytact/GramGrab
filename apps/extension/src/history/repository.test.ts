import { FastCheck as fc, Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { FrameExport } from '@gramgrab/protocol';
import { nameFreeFilename } from '../whatsapp/filename.ts';
import { WHATSAPP_PHOTO_MIME_TYPES } from '../whatsapp/limits.ts';
import { protocolHistoryEntry } from './protocol.ts';
import { getMockBrowser, resetBrowserMocks } from '../test/setup.ts';
import {
  appendHistory,
  appendHistoryEntries,
  appendWhatsAppHistoryReceipt,
  getHistory,
  removeHistoryEntries,
  restoreHistoryEntry,
} from './repository.ts';
import {
  isWhatsAppHistoryReceipt,
  WhatsAppHistoryReceipt,
  type DownloadHistoryEntry,
  type HistoryEntry,
} from './contracts.ts';

describe('download history origin migration', () => {
  beforeEach(resetBrowserMocks);

  it('migrates URL-only version 2 entries without changing their meaning', async () => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValueOnce({
      'download-history': {
        version: 2,
        entries: [
          {
            id: 'legacy-entry',
            sourceUrl: 'https://www.instagram.com/p/example/',
            sourceKind: 'post',
            itemIndex: 0,
            mediaId: 'media-1',
            mediaType: 'image',
            filenameHint: 'example',
            exportMode: 'direct',
            downloadedAt: 1,
            outcome: 'accepted',
          },
        ],
      },
    });

    await expect(getHistory()).resolves.toEqual({
      kind: 'ok',
      repaired: true,
      entries: [
        expect.objectContaining({
          id: 'legacy-entry',
          origin: {
            kind: 'source',
            sourceUrl: 'https://www.instagram.com/p/example/',
            sourceKind: 'post',
          },
          mediaId: 'media-1',
          exportMode: 'direct',
        }),
      ],
    });
  });

  it('persists an Instant origin without an ephemeral media URL or private response data', async () => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({});
    await appendHistory({
      id: 'instant-entry',
      origin: { kind: 'instants' },
      itemIndex: 0,
      mediaId: 'instant-media-1',
      mediaType: 'video',
      filenameHint: 'creator_instant_1',
      exportMode: 'silent',
      downloadedAt: 2,
      outcome: 'accepted',
    });

    const stored = vi.mocked(getMockBrowser().storage.set).mock.calls[0]?.[0];
    expect(stored).toMatchObject({
      'download-history': {
        version: 4,
        entries: [expect.objectContaining({ origin: { kind: 'instants' } })],
      },
    });
    expect(JSON.stringify(stored)).not.toContain('https://');
    expect(JSON.stringify(stored)).not.toContain('manifest');
  });

  it('persists a WhatsApp receipt with exactly its five safe fields', async () => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({});
    await appendWhatsAppHistoryReceipt(
      WhatsAppHistoryReceipt.make({
        source: 'whatsapp',
        mediaKind: 'photo',
        timestamp: 1,
        savedFilename: 'whatsapp-visible-status-20260101T000000Z.jpg',
        outcome: 'accepted',
      })
    );

    const stored = vi.mocked(getMockBrowser().storage.set).mock.calls[0]?.[0];
    if (!stored) throw new Error('Expected a persisted History store.');
    const receipt = (stored['download-history'] as { entries: unknown[] }).entries[0];
    expect(receipt).toEqual({
      source: 'whatsapp',
      mediaKind: 'photo',
      timestamp: 1,
      savedFilename: 'whatsapp-visible-status-20260101T000000Z.jpg',
      outcome: 'accepted',
    });
    expect(Object.keys(receipt as object).sort()).toEqual([
      'mediaKind',
      'outcome',
      'savedFilename',
      'source',
      'timestamp',
    ]);
  });

  it.each([{ captureId: 'must-not-persist' }, { savedFilename: 'Status from a contact.mp4' }])(
    'rejects a WhatsApp receipt that could name someone while reading History',
    async change => {
      vi.mocked(getMockBrowser().storage.get).mockResolvedValue({
        'download-history': {
          version: 4,
          entries: [
            {
              source: 'whatsapp',
              mediaKind: 'video',
              timestamp: 1,
              savedFilename: 'whatsapp-visible-status-20260101T000000Z.mp4',
              outcome: 'accepted',
              ...change,
            },
          ],
        },
      });

      await expect(getHistory()).resolves.toEqual({ kind: 'ok', entries: [], repaired: true });
    }
  );

  it.each([2, 3, 4])('decodes export settings in version %i History', async version => {
    const origin =
      version === 2
        ? { sourceUrl: 'https://www.instagram.com/p/example/', sourceKind: 'post' }
        : {
            origin: {
              kind: 'source',
              sourceUrl: 'https://www.instagram.com/p/example/',
              sourceKind: 'post',
            },
          };
    const entry = {
      ...origin,
      itemIndex: 0,
      mediaType: 'video',
      filenameHint: 'instagram',
      downloadedAt: 1,
      outcome: 'accepted',
    };
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({
      'download-history': {
        version,
        entries: [
          {
            ...entry,
            id: 'valid',
            requestedExport: { mode: { _tag: 'FrameExport', timestampSeconds: 1.5 }, rotation: 90 },
          },
          {
            ...entry,
            id: 'invalid',
            requestedExport: { mode: { _tag: 'FrameExport', timestampSeconds: -1 } },
          },
        ],
      },
    });

    const history = await getHistory();
    expect(history).toMatchObject({ kind: 'ok', repaired: true, entries: [{ id: 'valid' }] });
    if (history.kind !== 'ok') throw new Error('Expected supported History.');
    const saved = history.entries.find(entry => 'id' in entry && entry.id === 'valid');
    if (!saved || !('id' in saved)) throw new Error('Expected the valid History entry.');
    expect(saved.requestedExport?.mode).toBeInstanceOf(FrameExport);
    expect(saved.requestedExport).toMatchObject({
      mode: { timestampSeconds: 1.5 },
      rotation: 90,
    });
  });

  it('keeps a recorded crop and drops an entry whose crop leaves the frame', async () => {
    const entry = {
      origin: {
        kind: 'source',
        sourceUrl: 'https://www.instagram.com/p/example/',
        sourceKind: 'post',
      },
      itemIndex: 0,
      mediaType: 'image',
      filenameHint: 'instagram',
      downloadedAt: 1,
      outcome: 'accepted',
    };
    const crop = { x: 0.25, y: 0, width: 0.5, height: 1 };
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({
      'download-history': {
        version: 4,
        entries: [
          { ...entry, id: 'valid', crop },
          { ...entry, id: 'invalid', crop: { ...crop, x: 0.75 } },
        ],
      },
    });

    await expect(getHistory()).resolves.toMatchObject({
      kind: 'ok',
      repaired: true,
      entries: [{ id: 'valid', crop }],
    });
  });
});

describe('batched history writes', () => {
  beforeEach(resetBrowserMocks);

  const entry = (id: string): DownloadHistoryEntry => ({
    id,
    origin: { kind: 'instants' },
    itemIndex: 0,
    mediaType: 'image',
    filenameHint: id,
    downloadedAt: 1,
    outcome: 'accepted',
  });

  it('writes one store update for a whole batch of entries', async () => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({});
    await appendHistoryEntries([entry('a'), entry('b'), entry('c')]);

    expect(vi.mocked(getMockBrowser().storage.set).mock.calls).toHaveLength(1);
    expect(vi.mocked(getMockBrowser().storage.set).mock.calls[0]?.[0]).toMatchObject({
      'download-history': {
        entries: [
          expect.objectContaining({ id: 'a' }),
          expect.objectContaining({ id: 'b' }),
          expect.objectContaining({ id: 'c' }),
        ],
      },
    });
  });

  it('restores a removed entry to its place, and refuses one it cannot read', async () => {
    const at = (id: string, downloadedAt: number) => ({ ...entry(id), downloadedAt });
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({
      'download-history': { version: 4, entries: [at('a', 1), at('c', 3)] },
    });
    await expect(restoreHistoryEntry(at('b', 2))).resolves.toEqual([
      expect.objectContaining({ id: 'a' }),
      expect.objectContaining({ id: 'b' }),
      expect.objectContaining({ id: 'c' }),
    ]);
    await expect(
      restoreHistoryEntry({ source: 'whatsapp', displayName: 'someone' })
    ).rejects.toThrow('unreadable');
    expect(vi.mocked(getMockBrowser().storage.set).mock.calls).toHaveLength(1);
  });

  it('removes every requested entry in one store update', async () => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValue({
      'download-history': { version: 4, entries: [entry('a'), entry('b'), entry('c')] },
    });
    await expect(removeHistoryEntries(['a', 'c'])).resolves.toEqual([
      expect.objectContaining({ id: 'b' }),
    ]);
    expect(vi.mocked(getMockBrowser().storage.set).mock.calls).toHaveLength(1);
  });
});

describe('download history repair properties', () => {
  beforeEach(resetBrowserMocks);

  const exportMode = fc.oneof(
    fc.record({ exportMode: fc.constantFrom('direct', 'silent') }),
    fc.record({ exportMode: fc.constant('frame'), frameTimestampSeconds: fc.nat({ max: 600 }) }),
    fc.record({})
  );
  const instagramEntry = fc
    .tuple(
      fc.record({
        id: fc.uuid(),
        origin: fc.oneof(
          fc.constant({ kind: 'instants' as const }),
          fc.stringMatching(/^[A-Za-z0-9_-]{1,11}$/u).map(code => ({
            kind: 'source' as const,
            sourceUrl: `https://www.instagram.com/p/${code}/`,
            sourceKind: 'post' as const,
          })),
          fc.constant({
            kind: 'source' as const,
            sourceUrl: 'https://www.instagram.com/instagram/',
            sourceKind: 'profile' as const,
          })
        ),
        itemIndex: fc.nat({ max: 20 }),
        mediaType: fc.constantFrom('image' as const, 'video' as const),
        filenameHint: fc.string({ minLength: 1, maxLength: 20 }),
        downloadedAt: fc.oneof(fc.constant(0), fc.nat()),
        outcome: fc.constant('accepted' as const),
      }),
      fc.record(
        {
          mediaId: fc.string({ minLength: 1, maxLength: 12 }),
          rotation: fc.constantFrom(90, 180, 270),
          crop: fc.constant({ x: 0.1, y: 0.2, width: 0.5, height: 0.5 }),
          recovery: fc.constantFrom('original', 'reencode'),
        },
        { requiredKeys: [] }
      ),
      exportMode
    )
    .map(([required, optional, mode]) => ({ ...required, ...optional, ...mode }));
  const whatsappReceipt = fc
    .tuple(fc.nat(), fc.constantFrom(...WHATSAPP_PHOTO_MIME_TYPES))
    .map(([timestamp, mimeType]) => ({
      source: 'whatsapp' as const,
      mediaKind: 'photo' as const,
      timestamp,
      savedFilename: nameFreeFilename(timestamp, mimeType),
      outcome: 'accepted' as const,
    }));
  const oddValue = fc.oneof(
    fc.constantFrom('', -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, null, 'frame', 45),
    fc.anything()
  );
  const stored = fc.array(
    fc.oneof(
      instagramEntry.map(entry => ({ entry, sound: true })),
      whatsappReceipt.map(entry => ({ entry, sound: true })),
      fc.tuple(instagramEntry, fc.nat(), oddValue).map(([entry, at, value]) => {
        const fields = Object.keys(entry);
        return { entry: { ...entry, [fields[at % fields.length]!]: value }, sound: false };
      }),
      fc.anything().map(entry => ({ entry, sound: false }))
    ),
    { maxLength: 12 }
  );

  const listable = (entry: HistoryEntry) =>
    isWhatsAppHistoryReceipt(entry) || Option.isSome(protocolHistoryEntry(entry));

  it('keeps every sound entry, in order, and lists only entries the CLI can read', async () => {
    await fc.assert(
      fc.asyncProperty(stored, async slots => {
        vi.mocked(getMockBrowser().storage.get).mockResolvedValueOnce({
          'download-history': { version: 4, entries: slots.map(slot => slot.entry) },
        });
        const history = await getHistory();
        if (history.kind !== 'ok') throw new Error(`Unexpected ${history.kind} history`);
        const sound = slots.filter(slot => slot.sound).map(slot => slot.entry);
        const kept = history.entries.filter(entry =>
          sound.some(candidate => JSON.stringify(candidate) === JSON.stringify(entry))
        );

        expect(history.entries.filter(entry => !listable(entry))).toEqual([]);
        expect(kept.map(entry => JSON.stringify(entry))).toEqual(
          sound.map(entry => JSON.stringify(entry))
        );
        expect(history.repaired).toBe(history.entries.length !== slots.length);
      })
    );
  });
});

describe('stored entry validation', () => {
  beforeEach(resetBrowserMocks);

  const valid = {
    id: 'entry',
    origin: {
      kind: 'source',
      sourceUrl: 'https://www.instagram.com/p/example/',
      sourceKind: 'post',
    },
    itemIndex: 0,
    mediaId: 'media-1',
    mediaType: 'image',
    filenameHint: 'instagram',
    downloadedAt: 1,
    outcome: 'accepted',
  };
  const receipt = {
    source: 'whatsapp',
    mediaKind: 'photo',
    timestamp: 1,
    savedFilename: 'whatsapp-visible-status-20260101T000000Z.jpg',
    outcome: 'accepted',
  };
  const read = async (entries: readonly unknown[]) => {
    vi.mocked(getMockBrowser().storage.get).mockResolvedValueOnce({
      'download-history': { version: 4, entries },
    });
    const history = await getHistory();
    if (history.kind !== 'ok') throw new Error(`Unexpected ${history.kind} history`);
    return history.entries;
  };

  it.each([
    ['an empty id', { id: '' }],
    ['an empty filename hint', { filenameHint: '' }],
    ['a negative download time', { downloadedAt: -1 }],
    ['an unknown origin kind', { origin: { ...valid.origin, kind: 'saved' } }],
    ['an invalid requested export', { requestedExport: { mode: { _tag: 'Unknown' } } }],
  ])('drops an entry with %s, as the CLI would', async (_, change) => {
    const entry = { ...valid, ...change };
    expect(Option.isNone(protocolHistoryEntry(entry as DownloadHistoryEntry))).toBe(true);
    await expect(read([entry])).resolves.toEqual([]);
  });

  it('keeps an entry with an empty media id, as the CLI would', async () => {
    const entry = { ...valid, mediaId: '' };
    expect(Option.isSome(protocolHistoryEntry(entry as DownloadHistoryEntry))).toBe(true);
    await expect(read([entry])).resolves.toEqual([{ ...entry, requestedExport: undefined }]);
  });

  it('keeps Instagram entries and WhatsApp receipts in their stored order', async () => {
    const second = { ...valid, id: 'second', itemIndex: 1 };
    const entries = await read([valid, receipt, second]);

    expect(entries.map(entry => ('id' in entry ? entry.id : entry.source))).toEqual([
      'entry',
      'whatsapp',
      'second',
    ]);
    expect(entries[1]).toBeInstanceOf(WhatsAppHistoryReceipt);
  });

  it('reads an Instagram entry that also carries a WhatsApp source field', async () => {
    const entry = { ...valid, source: 'whatsapp' };
    await expect(read([entry])).resolves.toEqual([{ ...entry, requestedExport: undefined }]);
  });
});
