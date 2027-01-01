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
  next: 'M9 5l7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  download: 'M12 3v12m-5-5 5 5 5-5M4 20h16',
  tab: 'M13 4h7v7m0-7-10 10M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  home: 'M4 11 12 4l8 7v9h-5v-6H9v6H4Z',
  status:
    'M9 3.5a9 9 0 0 0-6 8M4 16a9 9 0 0 0 16 0M21 11.5a9 9 0 0 0-6-8M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z',
  inbox: 'M4 13 7 4h10l3 9v7H4ZM4 13h5l1 3h4l1-3h5',
  attention: 'M12 3 2 20h20ZM12 9v5m0 3v.1',
  watches: 'M18 9a6 6 0 0 0-12 0c0 5-2 5-2 8h16c0-3-2-3-2-8ZM10 20q2 2 4 0',
  history: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
  instants: 'M9.8 4.2C4.3 4.4 2.5 5.6 2.6 11.5 2.7 18.6 4 21.3 11 21.3s8.6-1.8 8.9-6.3',
} as const;

const INSTANTS_STAR =
  'M15.37 1.50L17.50 4.98L21.07 3.03L19.12 6.60L22.60 8.73L18.53 8.83L18.43 12.90L16.30 9.42L12.73 11.37L14.68 7.80L11.20 5.67L15.27 5.57Z';

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
      {name === 'instants' && <path d={INSTANTS_STAR} fill="currentColor" strokeWidth="0.5" />}
    </svg>
  );
}
