import { expect, test } from 'bun:test';
import { MORNING } from '../../src/engine/engine';
import { firstWeek } from '../bench/first-week';

test('директор на планёрках второго и восьмого дня видит следствие решения из письма', () => {
  const { queue, letter, delegate, priority, release, hold, resume, planning } = firstWeek();
  expect(queue.after[0].lot).toBe(queue.before[1].lot);
  expect(queue.after[0].wait).toBe('shift');
  expect(priority.week).toEqual(delegate.week);
  expect(letter.code).toBe('PA0090927');
  expect(delegate.week.date).toEqual({ y: 2027, m: 9, d: 20 });
  expect(delegate.week.sec).toBe(MORNING);
  // В первой смене остановка упаковки с 13 до 15 часов. Без вмешательства теряем одну серию к планёрке.
  expect(delegate.week.released).toBe(4);
  expect(delegate.week.target).toBe(12);
  expect(delegate.entries).toHaveLength(1);
  for (const branch of [delegate, release, hold, resume]) {
    expect(branch.point).toBe(delegate.point);
    for (const m of [branch.tomorrow, branch.week]) expect(m.released).toBe(m.session.released);
    expect(branch.week.session.onTime).toBe(3);
    expect(branch.week.session.closed).toBe(3);
  }
  expect(release.entries).toEqual(delegate.entries);
  expect(release.week).toEqual(delegate.week);
  expect(hold.entries).toEqual([]);
  expect(hold.week.held).toContain(letter.code);
  expect(hold.week.released).toBe(3);
  expect(resume.tomorrow).toEqual(hold.tomorrow);
  expect(resume.tomorrow.held).toContain(letter.code);
  expect(resume.entries[0].t).toBeGreaterThan(resume.tomorrow.session.to);
  expect(resume.week).toEqual(delegate.week);
  expect(planning.mrp.missing).toEqual([]);
  expect(planning.mrp.rows).toBeGreaterThan(0);
  expect(planning.sop.candidateMean).toBeGreaterThanOrEqual(planning.sop.baseMean);
  expect(planning.frozen).toBe(true);
  expect(planning.price.later.some(b => b.batch !== planning.edit.changes[0].batch)).toBe(true);
}, 120_000);
