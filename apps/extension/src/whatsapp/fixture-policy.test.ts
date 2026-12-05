import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vite-plus/test';

describe('WhatsApp repository fixture policy', () => {
  it('commits policy only, never a WhatsApp capture or derived artifact', async () => {
    await expect(readdir('apps/extension/src/whatsapp/__fixtures__')).resolves.toEqual([
      'README.md',
    ]);
  });
});
