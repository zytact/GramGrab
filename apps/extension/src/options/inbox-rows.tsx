import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { DiscoverySummary } from '@gramgrab/protocol';
import { ROW_CHUNK } from './row-chunk.ts';

const LOAD_AHEAD = '1200px';

const idsOf = (entries: readonly DiscoverySummary[]) => entries.map(entry => entry.entryId);

const firstChunk = (entries: readonly DiscoverySummary[], view: string) => ({
  view,
  ids: new Set(idsOf(entries.slice(0, ROW_CHUNK))) as ReadonlySet<string>,
});

export function useLoadedRows(entries: readonly DiscoverySummary[], view: string) {
  const list = useRef<HTMLUListElement>(null);
  const [current, setCurrent] = useState(() => firstChunk(entries, view));
  const { ids } = current.view === view ? current : firstChunk(entries, view);
  const lastLoaded = entries.findLastIndex(entry => ids.has(entry.entryId));
  const count = Math.max(ROW_CHUNK, lastLoaded + 1);
  const loaded = entries.slice(0, count);
  if (current.view !== view || loaded.some(entry => !ids.has(entry.entryId)))
    setCurrent({ view, ids: new Set([...ids, ...idsOf(loaded)]) });
  return {
    list,
    loaded,
    showMore: () =>
      setCurrent({ view, ids: new Set([...ids, ...idsOf(entries.slice(0, count + ROW_CHUNK))]) }),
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
