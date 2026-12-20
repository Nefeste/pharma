// Наблюдения, ограничения, решения директора и последствия для качества.
import { playerStart } from './carry';
import { climateStep, CLIMATE_STEP, initial, limits, outside } from './climate';
import type { ContentDb } from '../content/types';
import { accrueBase, post } from './cash';
import { schedule } from './core/agenda';
import { HOUR, MIN } from './core/calendar';
import { lineUpdate } from './line';
import { deviate } from './mes';
import type { Climate, ClimateSample, Room, Command, EnvironmentStop, Line, Notice, PlantState, RoomReading } from './types';

export const ROOM_GUIDE = limits.temp10[1];

export function signal(r: RoomReading, previous?: RoomReading): Extract<Notice, { kind: 'roomSignal' }>['state'] {
  return !r.sample ? 'missing' : outside(r.sample).length ? 'outside' :
    previous && !previous.sample ? 'back' : 'normal';
}

const actions = ['standard', 'service', 'urgent'] as const;
const service = { service: { time: HOUR, cost: 500_000 }, urgent: { time: 30 * MIN, cost: 1_200_000 } };

export function roomOptions(s: PlantState, stop: EnvironmentStop) {
  if (stop.choice || stop.restored !== undefined || s.t >= stop.due) return [];
  return actions.map(action => {
    const cost = action === 'standard' ? 0 : service[action].cost;
    const due = action === 'standard' ? stop.due : s.t + service[action].time;
    const c = s.rooms[stop.room]?.climate;
    const late = action !== 'standard' && (due >= stop.due || (!!c && !c.trend.at(-1)?.sample));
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

export function ventilation(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'ventilation' }>): Notice[] {
  const c = s.rooms[cmd.room]?.climate;
  if (!c || c.hold || typeof cmd.eco !== 'boolean' || !!c.eco === cmd.eco || (cmd.eco && !c.trend.at(-1)?.sample))
    return [{ kind: 'refused', cmd: cmd.kind, why: 'planChanged' }];
  accrueBase(db, s);
  if (cmd.eco) c.eco = true;
  else delete c.eco;
  return [];
}

function record(s: PlantState, room: Room, line: Line | undefined, sample?: ClimateSample) {
  const work = Object.values(s.tasks).find(t => t.state === 'busy' && t.people.length &&
    ((line && t.line === line.id) || t.room === room.id || (t.kind === 'stage' && t.batch === room.batch)) &&
    (room.phase !== 'work' || t.kind === (line ? 'crew' : 'stage')));
  const log = room.readings ??= [];
  log.push({ at: s.t, phase: room.phase, ...(room.batch && { batch: room.batch }),
    ...(work && { operator: work.people[0], job: work.kind }), ...(sample && { sample }) });
  if (log.length > 12) log.shift();
}

function block(db: ContentDb, s: PlantState, room: Room, line: Line | undefined, notices: Notice[]) {
  const c = room.climate!;
  if (c.eco) {
    accrueBase(db, s);
    delete c.eco;
  }
  // Сначала учесть выпуск до границы замера, в том числе последнюю пачку.
  if (line && s.t % HOUR) lineUpdate(db, s, line, notices);
  const b = room.batch && s.batches[room.batch];
  const batch = b && (line ? b.pack?.state === 'running' : room.phase === 'work') ? b : undefined;
  const stage = batch && !line ? db.recipes[batch.recipe].stages[batch.stage]?.id : undefined;
  const dev = batch && deviate(s, notices, { kind: 'environment', batch: batch.id, ...(stage && { stage }),
    climate: { room: room.id, sample: c.value } });
  c.hold = { at: s.t, due: s.t + 2 * HOUR, ...(dev && { dev }) };
  if (!line) return;
  if (line.environment) (line.previousEnvironments ??= []).push(line.environment);
  line.environment = { room: room.id, ...c.hold, packs: line.packs + line.made, flowing: line.machines.at(-1)!.rate > 0,
    ...(batch && { batch: batch.id }) };
  lineUpdate(db, s, line, notices);
}

function confirm(db: ContentDb, s: PlantState, room: Room, line: Line | undefined, notices: Notice[]) {
  const c = room.climate!;
  const hold = c.hold;
  if (!hold || !c.trend.at(-1)?.sample || outside(c.value).length) return;
  const stop = line?.environment;
  if (s.t < (stop?.choice?.due ?? hold.due)) return;
  const proof = hold.dev && s.deviations[hold.dev]?.climate;
  if (proof) proof.restored = s.t;
  delete c.hold;
  record(s, room, line, c.value);
  notices.push({ kind: 'roomSignal', room: room.type, roomId: room.id, state: 'normal' });
  if (line && stop) {
    stop.restored = s.t;
    lineUpdate(db, s, line, notices);
  }
}

function begin(room: Room, line: Line | undefined, at: number): Climate {
  const stop = line?.environment;
  const previous = room.readings?.slice().reverse().find(r => r.sample);
  return { at, value: previous?.sample ?? initial, trend: [],
    ...(stop && stop.restored === undefined && { hold: { at: stop.at, due: stop.due, ...(stop.dev && { dev: stop.dev }) } }) };
}

export function roomHour(db: ContentDb, s: PlantState, notices: Notice[]) {
  const elapsed = s.t - playerStart(db, s);
  if (elapsed <= 0 && !s.story.campaign) return;
  const layout = s.plan.lines;
  const hour = Math.floor(s.t / HOUR) % 24;
  for (const room of Object.values(s.rooms)) {
    if (!room.phase) continue;
    const ref = layout.find(l => l.room === room.id);
    const line = ref && s.lines[ref.id];
    const lesson = s.scenario === 'scn.c1' && !!ref && ref === layout[0];
    const c = room.climate ??= begin(room, line, s.t - CLIMATE_STEP);
    if (c.at >= s.t) continue;
    c.at = s.t;
    // Учебный эпизод задаёт только помеху связи и импульс нагрузки, не ряд показаний.
    const gap = lesson && elapsed >= 2 * HOUR && elapsed < 4 * HOUR;
    const pulse = lesson && elapsed === 6 * HOUR ? 88 : 0;
    c.value = climateStep(c.value, room.phase, !!c.eco, hour, pulse);
    const missing = c.trend.length ? !c.trend.at(-1)?.sample : !!room.readings?.length && !room.readings.at(-1)?.sample;
    c.trend.push({ at: s.t, ...(!gap && { sample: c.value }) });
    if (c.trend.length > 12) c.trend.shift();
    if (gap) {
      if (!missing) {
        record(s, room, line);
        notices.push({ kind: 'roomSignal', room: room.type, roomId: room.id, state: 'missing' });
      }
      continue;
    }
    if (c.hold) {
      confirm(db, s, room, line, notices);
      if (missing && c.hold) {
        record(s, room, line, c.value);
        notices.push({ kind: 'roomSignal', room: room.type, roomId: room.id, state: outside(c.value).length ? 'outside' : 'back' });
      }
      continue;
    }
    const alarm = outside(c.value).length > 0;
    if (alarm || missing || (!room.readings && s.t % HOUR === 0)) record(s, room, line, c.value);
    if (alarm || missing) notices.push({ kind: 'roomSignal', room: room.type, roomId: room.id, state: alarm ? 'outside' : 'back' });
    if (alarm) block(db, s, room, line, notices);
  }
}

export function roomCheck(db: ContentDb, s: PlantState, ev: { line: string; at: number }, notices: Notice[]) {
  const line = s.lines[ev.line];
  const stop = line?.environment;
  if (!stop || stop.at !== ev.at || stop.restored !== undefined || stop.choice?.due !== s.t) return;
  const room = s.rooms[stop.room];
  if (room?.climate) confirm(db, s, room, line, notices);
}

// Данные на первом совещании после сигнала остаются прежними даже при
// повторном открытии после новой смены и оценки качества.
export function environmentMorning(s: PlantState) {
  for (const line of Object.values(s.lines)) {
    for (const e of [...(line.previousEnvironments ?? []), line.environment]) {
      if (!e || e.meeting || e.at >= s.t) continue;
      const shift = s.shiftTasks.find(t => t.line === line.id && t.from <= e.at && e.at < (t.to ?? t.ends ?? s.t));
      const quality = e.dev && s.deviations[e.dev]?.status;
      e.meeting = { at: s.t, ...(quality && { quality }), ...(e.resumed !== undefined && { resumed: e.resumed }),
        ...(shift && { shift: { plan: shift.plan, ...(shift.fact !== undefined && { fact: shift.fact, after: shift.fact + shift.start - e.packs }) } }) };
    }
    if (line.previousEnvironments) line.previousEnvironments = line.previousEnvironments.filter(e => !e.meeting || s.t - e.meeting.at <= 7 * 24 * HOUR);
  }
}
