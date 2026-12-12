import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import type { Watch } from './contracts.ts';
import { applyAvatarCheck } from './discoveries.ts';

const NOW = 1_800_000_000_000;

const watch: Watch = {
  id: '00000000-0000-4000-8000-000000000001',
  viewerId: '1001',
  targetId: '2002',
  username: 'instagram',
  createdAt: NOW,
  enabled: true,
  kinds: ['avatar'],
  actions: ['collect'],
  tracking: {},
  discoveries: [],
};

describe('Avatar checks', () => {
  it('records the first picture and discovers each later change, even back to an earlier one', () => {
    const pictures = fc.array(fc.constantFrom('picture_a', 'picture_b', 'picture_c'), {
      minLength: 1,
      maxLength: 12,
    });
    fc.assert(
      fc.property(pictures, observed => {
        const checked = observed.reduce(
          (current, pictureId, index) =>
            applyAvatarCheck(current, pictureId, {
              checkId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
              now: NOW + index,
            }).watch,
          watch
        );
        const changes = observed.filter(
          (pictureId, index) => index > 0 && pictureId !== observed[index - 1]
        );
        expect(
          checked.discoveries.map(discovery =>
            discovery.ref._tag === 'Avatar' ? discovery.ref.pictureId : discovery.ref.mediaId
          )
        ).toEqual(changes);
        expect(checked.tracking.avatar?.pictureId).toBe(observed.at(-1));
      })
    );
  });
});
