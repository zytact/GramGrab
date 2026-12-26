import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { DiscoverySummary } from '@gramgrab/protocol';

export const ROW_CHUNK = 300;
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

function pressesEnd(event: Event, feed: Element | null | undefined) {
  if (!(event instanceof KeyboardEvent) || event.key !== 'End' || event.shiftKey) return false;
  const from = event.target === document.body ? getSelection()?.anchorNode : event.target;
  return from instanceof Node && !!feed?.contains(from);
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
  const [toEnd, setToEnd] = useState(false);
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
  useEffect(() => {
    const events = ['keydown', 'wheel', 'pointerdown'] as const;
    const follow = (event: Event) => {
      const end = pressesEnd(event, button.current?.closest('.opt-feed'));
      if (end) event.preventDefault();
      setToEnd(end);
    };
    for (const name of events) document.addEventListener(name, follow);
    return () => {
      for (const name of events) document.removeEventListener(name, follow);
    };
  }, []);
  const loadTowardsEnd = useEffectEvent(() => {
    const feed = button.current?.closest('.opt-feed');
    flushSync(onReach);
    if (feed && remaining <= ROW_CHUNK) feed.scrollTop = feed.scrollHeight;
  });
  useEffect(() => {
    if (!toEnd) return;
    const frame = requestAnimationFrame(() => loadTowardsEnd());
    return () => cancelAnimationFrame(frame);
  }, [toEnd, loaded]);
  return (
    <button ref={button} className="opt-btn opt-show-more" onClick={showAndFocus}>
      Show more ({remaining} left)
    </button>
  );
}
