// В первой главе контролируем помещение упаковки. Только наблюдаемое превышение
// блокирует линию. Продолжительность и цены — условия игрового эпизода.
import type { ContentDb } from '../content/types';
import { post } from './cash';
import { schedule } from './core/agenda';
import { HOUR, MIN } from './core/calendar';
import { lineUpdate } from './line';
import { deviate } from './mes';
import { planOf } from './plant';
import type { Command, EnvironmentStop, Line, Notice, PlantState, RoomReading } from './types';

// Учебный ряд первой главы. Игровой ориентир, не технологический норматив.
export const ROOM_GUIDE = 240;
const episode: Record<number, NonNullable<RoomReading['sample']> | 'gap'> = {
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

const actions = ['standard', 'service', 'urgent'] as const;
const service = { service: { time: HOUR, cost: 500_000 }, urgent: { time: 30 * MIN, cost: 1_200_000 } };

export function roomOptions(s: PlantState, stop: EnvironmentStop) {
  if (stop.choice || stop.restored !== undefined || s.t >= stop.due) return [];
  return actions.map(action => {
    const cost = action === 'standard' ? 0 : service[action].cost;
    const due = action === 'standard' ? stop.due : s.t + service[action].time;
    const late = action !== 'standard' && due >= stop.due;
    return { action, cost, due, late, funds: !cost || s.cash.balance >= cost };
  });
}

export function roomChoice(s: PlantState, cmd: Extract<Command, { kind: 'roomChoice' }>): Notice[] {
  const stop = s.lines[cmd.line]?.environment;
  const option = stop && stop.at === cmd.at && roomOptions(s, stop).find(o => o.action === cmd.action);
  if (!stop || !option || option.late || !option.funds) return [{ kind: 'refused', cmd: cmd.kind, why: 'planChanged' }];
  const { cost, due, action } = option;
  stop.choice = { action, at: s.t, cost, due };
  if (cost) {
    post(s, -cost, 'environment', stop.room);
    schedule(s.agenda, due, { kind: 'roomCheck', line: cmd.line, at: cmd.at });
  }
  return [];
}

export function roomHour(db: ContentDb, s: PlantState, notices: Notice[]) {
  if (s.scenario !== 'scn.c1') return;
  const sc = db.scenarios[s.scenario];
  const hour = (s.t - sc.warm) / HOUR - sc.start.hour;
  const reading = episode[hour];
  if (!reading) return;
  const line = s.lines[planOf(db, s.plan).plant.lines[0]?.id];
  if (!line || (hour === 8 && line.environment?.restored !== undefined)) return;
  observe(db, s, line, reading, notices);
}

export function roomCheck(db: ContentDb, s: PlantState, ev: { line: string; at: number }, notices: Notice[]) {
  const line = s.lines[ev.line];
  const stop = line?.environment;
  if (!stop || stop.at !== ev.at || stop.restored !== undefined || stop.choice?.due !== s.t) return;
  observe(db, s, line, episode[8], notices);
}

function observe(db: ContentDb, s: PlantState, line: Line, reading: NonNullable<RoomReading['sample']> | 'gap', notices: Notice[]) {
  const id = planOf(db, s.plan).plant.lines.find(l => l.id === line.id)?.room;
  const room = id && s.rooms[id];
  if (!room) return;
  const work = Object.values(s.tasks).find(t => t.state === 'busy' && t.people.length &&
    (t.line === line.id || t.room === room.id) && (room.phase !== 'work' || t.kind === 'crew'));
  const operator = work?.people[0];
  const log = room.readings ??= [];
  const row: RoomReading = { at: s.t, ...(room.phase && { phase: room.phase }), ...(room.batch && { batch: room.batch }),
    ...(operator && work && { operator, job: work.kind }), ...(reading !== 'gap' && { sample: reading }) };
  const state = signal(row, log.at(-1));
  log.push(row);
  if (log.length > 1 || state !== 'normal') notices.push({ kind: 'roomSignal', room: room.type, state });
  if (state === 'outside') {
    // В час наблюдения линия уже досчитана до границы. Регистрация отклонения
    // относится только к продукции в работе, а не к следующему заданию.
    const batch = line.batch && s.batches[line.batch]?.pack?.state === 'running' ? line.batch : undefined;
    const dev = batch ? deviate(s, notices, { kind: 'environment', batch }) : undefined;
    line.environment = { room: room.id, at: s.t, due: s.t + 2 * HOUR, packs: line.packs + line.made, flowing: line.machines.at(-1)!.rate > 0,
      ...(batch && dev && { batch, dev }) };
  } else if (state === 'normal' && line.environment && line.environment.restored === undefined) {
    line.environment.restored = s.t;
  } else return;
  lineUpdate(db, s, line, notices);
}

// Данные на первом совещании после сигнала остаются прежними даже при
// повторном открытии после новой смены и оценки качества.
export function environmentMorning(s: PlantState) {
  for (const line of Object.values(s.lines)) {
    const e = line.environment;
    if (!e || e.meeting || e.at >= s.t) continue;
    const shift = s.shiftTasks.find(t => t.line === line.id && t.from <= e.at && e.at < (t.to ?? t.ends ?? s.t));
    const quality = e.dev && s.deviations[e.dev]?.status;
    e.meeting = { at: s.t, ...(quality && { quality }), ...(e.resumed !== undefined && { resumed: e.resumed }),
      ...(shift && { shift: { plan: shift.plan, ...(shift.fact !== undefined && { fact: shift.fact, after: shift.fact + shift.start - e.packs }) } }) };
  }
}
