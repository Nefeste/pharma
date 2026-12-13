import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { alertsHour } from '../../src/engine/alerts';
import { DAY, momentOf } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { leaveHour } from '../../src/engine/leave';
import { failPart } from '../../src/engine/maint';
import { forecast } from '../../src/engine/plan/schedule';
import { toSave } from '../../src/engine/save';
import { windowEnd } from '../../src/engine/supply';
import type { Notice, PlantState } from '../../src/engine/types';
import { disruptionOf, isDisruption } from '../../src/sim/disruption';
import { ganttView } from '../../src/sim/plan';
import { riskSnapshot } from '../bench/recovery-events';

function source(s: PlantState, notes: Notice[]) {
  const event = notes.find(isDisruption);
  if (!event) throw new Error('Нет извещения');
  return { id: 11, at: s.t, event };
}

test('риск заказа из кампании. Два переноса совпадают с отдельными расчётами и не меняют завод', () => {
  const { s, event, q } = riskSnapshot();
  const save = toSave(s);
  const r = ganttView(db, s, q).recovery!;
  expect(r.incident?.active).toBe(true);
  expect(r.options).toHaveLength(2);
  expect(event.short).toContain(r.options[0].sku!);
  expect(r.options[0].batch).toBe(r.options[1].batch);
  expect(r.options[0].start).toBe(s.t);
  expect(r.options[1].start).toBe(s.batches[r.options[1].batch].notBefore - DAY);
  expect(r.options[1].start).toBeGreaterThan(s.t);
  for (const option of r.options) {
    const preview = ganttView(db, s, { ...q, recovery: option.key }).recovery!.preview!;
    expect(s.batches[option.batch].status).toBe('reserved');
    expect(preview.change.notBefore).toBe(option.start);
    expect(event.short).toContain(option.sku!);
    expect(preview.proposed.end).toBeDefined();
    expect(preview.proposed.end).toBe(option.end);
    expect(preview.original.end).toBe(option.was);
    expect(preview.later.length).toBe(option.later);
    expect(preview.after.reduce((n, b) => n + b.short, 0)).toBe(option.short);
    const draft = ganttView(db, s, { ...q, draft: [preview.change] }).recovery!;
    expect(draft.preview?.change).toEqual(preview.change);
    expect(draft.options).toEqual([]);
  }
  expect(toSave(s)).toBe(save);
  apply(db, s, { kind: 'advance', seconds: event.due - s.t + DAY });
  const old = ganttView(db, s, q).recovery!;
  expect(old.incident?.active).toBe(false);
  expect(old.options).toEqual([]);
  expect(old.preview).toBeUndefined();
}, 120000);

test('отпуск кладовщика. Потребность в роли сохраняется и без полосы, после отпуска извещение устарело', () => {
  const s = newPlant(db, { scenario: 'scn.c1' });
  const p = Object.values(s.people).find(p => p.role === 'role.storekeeper')!;
  s.t += DAY - momentOf(s.start, s.t).sec;
  const { day, date } = momentOf(s.start, s.t);
  p.away = [{ id: 'A', y: date.y, from: day, to: day + 6, days: 7 }];
  const notes: Notice[] = [];
  leaveHour(db, s, notes);
  const signal = source(s, notes);
  expect(signal.event.kind).toBe('leaveStart');
  const plan = forecast(db, s);
  const result = disruptionOf(db, s, plan, signal);
  expect(result.active).toBe(true);
  expect(result.related).toContain('B7');
  const view = ganttView(db, s, { view: 'gantt', from: s.t, to: s.t + DAY, recovery: '', signal }).recovery!;
  expect(view.options.length).toBeGreaterThan(0);
  expect(view.options.every(o => s.batches[o.batch].status === 'reserved')).toBe(true);
  s.t += 7 * DAY;
  expect(disruptionOf(db, s, plan, signal).active).toBe(false);
  expect(isDisruption({ kind: 'leaveEnd', person: p.id, role: p.role, tab: p.tab })).toBe(false);
}, 120000);

test('авария. Узел, линия и повторный отказ после ремонта', () => {
  const s = newPlant(db, { scenario: 'scn.c1' });
  const plan = forecast(db, s);
  for (const line of [false, true]) {
    const part = Object.values(s.parts).find(p => !!p.line === line)!;
    const notes: Notice[] = [];
    failPart(db, s, part, notes);
    const signal = source(s, notes);
    const result = disruptionOf(db, s, plan, signal);
    expect(result.active).toBe(true);
    expect(result.line).toBe(line);
    if (!line) expect(result.related.length).toBeGreaterThan(0);
    const view = ganttView(db, s, { view: 'gantt', from: s.t, to: s.t + DAY, recovery: '', signal }).recovery!;
    expect(view.incident?.active).toBe(true);
    expect(view.options).toHaveLength(2);
    part.state = 'ok';
    expect(disruptionOf(db, s, plan, signal).active).toBe(false);
    s.t++;
    failPart(db, s, part, []);
    expect(disruptionOf(db, s, plan, signal).active).toBe(false);
  }
}, 120000);

test('поставка и нехватка. Сопоставление по материалу, без настоящего часа прихода', () => {
  const s = newPlant(db, { scenario: 'scn.c1' });
  const plan = forecast(db, s);
  const po = Object.values(s.pos).find(p => p.status === 'ordered')!;
  const b = s.batches.B7;
  s.t = windowEnd(s, po.eta);
  b.status = 'waiting';
  b.notBefore = s.t;
  b.short = [{ material: po.lines[0].material, qty: 1 }];
  const notes: Notice[] = [];
  alertsHour(db, s, notes);
  const late = source(s, notes.filter(n => n.kind === 'poLate'));
  const short = source(s, notes.filter(n => n.kind === 'materialLate'));
  const status = () => disruptionOf(db, s, plan, late);
  const before = status();
  expect(before.related).toContain(b.id);
  const q = { view: 'gantt' as const, from: s.t, to: s.t + DAY, recovery: '', signal: late };
  const view = ganttView(db, s, q).recovery!;
  expect(view.options).toHaveLength(2);
  expect(view.options.some(o => o.batch === b.id)).toBe(false);
  po.truth = s.t + 12 * DAY;
  expect(ganttView(db, s, q).recovery).toEqual(view);
  expect(status()).toEqual(before);
  expect(disruptionOf(db, s, plan, short).related).toEqual([b.id]);
  po.status = 'arrived';
  expect(status().active).toBe(false);
  expect(disruptionOf(db, s, plan, short).active).toBe(true);
  b.status = 'reserved';
  expect(disruptionOf(db, s, plan, short).active).toBe(false);
}, 120000);
