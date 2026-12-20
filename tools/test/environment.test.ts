import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { HOUR, MIN, momentOf } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { lineWaits } from '../../src/engine/line';
import { assessBlock } from '../../src/engine/qa';
import { fromSave, toSave } from '../../src/engine/save';
import type { EnvironmentAction, PlantState } from '../../src/engine/types';
import { devCard } from '../../src/sim/devs';
import { morningView } from '../../src/sim/report';
import { shiftView } from '../../src/sim/shift';

const load = async (v = 61) => fromSave(db, await Bun.file(new URL('./fixtures/save-v' + v + '.json', import.meta.url)).text());
const step = (s: PlantState, seconds: number) => apply(db, s, { kind: 'advance', seconds });
const line = (s: PlantState) => s.lines['line-1'];
const event = (s: PlantState) => line(s).environment!;
const orders = (s: PlantState) => shiftView(db, s).lines[0].environment!.options;
const choose = (s: PlantState, action: EnvironmentAction, at = event(s).at) =>
  apply(db, s, { kind: 'roomChoice', line: line(s).id, at, action });
const day = (s: PlantState) => momentOf(s.start, s.t).day;
const meeting = (s: PlantState, d = day(s)) => morningView(db, s, { view: 'morning', day: d }).environment;
const cost = (s: PlantState) => s.cash.ledger.filter(x => x.item === 'environment').map(x => x.sum);
const blocked = async () => {
  const s = await load();
  step(s, 6 * HOUR);
  return s;
};

test('пропуск связи не блокирует работу, превышение останавливает поток, досье и накопители сохраняются', async () => {
  const s = await load();
  step(s, 2 * HOUR);
  expect(event(s)).toBeUndefined();
  expect(Object.values(s.deviations).filter(d => d.kind === 'environment')).toEqual([]);
  step(s, 4 * HOUR - 1);
  expect(line(s).machines.at(-1)!.rate).toBeGreaterThan(0);
  const notes = step(s, 1);
  const stop = event(s);
  const d = s.deviations[stop.dev!];
  expect(d).toMatchObject({ opened: s.t, kind: 'environment', batch: 'B4', status: 'open' });
  expect(notes.filter(n => n.kind === 'deviation')).toHaveLength(1);
  expect(lineWaits(db, s, line(s)).every(r => r?.kind === 'environment')).toBe(true);
  expect(line(s).machines.map(m => m.rate)).toEqual([0, 0, 0]);
  const positions = line(s).machines.map(m => m.pos);
  expect(assessBlock(s, d)).toBe('roomBlocked');
  expect(devCard(db, s, Number(d.id.slice(1)))?.environment?.temp).toBe(249);
  expect(apply(db, s, { kind: 'assess', deviation: d.id, verdict: 'none' })[0]).toMatchObject({ why: 'roomBlocked' });
  step(s, 2 * HOUR);
  expect(line(s).machines.map(m => m.pos)).toEqual(positions);
  expect(event(s).restored).toBe(s.t);
  expect(event(s).resumed).toBeUndefined();
  expect(event(s).choice).toBeUndefined();
  expect(cost(s)).toEqual([]);
  expect(d.status).toBe('open');
  // В сохранении места ещё не взяты. В 15:00 коллега успел назначить оценку, но не завершить её.
  expect(d.assess?.t).toBe(s.t);
  expect(s.tasks[d.assess!.task!].kind).toBe('devAssess');
  expect(check(db, s)).toEqual([]);
}, 60000);

test('три решения из одного состояния, расходы, разница смен и неподвижный снимок на следующее утро', async () => {
  const seed = toSave(await blocked());
  for (const [action, minutes, amount, fact, after] of [
    ['standard', 120, 0, 7083, 0], ['service', 60, 500000, 11249, 4166], ['urgent', 30, 1200000, 13332, 6249],
  ] as const) {
    const s = fromSave(db, seed);
    const at = s.t;
    const balance = s.cash.balance;
    expect(orders(s).find(o => o.action === action)).toMatchObject({ cost: amount, due: at + minutes * MIN });
    expect(choose(s, action)).toEqual([]);
    expect(s.cash.balance).toBe(balance - amount);
    expect(orders(s)).toEqual([]);
    expect(meeting(s)).toEqual([]);
    step(s, 19 * HOUR);
    const d = day(s);
    const snapshot = meeting(s);
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({ at, restored: at + minutes * MIN, duration: minutes * MIN,
      saved: (120 - minutes) * MIN, choice: { action, cost: amount }, shift: { plan: 4595, fact, after } });
    expect(snapshot[0].resumed! - snapshot[0].restored!).toBe(action === 'standard' ? 57649 : 0);
    expect(cost(s)).toEqual(amount ? [-amount] : []);
    expect(check(db, s)).toEqual([]);
    s.deviations[event(s).dev!].status = 'assessed';
    expect(meeting(s, d)).toEqual(snapshot);
    expect(meeting(s, d + 1)).toEqual([]);
  }
}, 90000);

test('распоряжение доступно только директору, один раз и пока оно приносит выигрыш', async () => {
  const s = await blocked();
  s.seats = [{ seat: 'quality', from: s.t }];
  expect(choose(s, 'urgent')[0]).toMatchObject({ why: 'notYours' });
  s.seats[0].seat = 'director';
  expect(choose(s, 'urgent', s.t - 1)[0].kind).toBe('refused');
  const balance = s.cash.balance;
  s.cash.balance = 0;
  expect(choose(s, 'urgent')[0].kind).toBe('refused');
  s.cash.balance = balance;
  step(s, HOUR);
  expect(orders(s).find(o => o.action === 'service')?.late).toBe(true);
  expect(choose(s, 'service')[0].kind).toBe('refused');
  expect(cost(s)).toEqual([]);
  expect(choose(s, 'urgent')).toEqual([]);
  expect(choose(s, 'urgent')[0].kind).toBe('refused');
  step(s, 30 * MIN);
  expect(event(s).restored).toBe(s.t);
  expect(choose(s, 'standard')[0].kind).toBe('refused');
  expect(cost(s)).toEqual([-1200000]);
}, 60000);

test('схема 62 сохраняет вызов в пути и один контрольный замер при любом шаге времени', async () => {
  const s = await load(62);
  const copy = fromSave(db, toSave(s));
  const at = s.t;
  step(s, 30 * MIN - 1);
  expect(event(s).restored).toBeUndefined();
  step(s, 1);
  expect(event(s).resumed).toBe(at + 30 * MIN);
  step(s, 90 * MIN);
  step(copy, 2 * HOUR);
  expect(toSave(copy)).toEqual(toSave(s));
  expect(cost(s)).toEqual([-1200000]);
  expect(s.rooms[event(s).room].readings!.filter(r => r.at > at)).toHaveLength(1);
  expect(check(db, s)).toEqual([]);
}, 60000);
