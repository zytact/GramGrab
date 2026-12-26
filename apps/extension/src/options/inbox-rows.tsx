import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { DiscoverySummary } from '@gramgrab/protocol';

export const ROW_CHUNK = 50;
const LOAD_AHEAD = '1200px';

const idsOf = (entries: readonly DiscoverySummary[]) => entries.map(entry => entry.entryId);

export function useLoadedRows(entries: readonly DiscoverySummary[]) {
  const list = useRef<HTMLUListElement>(null);
  const [loadedIds, setLoadedIds] = useState<ReadonlySet<string>>(
    () => new Set(idsOf(entries.slice(0, ROW_CHUNK)))
  );
  const lastLoaded = entries.findLastIndex(entry => loadedIds.has(entry.entryId));
  const count = Math.max(ROW_CHUNK, lastLoaded + 1);
  const loaded = entries.slice(0, count);
  if (loaded.some(entry => !loadedIds.has(entry.entryId)))
    setLoadedIds(new Set([...loadedIds, ...idsOf(loaded)]));
  return {
    list,
    loaded,
    showMore: () =>
      setLoadedIds(current => new Set([...current, ...idsOf(entries.slice(0, count + ROW_CHUNK))])),
  };
}

export function ShowMoreRows({
  loaded,
  remaining,
  onReach,
  list,
}: {
  loaded: number;
  remaining: number;
  onReach: () => void;
  list: RefObject<HTMLUListElement | null>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const showAndFocus = () => {
    flushSync(onReach);
    list.current?.children[loaded]?.querySelector('a')?.focus();
  };
  const reach = useEffectEvent(() => {
    if (document.activeElement === button.current) showAndFocus();
    else onReach();
  });
  useEffect(() => {
    const target = button.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      changes => {
        if (changes.some(change => change.isIntersecting)) reach();
      },
      { root: target.closest('.opt-feed'), rootMargin: LOAD_AHEAD }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [loaded]);
  return (
    <button ref={button} className="opt-btn opt-show-more" onClick={showAndFocus}>
      Show more ({remaining} left)
    </button>
  );
}
