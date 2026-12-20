// Передача не меняет приоритет и не создаёт нового результата или задачи.
import type { ContentDb } from '../content/types';
import { HOUR, momentOf } from './core/calendar';
import { coversOn } from './leave';
import { planOf } from './plant';
import { spanOn } from './shifts';
import { takesAt } from './staff';
import { acceptReview } from './tasks';
import type { Notice, PlantState, RoomReading, Task } from './types';

// Время выхода по графику, без обещания свободного и допущенного сотрудника.
export function nextReview(db: ContentDb, s: PlantState, t: Task) {
  const day = momentOf(s.start, s.t).day;
  for (let z = day; z <= day + 14; z++) {
    const cover = coversOn(s, z);
    let first: number | undefined;
    for (const p of Object.values(s.people)) {
      if (t.not?.includes(p.id) || !(t.roles.includes(p.role) || cover.get(p.id)?.some(r => t.roles.includes(r)))) continue;
      const span = spanOn(db, s, p, z);
      if (span && span[0] > s.t && (first === undefined || span[0] < first)) first = span[0];
    }
    if (first !== undefined) return first;
  }
}

function pass(db: ContentDb, s: PlantState, t: Task, by: 'player' | 'auto'): Notice | undefined {
  const q = s.tests[t.test!];
  if (q?.state !== 'review' || q.transfer) return;
  const until = nextReview(db, s, t);
  if (until === undefined) return;
  q.transfer = { measured: t.created, at: s.t, until, by };
  return { kind: 'reviewPassed', test: q.id, until };
}

export function passReview(db: ContentDb, s: PlantState, test: string, person?: string): Notice[] {
  const t = s.open.map(id => s.tasks[id]).find(t => t.kind === 'review' && t.test === test);
  const q = s.tests[test];
  if (t && q?.state === 'review') {
    if (person === undefined) {
      const note = pass(db, s, t, 'player');
      if (note) return [note];
    } else if (person !== q.by && acceptReview(db, s, t, person)) return [];
  }
  return [{ kind: 'refused', cmd: 'passReview', why: 'planChanged' }];
}

// Учебный ряд первой главы. Игровой ориентир, не технологический норматив.
export const ROOM_GUIDE = 240;
const episode: Record<number, RoomReading['sample'] | 'gap'> = {
  1: { temp10: 221, humidity: 41, pressure: 14 },
  2: 'gap',
  4: { temp10: 226, humidity: 42, pressure: 13 },
  6: { temp10: 249, humidity: 44, pressure: 13 },
  8: { temp10: 232, humidity: 43, pressure: 14 },
};

export function signal(r: RoomReading, previous?: RoomReading): Extract<Notice, { kind: 'roomSignal' }>['state'] {
  return !r.sample ? 'missing' : r.sample.temp10 > ROOM_GUIDE ? 'outside' :
    previous && !previous.sample ? 'back' : 'normal';
}

export function handoverHour(db: ContentDb, s: PlantState, notices: Notice[]) {
  const sc = db.scenarios[s.scenario];
  const hour = (s.t - sc.warm) / HOUR - sc.start.hour;
  if (hour <= 0 || s.scenario === 'scn.proto') return;
  // Ночные результаты попадают в журнал при ближайшем обходе. Автопередача
  // ничего не удерживает, даже если до выхода изменился график.
  for (const id of s.open) {
    const t = s.tasks[id];
    if (t.kind !== 'review' || s.tests[t.test!]?.transfer) continue;
    const cover = coversOn(s, momentOf(s.start, s.t).day);
    if (Object.values(s.people).some(p => !t.not?.includes(p.id) && takesAt(db, s, p, s.t) &&
      (t.roles.includes(p.role) || cover.get(p.id)?.some(r => t.roles.includes(r))))) continue;
    const note = pass(db, s, t, 'auto');
    if (note) notices.push(note);
  }
  const reading = episode[hour];
  if (s.scenario !== 'scn.c1' || !reading) return;
  const line = planOf(db, s.plan).plant.lines[0];
  const room = line && s.rooms[line.room];
  if (!room) return;
  const work = Object.values(s.tasks).find(t => t.state === 'busy' && t.people.length &&
    (t.line === line.id || t.room === room.id) && (room.phase !== 'work' || t.kind === 'crew'));
  const operator = work?.people[0];
  const log = room.readings ??= [];
  const row: RoomReading = { at: s.t, ...(room.phase && { phase: room.phase }), ...(room.batch && { batch: room.batch }),
    ...(operator && work && { operator, job: work.kind }), ...(reading !== 'gap' && { sample: reading }) };
  const state = signal(row, log.at(-1));
  log.push(row);
  if (hour !== 1) notices.push({ kind: 'roomSignal', room: room.type, state });
}
