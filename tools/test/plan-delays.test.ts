import { expect, test } from 'bun:test';
import { pairedDelay } from '../../src/engine/plan/run';
import { compareTiming, delayStudy } from '../bench/plan-delays';

test('изменение времени между стадиями отделено от изменения длительности работы', () => {
  const a = [{ stage: '1', from: 10, to: 30 }, { stage: '2', from: 32, to: 40 }];
  const b = [{ stage: '1', from: 12, to: 31 }, { stage: '2', from: 32, to: 44 }];
  const stages = ['1', '2'];
  const plan = { original: a, shifted: a };
  const t = compareTiming(stages, plan, { original: a, shifted: b }, 0)!;
  expect(t.rows.map(r => [r.gapError, r.workError])).toEqual([[2, -1], [-1, 4]]);
  expect(t.error).toBe(4);
  for (const shifted of [b.slice(0, 1), b.slice().reverse(), [{ ...b[0], to: 33 }, b[1]]]) {
    expect(compareTiming(stages, plan, { original: a, shifted }, 0)).toBeNull();
  }
});

test('перенос № 7 задерживает № 8 из-за очередей и границы смены', () => {
  const { game, twins, range, unchanged } = delayStudy([0]);
  expect(unchanged).toBe(true);
  expect(game.timing?.predicted).toBe(51320);
  // После остановки упаковки в исходном варианте комплект № 8 готов на 59 с
  // позже. В варианте с переносом такие сдвиги поглощает ожидание смены.
  const kit = game.original.kits.find(k => k.batch === 'B8' && !k.pack)!;
  expect(kit.to - kit.from).toBe(8099);
  expect(game.timing?.observed).toBe(67280);
  expect(game.timing?.error).toBe(15960);
  expect(range?.[1]).toBe(65978);
  for (const pair of [game, twins[0]]) {
    expect(pair.timing!.rows.every(r => r.workError === 0)).toBe(true);
    expect(pair.shifted.kits.slice(0, 3).map(k => [k.batch, k.pack])).toEqual([['B7', false], ['B6', true], ['B8', false]]);
    const jobs = pair.shifted.jobs;
    const wash = jobs.find(t => t.kind === 'clean' && t.room === 'granulation')!;
    expect(wash.waits[0].why).toBe('people');
    const other = jobs.filter(t => t.people.includes(wash.people[0]) && t.from >= wash.created && t.to <= wash.from);
    expect(other.some(t => t.batch === 'B7')).toBe(true);
    expect(other.reduce((s, j) => s + j.to - j.from, 0)).toBe(wash.from - wash.created);
    expect(jobs.some(j => j.batch === 'B8' && j.kind === 'stage' && j.waits.some(w => w.why === 'shift'))).toBe(true);
    expect(pair.timing!.rows.reduce((s, r) => s + r.gapError, 0)).toBe(pair.timing!.error);
  }
}, 120_000);

test('парный сдвиг по зерну, разные порядки, неполный горизонт и повтор зерна', () => {
  const at = (seed: number, bulk?: number) => ({ seed, batches: [{ batch: 'B8', bulk }] });
  const a = [at(1, 100), at(2, 500), at(3, 400)];
  const b = [at(2, 505), at(3, 301), at(1, 200)];
  expect(pairedDelay('B8', a, b).range).toEqual([-99, 5, 100]);
  const partial = pairedDelay('B8', a, [at(3), at(1, 200), at(4, 30)]);
  expect(partial.missing).toEqual([2, 3, 4]);
  expect(partial.range).toBeNull();
  expect(pairedDelay('B8', [], []).range).toBeNull();
  expect(() => pairedDelay('B8', a, [...b, b[1]])).toThrow('duplicate seed');
});
