import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { playerStart, carryBlock } from '../../src/engine/carry';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryDeadline, firstDeliveryOf } from '../../src/engine/first-delivery';
import { INSPECTION_COMMON, inspectionAreas } from '../../src/engine/inspection';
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

const readWalk = async () => fromSave(db, await Bun.file(new URL('./fixtures/save-v55.json', import.meta.url)).text());

test('самоинспекция: наблюдение сохраняется после прерывания и ремонта, повтор читает новые записи', async () => {
  const s = await readWalk();
  const first = s.story.inspections![0];
  const [visited, pending] = first.stops;
  const before = visited.check!;
  if (!('observations' in before)) throw new Error('в образце нет проверенной остановки');
  const finding = before.observations.find(row => row.kind === 'assets')!;
  expect(finding).toBeDefined();
  expect(pending.area).toBe(INSPECTION_COMMON);
  expect(pending.check).toBeUndefined();
  expect(inspectionView(db, s, true)?.walk?.journal[0].stops[0].check).toMatchObject({ observations: expect.arrayContaining([
    expect.objectContaining({ id: finding.id, thing: expect.objectContaining({ kind: 'equipment' }) }),
  ]) });
  apply(db, s, { kind: 'selfInspection', op: 'stop', id: first.id });
  expect(first.end).toEqual({ at: s.t, interrupted: true });
  const saved = fromSave(db, toSave(s));
  expect(saved.story.inspections).toEqual(s.story.inspections);
  const asset = saved.assets[finding.id];
  const original = newPlant(db, { scenario: 'scn.c5' }).assets[finding.id];
  asset.recs = original.recs;
  asset.visit = undefined;
  apply(db, saved, { kind: 'selfInspection', op: 'start', areas: [visited.area] });
  const command = { kind: 'selfInspection', op: 'visit', id: 2, area: visited.area } as const;
  const start = saved.t;
  const notices = apply(db, saved, command);
  expect(notices.some(n => n.kind === 'inspectionWalk' && n.seconds > 0 && n.path.length > 1)).toBe(true);
  expect(saved.t).toBeGreaterThan(start);
  const [past, repeat] = saved.story.inspections!;
  expect(past.stops[0].check).toEqual(before);
  expect(repeat.end).toEqual({ at: saved.t });
  expect(repeat.stops[0].check).toMatchObject({ at: saved.t, observations: expect.not.arrayContaining([expect.objectContaining({ id: finding.id })]) });
  expect(apply(db, saved, command)).toContainEqual(expect.objectContaining({ kind: 'refused', why: 'noSelfInspection' }));
  expect(saved.story.inspections).toHaveLength(2);
}, 60_000);

test('самоинспекция: прежнее сохранение начинает без журнала, снабжение читает его без права вести обход', async () => {
  const s = await readWalk();
  const old = { ...s, schema: 54, story: { ...s.story, inspections: undefined } };
  expect(fromSave(db, toSave(old)).story.inspections).toBeUndefined();
  apply(db, s, { kind: 'seat', seats: ['supply'] });
  expect(inspectionView(db, s, true)?.walk).toMatchObject({ allowed: false, journal: [{ id: 1 }] });
  const event = { kind: 'selfInspection', op: 'visit', id: 1, area: INSPECTION_COMMON } as const;
  expect(apply(db, s, event)).toContainEqual(expect.objectContaining({ kind: 'refused', why: 'notYours', detail: 'quality' }));
  expect(s.story.inspections![0].stops[1].check).toBeUndefined();
  apply(db, s, { kind: 'seat', seats: ['director'] });
  apply(db, s, event);
  expect(s.story.inspections![0].end).toEqual({ at: s.t });
}, 60_000);

test('самоинспекция: меняющийся план не теряет остановку и не связывает старый инвентарный номер с новой единицей', async () => {
  const s = await readWalk();
  const entry = s.story.inspections![0];
  const check = entry.stops[0].check!;
  if (!('observations' in check)) throw new Error('в образце нет проверенной остановки');
  const old = check.observations.find(row => row.kind === 'assets')!;
  s.assets[old.id].inv += 1000;
  const view = inspectionView(db, s, true)?.walk?.journal[0].stops[0].check;
  expect(view).toMatchObject({ observations: expect.arrayContaining([expect.objectContaining({ id: old.id, inv: old.inv, thing: undefined })]) });
  apply(db, s, { kind: 'selfInspection', op: 'stop', id: 1 });
  const area = inspectionAreas(s).find(x => x.area !== INSPECTION_COMMON)!.area;
  apply(db, s, { kind: 'selfInspection', op: 'start', areas: [area] });
  s.plan = { ...s.plan, areas: s.plan.areas.filter(a => a.code !== area) };
  apply(db, s, { kind: 'selfInspection', op: 'visit', id: 2, area });
  expect(s.story.inspections![1]).toMatchObject({ end: { at: s.t }, stops: [{ area, check: { unreachable: true, at: s.t } }] });
}, 60_000);
