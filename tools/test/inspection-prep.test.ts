import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { inspectionAt, roleQueue, studyChoices } from '../../src/engine/inspection';
import { fromSave, toSave } from '../../src/engine/save';
import { TRAIN_PRIO } from '../../src/engine/train';
import type { PlantState } from '../../src/engine/types';
import { inspectionView } from '../../src/sim/inspection';

function plant(seat: 'quality' | 'supply') {
  const s = newPlant(db, { scenario: 'scn.c5' });
  apply(db, s, { kind: 'seat', seats: [seat] });
  return s;
}

function prepare(s: PlantState, first: boolean) {
  const { person, code, rev, until, queued } = studyChoices(db, s).find(r => roleQueue(s, r.person).length)!;
  return { kind: 'selfInspection', op: 'prepare', person, code, rev, until, queued, first } as const;
}

test('отделы видят своих людей, чужая и устаревшая команды ничего не меняют, за снабжение нельзя вести обход', () => {
  const x = plant('quality');
  const cmd = prepare(x, true);
  const s = plant('supply');
  expect(studyChoices(db, s).some(r => r.person === cmd.person)).toBe(false);
  expect(apply(db, s, cmd)).toContainEqual(expect.objectContaining({ why: 'notYours', detail: 'quality' }));
  expect(apply(db, x, { ...cmd, until: cmd.until + 1 })).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  expect(apply(db, x, { ...cmd, rev: 'old' })).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  const view = inspectionView(db, s, true)!;
  expect(view.walk?.allowed).toBe(false);
  expect(view.qa).toBeUndefined();
  expect(inspectionView(db, x, true)!.qa?.mode).toBe('advise');
  apply(db, x, { kind: 'mode', head: 'qa', mode: 'auto', by: 'player' });
  expect(inspectionView(db, x, true)!.qa?.mode).toBe('auto');
  expect(view.prep?.choices.some(r => r.waiting === 'pick')).toBe(true);
  expect(s.story.inspectionStudies).toBeUndefined();
  x.inspectionVisit = { started: x.t, finish: x.t + 2 * DAY, initial: [], reports: [], waiting: [] };
  expect(studyChoices(db, x)).toEqual([]);
  expect(apply(db, x, cmd)).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  expect(x.story.inspectionStudies).toBeUndefined();
});

test('обучение не дарит допуск, не дублируется и после загрузки заканчивается проверкой знаний', () => {
  const s = plant('quality');
  const cmd = prepare(s, false);
  const old = s.people[cmd.person].train[cmd.code];
  apply(db, s, cmd);
  const order = s.story.inspectionStudies![0];
  expect(s.tasks[order.task]).toMatchObject({ kind: 'train', prio: TRAIN_PRIO.train, trainee: cmd.person });
  expect(s.people[cmd.person].train[cmd.code]).toEqual(old);
  expect(apply(db, s, cmd)).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  expect(s.story.inspectionStudies).toHaveLength(1);
  const restored = fromSave(db, toSave(s));
  for (const x of [s, restored]) {
    apply(db, x, { kind: 'advance', seconds: DAY });
    const entry = x.story.inspectionStudies![0];
    expect(entry.studyTime).toBeGreaterThanOrEqual(2 * HOUR);
    expect(entry.result!.checkTime).toBeGreaterThanOrEqual(db.scenarios[x.scenario].training.check);
    expect(entry.result!.until).toBeGreaterThan(old.until);
    expect(x.people[cmd.person].train[cmd.code].until).toBe(entry.result!.until);
    expect(entry.result!.at).toBeLessThan(inspectionAt(db, x)!);
    expect(inspectionView(db, x, true)?.prep?.orders[0].result).toEqual(entry.result);
  }
  expect(toSave(restored)).toBe(toSave(s));
}, 60_000);

test('один старт склада, приоритет обучения меняет время выполнения работ исходной очереди', () => {
  const original = plant('supply');
  const cmd = prepare(original, true);
  const point = toSave(original);
  const jobs = roleQueue(original, cmd.person).map(t => t.id);
  function run(first: boolean) {
    const s = fromSave(db, point);
    apply(db, s, { ...cmd, first });
    let cleared: number | undefined;
    apply(db, s, { kind: 'advance', seconds: DAY }, () => {
      if (cleared === undefined && jobs.every(id => !s.tasks[id])) cleared = s.t;
      return true;
    });
    expect(cleared).toBeDefined();
    const order = inspectionView(db, s, true)!.prep!.orders[0];
    expect(order.total).toBe(jobs.length);
    expect(order.result?.remaining).toBe(0);
    return { cleared: cleared!, trained: s.story.inspectionStudies![0].result!.at };
  }
  const free = run(false);
  const rush = run(true);
  expect(rush.trained).toBeLessThan(free.trained);
  expect(rush.cleared).toBeGreaterThan(free.cleared);
}, 60_000);

test('очередь руководителя сохраняет номер задачи, повторная команда и незаметная замена не проходят', () => {
  const s = plant('supply');
  const cmd = prepare(s, true);
  // Обычная задача руководителя появляется по сроку, без поручения игрока.
  const stop = inspectionAt(db, s)!;
  while (s.t < stop && !studyChoices(db, s).some(row => row.queued)) {
    apply(db, s, { kind: 'advance', seconds: DAY });
  }
  const row = studyChoices(db, s).find(r => r.queued)!;
  expect(row).toBeDefined();
  const { person, code, rev, until, queued } = row;
  const promote = { ...cmd, person, code, rev, until, queued };
  expect(apply(db, s, { ...promote, queued: undefined })).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  expect(apply(db, s, { ...promote, first: false })).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
  const before = s.tasks[queued!].prio;
  apply(db, s, promote);
  expect(s.story.inspectionStudies![0].task).toBe(queued!);
  expect(s.tasks[queued!].prio).toBeGreaterThan(before);
  expect(apply(db, s, promote)).toContainEqual(expect.objectContaining({ why: 'inspectionStudyChanged' }));
}, 90_000);

test('схема 57 без поручений, в 58 одновременно сохраняются обход и запись подготовки', async () => {
  const read = async (n: number) => fromSave(db, await Bun.file(new URL(`./fixtures/save-v${n}.json`, import.meta.url)).text());
  expect((await read(57)).story.inspectionStudies).toBeUndefined();
  const saved = await read(58);
  expect(saved.story.inspections![0].stops[0].check).toBeDefined();
  expect(saved.story.inspectionStudies).toHaveLength(1);
  expect(saved.tasks[saved.story.inspectionStudies![0].task].kind).toBe('train');
});
