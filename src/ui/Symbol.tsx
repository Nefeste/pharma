// Знаки панели завода. Одна сетка и толщина штриха для всех масштабов, цвет наследуется от кнопки.
const paths = {
  seats: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
  stock: 'M3 8l9-5 9 5v13H3zM7 21V11h10v10M7 14h10M7 17h10',
  morning: 'M3 18h18M6 21h12M6 15a6 6 0 1 1 12 0M12 3v2M3 7l2 2M19 9l2-2',
  cash: 'M20 8H4a2 2 0 0 1 0-4h14v4M2 6v12a2 2 0 0 0 2 2h16V8M21 12h-6v4h6z',
  lab: 'M8 3h8M10 3v7l-6 9q-1 2 1 2h14q2 0 1-2l-6-9V3M8 14h8',
  now: 'M3 12h4l3-8 4 16 3-8h4',
  journal: 'M5 3h15v18H5zM3 7h4M3 12h4M3 17h4M11 8h5M11 12h5',
  kpi: 'M3 3v17h18M8 15v-5M13 15V5M18 15v-3',
  policies: 'M3 7h5m4 0h9M3 17h10m4 0h4M8 4h4v6H8zM13 14h4v6h-4z',
  sop: 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M8 15l3 3 5-5',
  portfolio: 'M3 7h18v13H3zM8 7V4h8v3M3 12l9 2 9-2M12 13v3',
  chronicle: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
  letters: 'M3 5h18v14H3zM3 6l9 7 9-7',
  goals: 'M5 21V3M5 4h8l1 2h6l-2 4 2 4h-7l-1-2H5',
  gantt: 'M3 3v18M7 6h8v2H7zM11 12h10v2H11zM7 18h6v2H7z',
  inv: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6M10 7v3m0 3h.1',
  ref: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  menu: 'M4 6h16M4 12h16M4 18h16',
  pause: 'M8 5h2v14H8zM15 5h2v14h-2z',
  event: 'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20h4M12 2v1',
  settings: 'M9 4l1-2h4l1 2 2 1 2-1 2 4-1 2v4l1 2-2 4-2-1-2 1-1 2h-4l-1-2-2-1-2 1-2-4 1-2v-4L3 8l2-4 2 1zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  plain: 'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  load: 'M3 17a10 10 0 1 1 18 0M12 15l5-6M5 13h1M12 6v1M18 13h1M10 18h4',
  bottle: 'M4 3h16M4 21h16M6 3v4l5 5-5 5v4M18 3v4l-5 5 5 5v4M9 7h6',
  andon: 'M12 3L2 21h20zM12 10v4m0 3h.1',
  losses: 'M3 6l6 6 4-4 8 10M15 18h6v-6',
  people: 'M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20a6 6 0 0 1 12 0M16 5a3 3 0 0 1 0 6M17 14q5 1 5 6',
  build: 'M3 20l9-10 3 3-9 9zM9 7l5-5 6 6 1 5-4-3-2 2z',
  pin: 'M19 10q0 5-7 12-7-7-7-12a7 7 0 1 1 14 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  up: 'M5 13l7-7 7 7M5 20l7-7 7 7',
  down: 'M5 9l7 7 7-7',
};

export function SymbolIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="hud-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
