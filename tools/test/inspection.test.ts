import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { playerStart, carryBlock } from '../../src/engine/carry';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryDeadline, firstDeliveryOf } from '../../src/engine/first-delivery';
import { fromSave, toSave } from '../../src/engine/save';
import { inspectionView } from '../../src/sim/inspection';
import { lettersView } from '../../src/sim/letters';

test('старт «Инспекции»: дата и переход из письма совпадают со сводкой после загрузки', () => {
  const s = newPlant(db, { scenario: 'scn.c5' });
  const view = inspectionView(db, s)!;
  const letter = lettersView(db, s).rows.find(l => l.id === 'let.c5.start');
  expect(firstDeliveryOf(s)).toBeUndefined();
  expect(letter).toMatchObject({ facts: { due: view.at }, go: { panel: 'goals' } });
  expect(momentOf(s.start, view.at).date).toEqual({ y: 2031, m: 12, d: 16 });
  expect(inspectionView(db, fromSave(db, toSave(s)))).toEqual(view);
  apply(db, s, { kind: 'letter', op: 'seen', what: 'goals' });
  expect(lettersView(db, s).rows.find(l => l.id === 'let.c5.start')?.end?.how).toBe('done');
}, 60_000);

test('сводка видит записи допуска, оборудования, отклонений и планировки', () => {
  const s = newPlant(db, { scenario: 'scn.c5' });
  const p = Object.values(s.people).find(p => Object.keys(p.train).length > 0)!;
  const doc = Object.keys(p.train)[0];
  delete p.train[doc];
  const a = Object.values(s.assets).find(a => a.family === 'equipment' && a.recs.some(r => r.work === 'qual'))!;
  a.recs = a.recs.filter(r => r.work !== 'qual');
  s.deviations.D900 = { id: 'D900', kind: 'oos', opened: s.t - 100 * DAY, status: 'open', cls: 'major' };
  s.plan = { ...s.plan, doors: s.plan.doors.filter(d => d.cell[0] !== 58 || d.cell[1] !== 9) };
  const view = inspectionView(db, s)!;
  expect(view.training).toContainEqual(expect.objectContaining({ tab: p.tab, docs: expect.arrayContaining([doc]), thing: { kind: 'person', n: Number(p.id.slice(1)) } }));
  expect(view.assets).toContainEqual(expect.objectContaining({ inv: a.inv, missing: ['qual'], thing: expect.objectContaining({ kind: 'equipment' }) }));
  expect(view.deviations).toContainEqual(expect.objectContaining({ id: 'D900', thing: { kind: 'dev', n: 900 } }));
  expect(view.layout).toContainEqual(expect.objectContaining({ code: 'washDoors', thing: expect.objectContaining({ kind: 'room' }) }));
  s.deviations.D900.status = 'closed';
  expect(inspectionView(db, s)!.deviations.some(d => d.id === 'D900')).toBe(false);
}, 60_000);

test('после срока «Капсул» остаётся межсезонье до окна перехода', () => {
  const s = newPlant(db, { scenario: 'scn.c4' });
  const deadline = deliveryDeadline(firstDeliveryOf(s)!);
  const next = { scenario: 'scn.c5', start: s.start };
  s.t = deadline;
  expect(carryBlock(db, s)).toBeUndefined();
  expect(deadline).toBeLessThan(playerStart(db, next) - db.scenarios[next.scenario].warm);
  s.t = playerStart(db, next) - db.scenarios[next.scenario].warm + HOUR;
  expect(carryBlock(db, s)).toBe('tooLate');
  expect(db.scenarios['scn.c4'].inspection).toBeUndefined();
}, 60_000);
