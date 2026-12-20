import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { fromSave, toSave } from '../../src/engine/save';
import { type PlantState, SCHEMA } from '../../src/engine/types';
import { shiftWeekView } from '../../src/sim/shiftWeek';
import { viewOf } from '../../src/sim/views';
import { floorLines } from '../../src/sim/floor';

const plant = async (v = 60) => fromSave(db, await Bun.file(new URL('./fixtures/save-v' + v + '.json', import.meta.url)).text());
const query = { view: 'shiftWeek', line: 0 } as const;
const week = (s: PlantState) => shiftWeekView(db, s, query);

test('смены по дню закрытия, разная длина, ноль, пропуски и открытая отдельно', async () => {
  const s = await plant();
  const first = Math.floor(s.t / DAY) * DAY - 6 * DAY;
  const base = { line: 'line-1', shift: 'shift.a', start: 0, plan: 500, fact: 600 };
  s.shiftTasks = [
    { ...base, from: first - 8 * HOUR, to: first - 1 },
    { ...base, from: first - 6 * HOUR, to: first, crew: { here: 900, need: 1200 } },
    { ...base, from: first, to: first + 8 * HOUR, plan: 0, crew: { here: 0, need: 0 } },
    { ...base, from: first + DAY, to: first + DAY + 8 * HOUR, fact: 0 },
    { ...base, line: 'other', from: first, to: first + HOUR },
    { ...base, from: s.t, fact: undefined, start: s.lines['line-1'].packs + s.lines['line-1'].made },
  ];
  const v = week(s);
  expect(v.shifts.map(t => [t.rate, t.attainment, t.coverage])).toEqual([[100, 12000, 7500], [75, undefined, undefined], [0, 0, undefined]]);
  expect(v.live.map(t => t.fact)).toEqual([0]);
  expect(v.days.map(d => d.from)).toEqual(Array.from({ length: 7 }, (_, i) => first + i * DAY));
  s.shiftTasks = [];
  expect(week(s).shifts).toEqual([]);
});

test('верно с первого раза по сериям, разрыв без выпуска, OEE из сводки линии, чтение без изменений', async () => {
  const s = await plant();
  const before = toSave(s);
  expect(viewOf(db, s, { id: 'shiftWeek', ...query })).toEqual(week(s));
  expect(week(s).days.at(-1)?.oee).toEqual(floorLines(db, s)[0].sum.oee);
  expect(toSave(s)).toBe(before);
  const [a, b, c, ...rest] = Object.values(s.batches);
  for (const x of rest) x.released = undefined;
  for (const x of [a, b, c]) x.status = 'released';
  a.released = s.t - 2 * DAY;
  b.released = c.released = s.t;
  const dev = { batch: a.id } as PlantState['deviations'][string];
  s.deviations = { a: dev, duplicate: dev };
  const v = week(s);
  expect(v.days.slice(-3).map(d => d.rft)).toEqual([0, undefined, 10000]);
  expect(v.days.at(-1)?.batches.map(r => r.bn)).toEqual([Number(b.id.slice(1)), Number(c.id.slice(1))]);
  expect([v.clean, v.count, v.rft]).toEqual([2, 3, 6667]);
  a.released = b.released = c.released = undefined;
  expect(week(s).rft).toBeUndefined();
});

test('потребность по машинам, действующие допуски и занятость у линии', async () => {
  const s = await plant();
  apply(db, s, { kind: 'advance', seconds: HOUR });
  const crew = week(s).crew;
  expect(crew.map(c => [c.need, c.qualified, c.here, c.free])).toEqual([[2, 2, 2, 0], [2, 3, 2, 1]]);
  const p = crew[1].people.find(x => x.free)!;
  expect(p.until).toBeDefined();
  s.people['E' + p.n].train = {};
  const changed = week(s).crew[1];
  expect([changed.on, changed.qualified, changed.free, changed.here]).toEqual([3, 2, 0, 2]);
  expect(changed.people.find(x => x.n === p.n)?.miss).toBeDefined();
});

test('фактическое время на месте, одинаковый итог после загрузки на ходу и разных шагов', async () => {
  const s = await plant();
  apply(db, s, { kind: 'advance', seconds: HOUR });
  const copy = fromSave(db, toSave(s));
  apply(db, s, { kind: 'advance', seconds: 8 * HOUR });
  for (let i = 0; i < 16; i++) apply(db, copy, { kind: 'advance', seconds: HOUR / 2 });
  const v = week(s);
  expect(week(copy)).toEqual(v);
  const t = v.shifts.at(-1)!;
  expect(t.coverage).toBe(9966);
  expect(t.crew!.here).toBeLessThan(t.crew!.need);
  expect(t.hours?.reduce((n, h) => n + h, 0)).toBe(t.fact);
  expect(v.live).toEqual([]);
});

test('не хватает оператора для второй работы, хотя задание к началу смены выполнено', async () => {
  const s = await plant();
  apply(db, s, { kind: 'advance', seconds: 6000 });
  // Контрольная копия после первой упаковки. Уже выданные работы остаются за исполнителями.
  const short = fromSave(db, toSave(s));
  short.people.E14.shift = 'shift.b';
  apply(db, short, { kind: 'advance', seconds: 15600 });
  expect(week(short).crew[0]).toMatchObject({ need: 2, on: 1, qualified: 1, here: 0, free: 1 });
  apply(db, short, { kind: 'advance', seconds: 3 * HOUR });
  apply(db, s, { kind: 'advance', seconds: 9 * HOUR - 6000 });
  // В обеих ветках с 13:00 действует блокировка по среде. Бригада на месте остаётся в составе.
  expect(week(s).shifts.at(-1)).toMatchObject({ plan: 4595, fact: 7083, coverage: 9966 });
  expect(week(short).shifts.at(-1)).toMatchObject({ plan: 4595, fact: 4595, coverage: 6735, attainment: 10000 });
});

test('схема 59 оставляет прочерк у старых и уже начатых смен', async () => {
  const s = await plant(59);
  expect(s.schema).toBe(SCHEMA);
  const from = s.t;
  apply(db, s, { kind: 'advance', seconds: DAY + 9 * HOUR });
  const { shifts } = week(s);
  expect(shifts.filter(t => t.from <= from).every(t => !t.crew)).toBe(true);
  expect(shifts.some(t => t.from > from && t.crew?.need)).toBe(true);
});
