import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { CrewCalendar } from '../../src/engine/plan/crew';
import { forecast, forecastWithCrew } from '../../src/engine/plan/schedule';
import { fromSave, toSave } from '../../src/engine/save';
import { shiftEndAt } from '../../src/engine/staff';
import { startWeek } from '../bench/first-week';

test('занятость учитывается до секунды освобождения, нельзя занять одного человека дважды', () => {
  const p = fromSave(db, startWeek().toLetter(false).json);
  const c = new CrewCalendar(p);
  const a = { person: 'test', kind: 'clean' as const, from: 101, to: 305 };
  c.reserve(a);
  c.reserve({ ...a, from: 305, to: 500 });
  expect(c.overlap(a.person, 200, 250)).toEqual(a);
  expect(c.overlap(a.person, 0, 101)).toBeUndefined();
  expect(() => c.reserve({ ...a, kind: 'stage', from: 80, to: 400 })).toThrow('overlap');
}, 60000);

test('прогноз на снимке директора оставляет занятых за начатыми работами, без пересечений на всём горизонте', () => {
  const s = fromSave(db, startWeek().toLetter(false).json);
  const json = toSave(s);
  const until = s.t + 5 * DAY;
  const move = [{ batch: 'B7', notBefore: s.batches.B7.notBefore + DAY }];
  const base = forecastWithCrew(db, s, [], until);
  const after = forecastWithCrew(db, s, move, until);
  expect(forecastWithCrew(db, s, move, until)).toEqual(after);
  expect(toSave(s)).toBe(json);
  for (const p of [base, after]) {
    const free = new Map<string, number>();
    for (const a of [...p.bookings].sort((a, b) => a.from - b.from)) {
      expect(a.from).toBeGreaterThanOrEqual(free.get(a.person) ?? s.t);
      expect(a.to).toBeGreaterThan(a.from);
      free.set(a.person, a.to);
      if (!a.task) expect(shiftEndAt(db, s, s.people[a.person], a.from)).toBeDefined();
    }
    const active = Object.values(s.tasks).filter(t => t.state === 'busy' && t.times![4] > s.t);
    expect(active.length).toBeGreaterThan(0);
    for (const t of active) for (const person of t.people) {
      expect(p.bookings.find(a => a.task === t.id && a.person === person)?.to).toBe(t.times![4]);
    }
    for (const bar of p.bars.filter(b => b.when === 'plan' && b.kind === 'stage')) {
      const st = db.recipes[s.batches[bar.batch!].recipe].stages.find(x => x.id === bar.stage)!;
      const team = p.bookings.filter(a => a.batch === bar.batch && a.kind === 'stage' && a.from === bar.from && a.to === bar.to);
      expect(new Set(team.map(t => t.person)).size).toBe(st.staff.n);
    }
  }
  expect(after.conflicts.some(c => c.blockedBy.person === 'E11' && c.at < c.assigned)).toBe(true);
  const end = (p: typeof base | ReturnType<typeof forecast>) => p.bars.filter(b => b.batch === 'B8' && b.kind === 'stage').at(-1)!.to;
  expect(end(after) - end(base)).toBe(65084);
  expect(end(forecast(db, s, move)) - end(forecast(db, s))).toBe(51320);
}, 90000);
