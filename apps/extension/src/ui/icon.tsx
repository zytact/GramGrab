const PATHS = {
  rotate: 'M20 4v6h-6M20 10a8 8 0 1 0 0 5',
  crop: 'M6 2v16h16M2 6h16v16',
  frame: 'M4 7h4l2-3h4l2 3h4v13H4ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  mute: 'M4 9v6h4l5 4V5L8 9ZM17 9l5 6m0-6-5 6',
  check: 'm5 12 5 5 9-10',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
  play: 'M8 5l11 7-11 7Z',
  image: 'M4 5h16v14H4ZM4 16l5-5 4 4 3-3 4 4',
  alert: 'M12 5v9m0 4v.1',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
