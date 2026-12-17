import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { partType, consume } from '../../src/engine/maint';
import { deviate } from '../../src/engine/mes';
import { fromSave, toSave } from '../../src/engine/save';
import type { PlantState } from '../../src/engine/types';
import { devCard } from '../../src/sim/devs';
import { dossierView } from '../../src/sim/dossier';

const sample = async () => fromSave(db, await Bun.file(new URL('./fixtures/save-v54.json', import.meta.url)).text());
const read = (s: PlantState, stage?: string, dev?: number, batch = 2) =>
  dossierView(db, s, { view: 'dossier', batch, history: { stage, dev } }).history!;

test('13 измерений, пять за пределами, одна запись. Другие стадии и серии не подмешиваются', async () => {
  const s = await sample();
  const before = toSave(s);
  const r = s.batches.B2.records.find(r => r.stage === 'compress')!;
  const h = read(s, 'compress', 2);
  const pts = h.events.filter(e => e.kind === 'ipc');
  expect(pts).toHaveLength(13);
  expect(pts.map(e => e.at)).toEqual(r.ipc.map(x => x.t).sort((a, b) => a - b));
  expect(pts.filter(x => !x.pass).map(e => e.dev)).toEqual([2, 2, 2, 2, 2]);
  expect(h.events.filter(e => e.kind === 'opened').map(e => e.at)).toEqual([s.deviations.D2.opened]);
  expect(h.events.every((e, i) => !i || e.at >= h.events[i - 1].at)).toBe(true);
  expect(h.card).toEqual(devCard(db, s, 2));
  expect(h.card?.block).toBe('devInv');
  expect(read(s, 'blend', 2).card).toBeUndefined();
  expect(read(s, 'compress', 2, 1).card).toBeUndefined();
  expect(read(s, undefined, 2).card).toBeUndefined();
  expect(read(s, 'missing', 1).events).toEqual([]);
  expect(dossierView(db, s, { view: 'dossier', batch: 2 }).history).toBeUndefined();
  expect(toSave(s)).toBe(before);
  expect(read(fromSave(db, before), 'compress', 2)).toEqual(h);
});

test('записи досье не раскрывают истинные свойства, скрытые причины и остаток ресурса', async () => {
  const s = await sample();
  const before = read(s, 'compress', 2);
  const b = s.batches.B2;
  b.truth = {};
  b.causes = [];
  s.parts['press-1/punches'].budget = 1;
  expect(read(s, 'compress', 2)).toEqual(before);
  expect(JSON.stringify(before)).not.toMatch(/"(truth|causes|wear|budget|noise|screen|root)":/);
});

test('изменение класса отражается только на нужной стадии, пост производства не может его изменить', async () => {
  const s = await sample();
  const cmd = { kind: 'classify', deviation: 'D2', cls: 'critical', by: 'player' } as const;
  const other = fromSave(db, toSave(s));
  other.seats = other.seats!.filter(x => x.seat !== 'quality');
  expect(apply(db, other, cmd).some(x => x.kind === 'refused' && x.why === 'notYours')).toBe(true);
  expect(read(other, 'compress', 2).card?.cls).toBe('major');
  apply(db, s, cmd);
  const h = read(s, 'compress', 2);
  expect(h.card?.cls).toBe('critical');
  expect(h.events.at(-1)).toMatchObject({ kind: 'classify', at: s.t, dev: 2, by: 'player', from: 'major', to: 'critical' });
  expect(read(s, 'blend', 1).events.some(e => e.kind === 'classify')).toBe(false);
});

test('у записи стадии и разбора остаётся один табельный номер после ухода исполнителя', async () => {
  const s = await sample();
  const x = dossierView(db, s, { view: 'dossier', batch: 2, history: { stage: 'compress', dev: 2 } });
  const staff = x.stages!.find(st => st.stage === 'compress')!.people;
  expect(staff.length).toBeGreaterThan(0);
  expect(x.history!.card!.people.map(p => p.tab)).toEqual(staff.map(p => p.tab));
});

test('поручение и итог оценки у специалиста появляются в разное время', async () => {
  const s = fromSave(db, await Bun.file(new URL('./fixtures/save-v60.json', import.meta.url)).text());
  apply(db, s, { kind: 'seat', seats: ['director'] });
  deviate(s, [], { kind: 'ipc', batch: 'B3', stage: 'compress', test: 'test.ipc.hardness' });
  const d = Object.values(s.deviations).at(-1)!;
  const inspect = () => read(s, 'compress', Number(d.id.slice(1)), 3);
  expect(inspect().card?.block).toBeUndefined();
  expect(apply(db, s, { kind: 'assess', deviation: d.id, verdict: 'none', by: 'player', cause: 'none' })).toEqual([]);
  expect(inspect().events.at(-1)).toMatchObject({ kind: 'assess', at: s.t, by: 'player' });
  expect(inspect().card?.status).toBe('open');
  apply(db, s, { kind: 'advance', seconds: DAY });
  expect(inspect().card?.status).toBe('assessed');
  expect(inspect().events.filter(e => e.kind === 'assessed').map(e => e.at)).toEqual([d.assess!.done!]);
  expect(d.assess!.done!).toBeGreaterThan(d.assess!.t);
});

test('у отклонения балка нет вымышленной стадии. Срок CAPA и срок проверки не становятся событиями', async () => {
  const s = await sample();
  s.deviations.D900 = { id: 'D900', kind: 'oos', lot: s.batches.B2.bulk!, opened: s.t - DAY, status: 'open', cls: 'major' };
  expect(read(s, undefined, 900).card?.lot).toBeDefined();
  expect(read(s, 'compress', 900).card).toBeUndefined();
  const d = s.deviations.D2;
  d.assess = { verdict: 'none', by: 'player', t: s.t - HOUR, done: s.t - 10 };
  const action = Object.keys(db.capa)[0];
  s.capas.G900 = { id: 'G900', dev: 'D2', action, by: 'qa', head: 'qa', t: s.t - 9, due: s.t + DAY };
  const kinds = () => read(s, 'compress', 2).events.filter(e => e.at >= s.t - HOUR).map(e => e.kind);
  expect(kinds()).toEqual(['assess', 'assessed', 'capa']);
  s.capas.G900.done = s.t - 1;
  expect(kinds()).toEqual(['assess', 'assessed', 'capa', 'done']);
  s.capas.G900.check = { t: s.t, ok: false };
  expect(kinds()).toEqual(['assess', 'assessed', 'capa', 'done', 'checked']);
  expect(read(s, 'compress', 2).events.at(-1)).toMatchObject({ ok: false, dev: 2 });
});

test('отказ на идущей стадии, ремонт и фактический возврат оператора. Нет будущего окончания', () => {
  const sc = 'scn.proto';
  const base = { ...db, scenarios: { ...db.scenarios, [sc]: { ...db.scenarios[sc], batches: [], wear: {}, maint: {} } } };
  const s = newPlant(base, { scenario: sc });
  const part = s.parts['press-1/punches'];
  part.budget = consume(partType(base, part), part.done, 90000);
  apply(base, s, { kind: 'order', recipe: 'rcp.paracetamol500.wet.v1' });
  const b = Object.values(s.batches)[0];
  const dossier = () => dossierView(base, s, { view: 'dossier', batch: Number(b.id.slice(1)), history: { stage: 'compress' } });
  expect(dossier().history?.events).toEqual([]);
  const end = s.t + 10 * DAY;
  while (!b.run?.stops.length && s.t < end) apply(base, s, { kind: 'advance', seconds: HOUR / 4 });
  const paused = dossier();
  expect(paused.stages?.find(x => x.stage === 'compress')?.state).toBe('now');
  expect(paused.history?.stopped).toBe(true);
  expect(paused.history?.events.map(e => e.kind)).toEqual(['start', 'stop']);
  while (b.status !== 'bulk' && s.t < end) apply(base, s, { kind: 'advance', seconds: HOUR });
  const log = dossier().history!.events;
  const times = log.filter(e => ['stop', 'repair', 'resume'].includes(e.kind));
  expect(times.map(x => x.kind)).toEqual(['stop', 'repair', 'resume']);
  expect(times[1].at).toBe(s.maintLog[1].t);
  expect(times[2].at).toBeGreaterThanOrEqual(times[1].at);
  expect(log.filter(e => e.kind === 'finish')).toHaveLength(1);
  expect(log.every(e => e.at <= s.t)).toBe(true);
});
