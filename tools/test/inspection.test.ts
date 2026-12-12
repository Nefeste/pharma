import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { playerStart, carryBlock } from '../../src/engine/carry';
import { schedule } from '../../src/engine/core/agenda';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryDeadline, firstDeliveryOf } from '../../src/engine/first-delivery';
import { goalsNow, goalSpan } from '../../src/engine/goals';
import { checkKitLot, inspectionPlan } from '../../src/engine/inspection-result';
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

test('визит: время из письма, одно событие после загрузки, чистый итог без обхода', async () => {
  const s = newPlant(db, { scenario: 'scn.c5' });
  const v = inspectionView(db, s)!;
  expect(v.next?.expires).toBeGreaterThan(s.t);
  expect(v.next?.thing).toBeDefined();
  const events = (plant: typeof s) => plant.agenda.heap.filter(x => x.e.kind === 'inspectionVisit');
  expect(events(s).map(x => x.t)).toEqual([v.at]);
  expect(events(fromSave(db, toSave(s)))).toEqual(events(s));
  expect(events(await readWalk()).map(x => x.t)).toEqual([v.at]);
  expect(events(newPlant(db, { scenario: 'scn.c4' }))).toEqual([]);
  // Сокращаем ожидание полугода, сохраняя порядок событий двигателя.
  schedule(s.agenda, s.t + 1, { kind: 'inspectionVisit', phase: 'begin' });
  const out = apply(db, s, { kind: 'advance', seconds: 1 });
  expect(out).toContainEqual({ kind: 'inspectionUpdate', phase: 'begin' });
  expect(s.inspectionVisit?.initial).toEqual([]);
  const restored = fromSave(db, toSave(s));
  apply(db, restored, { kind: 'advance', seconds: 2 * DAY - 1 });
  expect(restored.inspectionVisit?.reports).toEqual([]);
  expect(apply(db, restored, { kind: 'advance', seconds: 1 })).toContainEqual({ kind: 'inspectionUpdate', phase: 'finish' });
  expect(inspectionView(db, restored)?.official).toMatchObject({ hold: false, reports: [{ at: restored.t, findings: [] }] });
  expect(restored.story.inspections).toBeUndefined();
  expect(restored.story.inspectionStock!.checked).toBeGreaterThan(0);
  expect(goalsNow(db, restored).goals.map(g => [g.v, g.met])).toEqual([[1, true], [0, true], [0, true]]);
  expect(restored.story.chronicle.filter(x => x.k === 'goals')).toHaveLength(1);
}, 90_000);

test('заключение сохраняет доказательства, выпуск возобновляется лишь после повторной проверки', () => {
  const s = newPlant(db, { scenario: 'scn.c5' });
  apply(db, s, { kind: 'seat', seats: ['quality'] });
  s.deviations.D900 = { id: 'D900', kind: 'param', opened: s.t - 100 * DAY, status: 'open', cls: 'critical' };
  schedule(s.agenda, s.t + 1, { kind: 'inspectionVisit', phase: 'begin' });
  apply(db, s, { kind: 'advance', seconds: 1 });
  const initial = structuredClone(s.inspectionVisit!.initial);
  expect(initial).toContainEqual(expect.objectContaining({ cls: 'critical' }));
  const visit = fromSave(db, toSave(s));
  // Отдельно проверяем работу на прежнем сохранении, где день инспекции уже прошёл.
  const old = newPlant(db, { scenario: 'scn.c5' });
  old.agenda.heap = old.agenda.heap.filter(x => x.e.kind !== 'inspectionVisit');
  const time = inspectionView(db, old)!.at + DAY;
  const late = fromSave(db, toSave({ ...old, schema: 55, t: time }));
  expect(late.agenda.heap.filter(x => x.e.kind === 'inspectionVisit').map(x => x.t)).toEqual([time]);
  apply(db, visit, { kind: 'advance', seconds: 2 * DAY });
  const report = () => inspectionView(db, visit)!.official!;
  expect(report().hold).toBe(true);
  expect(report().reports[0].findings).toContainEqual(expect.objectContaining({
    cls: 'critical', row: expect.objectContaining({ thing: { kind: 'dev', n: 900 } }),
  }));
  const repeat = { kind: 'selfInspection', op: 'repeat', report: 1 } as const;
  expect(apply(db, visit, repeat)).toContainEqual(expect.objectContaining({ why: 'inspectionUnchanged' }));
  visit.deviations.D900.status = 'closed';
  expect(report().hold).toBe(true);
  apply(db, visit, { kind: 'seat', seats: ['supply'] });
  expect(apply(db, visit, repeat)).toContainEqual(expect.objectContaining({ why: 'notYours' }));
  apply(db, visit, { kind: 'seat', seats: ['director'] });
  expect(apply(db, visit, repeat)).toContainEqual({ kind: 'inspectionUpdate', phase: 'repeat' });
  expect(apply(db, visit, repeat)).toContainEqual(expect.objectContaining({ why: 'inspectionUnchanged' }));
  expect(report().hold).toBe(false);
  expect(goalsNow(db, visit).goals.map(g => g.met)).toEqual([true, false, true]);
  expect(visit.story.chronicle.filter(x => x.k === 'goals')).toHaveLength(1);
  expect(report().reports).toHaveLength(2);
  expect(visit.inspectionVisit!.initial).toEqual(initial);
  expect(inspectionView(db, fromSave(db, toSave(visit)))?.official).toEqual(report());
}, 90_000);

function withFindings() {
  const s = newPlant(db, { scenario: 'scn.c5' });
  apply(db, s, { kind: 'seat', seats: ['quality'] });
  for (const id of ['D901', 'D902']) {
    s.deviations[id] = { id, kind: 'param', opened: s.t - 100 * DAY, status: 'open', cls: 'major' };
  }
  schedule(s.agenda, s.t + 1, { kind: 'inspectionVisit', phase: 'begin' });
  apply(db, s, { kind: 'advance', seconds: 2 * DAY + 1 });
  return s;
}

test('план не продлевает срок, при усилении класса считает от первого заключения, при повторном критическом фиксирует проигрыш', () => {
  const s = withFindings();
  const term = db.scenarios[s.scenario].deviations.term;
  const opened = s.t;
  expect(goalSpan(db, s).to).toBe(opened + term.major * DAY);
  apply(db, s, { kind: 'advance', seconds: HOUR });
  s.deviations.D901.status = 'closed';
  const repeat = (report: number) => apply(db, s, { kind: 'selfInspection', op: 'repeat', report });
  repeat(1);
  expect(inspectionPlan(db, s).actions).toMatchObject([{ opened, due: opened + term.major * DAY }]);
  s.deviations.D902.cls = 'critical';
  repeat(2);
  expect(goalSpan(db, s).to).toBe(opened + term.critical * DAY);
  expect(goalsNow(db, s).ended).toBe(false);
  s.deviations.D903 = { ...s.deviations.D902, id: 'D903', cls: 'minor' };
  expect(repeat(3)).toContainEqual({ kind: 'scenarioEnd' });
  expect(inspectionPlan(db, s).end).toEqual({ at: s.t, reason: 'repeat' });
  const result = goalsNow(db, s);
  expect(result.goals.map(g => g.met)).toEqual([false, false, false]);
  s.deviations.D902.status = s.deviations.D903.status = 'closed';
  expect(repeat(4)).not.toContainEqual({ kind: 'scenarioEnd' });
  expect(inspectionView(db, s)?.official).toMatchObject({ hold: false, actions: [], end: { reason: 'repeat' } });
  expect(goalsNow(db, fromSave(db, toSave(s)))).toEqual(result);
  expect(s.story.chronicle.filter(x => x.k === 'goals')).toHaveLength(1);
}, 90_000);

test('схема 56 с заключением получает срок, запоздалая проверка после загрузки не меняет итог', () => {
  const d = structuredClone(db);
  d.scenarios['scn.c5'].deviations.term.major = 1;
  const old = withFindings();
  delete old.story.inspectionStock;
  old.agenda.heap = old.agenda.heap.filter(x => x.e.kind !== 'scenarioEnd');
  const s = fromSave(d, toSave({ ...old, schema: 56 }));
  expect(s.story.inspectionStock?.complete).toBe(false);
  const due = s.t + DAY;
  expect(s.agenda.heap.filter(x => x.e.kind === 'scenarioEnd').map(x => x.t)).toEqual([due]);
  expect(apply(d, s, { kind: 'advance', seconds: DAY })).toContainEqual({ kind: 'scenarioEnd' });
  expect(inspectionPlan(d, s).end).toEqual({ at: due, reason: 'late' });
  const later = fromSave(d, toSave(s));
  later.deviations.D901.status = later.deviations.D902.status = 'closed';
  expect(apply(d, later, { kind: 'selfInspection', op: 'repeat', report: 1 })).not.toContainEqual({ kind: 'scenarioEnd' });
  expect(inspectionPlan(d, later).actions).toHaveLength(0);
  expect(goalsNow(d, later)).toEqual(goalsNow(d, s));
  expect(later.story.chronicle.filter(x => x.k === 'goals')).toHaveLength(1);
}, 90_000);

test('склад различает отсутствие сверок, неполную историю, совпадение и перепутывание. После итога журнал закрыт', async () => {
  const s = newPlant(db, { scenario: 'scn.c5' });
  const value = () => goalsNow(db, s).goals.find(g => g.goal.kind === 'warehouseMixups')!;
  expect(value().v).toBeUndefined();
  const old = fromSave(db, await Bun.file(new URL('./fixtures/save-v56.json', import.meta.url)).text());
  expect(old.story.inspectionStock?.complete).toBe(false);
  const id = Object.keys(s.containers)[0];
  const actual = s.containers[id].lot;
  checkKitLot(db, s, 'B1', id, actual);
  expect(value()).toMatchObject({ v: 0, met: false });
  checkKitLot(db, s, 'B2', id, 'L999');
  expect(value().v).toBe(1);
  expect(inspectionView(db, fromSave(db, toSave(s)))?.stock).toMatchObject({
    checked: 2, mixups: [{ at: s.t, batch: 'B2', container: id, expected: 'L999', actual }],
  });
  s.inspectionVisit = { started: s.t - 2 * DAY, finish: s.t, initial: [], reports: [{ at: s.t, findings: [] }], waiting: [] };
  checkKitLot(db, s, 'B3', id, 'L999');
  expect(value()).toMatchObject({ v: 1, met: false });
  expect(s.story.inspectionStock!.checked).toBe(2);
  s.story.inspectionStock!.complete = false;
  expect(value().v).toBeUndefined();
  expect(value().met).toBe(false);
});

test('устранение раннего замечания передвигает общий срок, старые события не объявляют второй итог', () => {
  const s = withFindings();
  const d = structuredClone(db);
  d.scenarios[s.scenario].deviations.term.major = 1;
  // Для короткого прогона переносим сохранённое заключение на схему до планирования сроков.
  const x = fromSave(d, toSave({ ...s, schema: 56 }));
  const first = x.t + DAY;
  apply(d, x, { kind: 'advance', seconds: HOUR });
  x.deviations.D901.status = x.deviations.D902.status = 'closed';
  x.deviations.D903 = { ...x.deviations.D901, id: 'D903', status: 'open' };
  apply(d, x, { kind: 'selfInspection', op: 'repeat', report: 1 });
  expect(goalSpan(d, x).to).toBe(first + HOUR);
  expect(apply(d, x, { kind: 'advance', seconds: first - x.t })).not.toContainEqual({ kind: 'scenarioEnd' });
  x.deviations.D903.status = 'closed';
  expect(apply(d, x, { kind: 'selfInspection', op: 'repeat', report: 2 })).toContainEqual({ kind: 'scenarioEnd' });
  expect(apply(d, x, { kind: 'advance', seconds: HOUR })).not.toContainEqual({ kind: 'scenarioEnd' });
  expect(x.story.chronicle.filter(e => e.k === 'goals')).toHaveLength(1);
  expect(goalsNow(d, x).goals[0].met).toBe(true);
}, 90_000);
