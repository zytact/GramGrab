import { flushSync } from 'react-dom';

const STAGE_TRANSITION = 'media-stage';

const canMorph = () =>
  typeof document.startViewTransition === 'function' &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function morphIntoStage(source: HTMLElement | undefined, update: () => void): void {
  if (!canMorph()) {
    update();
    return;
  }
  source?.style.setProperty('view-transition-name', STAGE_TRANSITION);
  const transition = document.startViewTransition(() => {
    source?.style.removeProperty('view-transition-name');
    flushSync(update);
  });
  transition.ready.catch(() => undefined);
}
