import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { apply, MORNING } from '../../src/engine/engine';
import { MAINT_PRIO, partType } from '../../src/engine/maint';
import { fromSave, toSave } from '../../src/engine/save';
import { observeStops } from '../../src/engine/stops';
import type { Notice, PlantState } from '../../src/engine/types';
import { morningView } from '../../src/sim/report';
import { shiftView } from '../../src/sim/shift';
import { stopRows } from '../../src/sim/stops';
import { beforeStop } from '../bench/line-stop';

function incident(s = beforeStop()) {
  const out = apply(db, s, { kind: 'advance', seconds: 200 });
  const view = shiftView(db, s);
  const stop = view.stops[0].key;
  return { s, out, view, stop };
}

function meeting(s: PlantState) {
  const now = momentOf(s.start, s.t);
  const out = apply(db, s, { kind: 'advance', seconds: DAY + MORNING - now.sec });
  const rows = morningView(db, s, { view: 'morning', day: now.day + 1 }).stops;
  return { rows, out };
}

test('один отказ, два ожидания подачи и фактические часы до и после пуска', () => {
  const { s, out, stop, view } = incident();
  expect(out.filter(n => n.kind === 'lineFlow')).toEqual([{ kind: 'lineFlow', at: stop.at, machine: stop.machine, resumed: false }]);
  expect(view.stops).toHaveLength(1);
  expect(view.lines[0].equipment.map(m => m.wait)).toEqual([undefined, { kind: 'feed', k: 0 }, { kind: 'feed', k: 1 }]);
  expect(view.stops[0].orders.map(o => [o.n, o.short])).toEqual([[2, false], [3, false]]);
  expect(view.stops[0].repaired).toBeUndefined();
  expect(view.stops[0].pace.after).toBeUndefined();
  const original = toSave(s);
  expect(apply(db, s, { kind: 'stopChoice', choice: 'priority', stop })[0]).toMatchObject({ kind: 'refused' });
  expect(toSave(s)).toBe(original);
  apply(db, s, { kind: 'stopChoice', choice: 'keep', stop });
  const next = fromSave(db, toSave(s));
  const { out: notices, rows } = meeting(next);
  expect(notices.filter(n => n.kind === 'lineFlow').map(n => n.resumed)).toEqual([true]);
  expect(rows).toHaveLength(1);
  const r = rows[0];
  expect(r.choice).toEqual({ kind: 'keep', at: s.t });
  expect(r.resumed! - r.stopped!).toBe(14117);
  expect(r.pace.before?.fact).toBe(3392);
  expect(r.pace.after?.fact).toBe(923);
  expect(r.pace.after!.from).toBeGreaterThanOrEqual(r.resumed!);
  expect(r.pace.total).toEqual({ plan: 4595, fact: 4595 });
  expect(r.orders[0].status).toBe('shipped');
  expect(r.orders[1].status).toBe('open');
  expect(meeting(next).rows).toEqual([]);
}, 90000);

test('решение директора связано с утверждением, а не с черновиком или чужим отказом', () => {
  const { s, stop } = incident();
  const b = s.batches.B10;
  const plan = { at: s.t, shifts: [{ batch: b.id, from: b.notBefore, notBefore: s.t }], fast: [] };
  const cmd = { kind: 'recoverPlan' as const, plan, name: '№ 10', stop };
  const before = toSave(s);
  expect(apply(db, s, { ...cmd, stop: { ...stop, at: stop.at - 1 } })[0]?.kind).toBe('refused');
  expect(apply(db, s, { ...cmd, plan: { ...plan, at: s.t - 1 } })[0]?.kind).toBe('refused');
  expect(toSave(s)).toBe(before);
  apply(db, s, cmd);
  expect(b.notBefore).toBe(s.t);
  expect(apply(db, s, { kind: 'stopChoice', choice: 'keep', stop })[0]?.kind).toBe('refused');
  const restored = fromSave(db, toSave(s));
  expect(restored.planning.executions?.[0].stop).toEqual(stop);
  expect(meeting(restored).rows[0].choice).toEqual({ kind: 'plan', at: s.t, name: '№ 10' });
}, 90000);

test('нет запчасти, нет полномочий, нет связи со старой записью', () => {
  const initial = beforeStop();
  const pt = Object.values(initial.parts).find(p => p.line)!;
  const stock = initial.spares[partType(db, pt).spare];
  stock.qty = stock.reserved;
  const { s, stop, view } = incident(initial);
  expect(view.lines[0].equipment[0].fault?.repair).toBe('spare');
  expect(apply(db, s, { kind: 'stopChoice', choice: 'priority', stop })[0]?.kind).toBe('refused');
  s.seats!.find(x => x.to === undefined)!.seat = 'production';
  expect(apply(db, s, { kind: 'stopChoice', choice: 'keep', stop })[0]).toMatchObject({ why: 'notYours' });
  for (const e of s.maintLog) delete e.stop;
  expect(stopRows(db, fromSave(db, toSave(s)), 0)).toEqual([]);
}, 45000);

test('приоритет повышается один раз и только для открытой задачи ремонта', () => {
  const initial = beforeStop();
  for (const p of Object.values(initial.people)) if (p.role === 'role.mechanic') p.role = 'role.packer';
  const { s, stop, view } = incident(initial);
  const task = s.tasks[s.parts[stop.machine + '/' + stop.part].task!];
  expect(view.stops[0].queued).toBe(true);
  apply(db, s, { kind: 'stopChoice', stop, choice: 'priority' });
  expect(task.prio).toBe(MAINT_PRIO + 1);
  expect(apply(db, s, { kind: 'stopChoice', stop, choice: 'priority' })[0]?.kind).toBe('refused');
  expect(task.prio).toBe(MAINT_PRIO + 1);
}, 45000);

test('буфер отделяет момент отказа от остановки, а ремонт от пуска', () => {
  const { s } = incident();
  const line = Object.values(s.lines)[0];
  const r = s.maintLog.find(e => e.stop)!.stop!;
  delete r.stopped;
  const notices: Notice[] = [];
  const last = line.machines.at(-1)!;
  last.rate = 1;
  observeStops(s, line, [], notices);
  expect(r.stopped).toBeUndefined();
  s.t += 12;
  last.rate = 0;
  observeStops(s, line, [undefined, { kind: 'feed', k: 0 }, { kind: 'feed', k: 1 }], notices);
  expect(r).toMatchObject({ stopped: s.t });
  r.repaired = s.t + HOUR;
  s.t = r.repaired;
  observeStops(s, line, [], notices);
  expect(r.resumed).toBeUndefined();
  s.t += 45;
  last.rate = 1;
  observeStops(s, line, [], notices);
  expect(r.resumed).toBe(s.t);
  expect(notices).toHaveLength(2);
}, 45000);
