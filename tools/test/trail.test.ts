import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, momentOf } from '../../src/engine/core/calendar';
import { apply, MORNING } from '../../src/engine/engine';
import { fromSave, toSave } from '../../src/engine/save';
import type { PlantState } from '../../src/engine/types';
import { morningView } from '../../src/sim/report';
import { decisionTrail } from '../../src/sim/trail';
import { startWeek } from '../bench/first-week';

function meeting(s: PlantState) {
  const before = toSave(s);
  const trail = morningView(db, s, { view: 'morning', day: momentOf(s.start, s.t).day }).trail;
  expect(toSave(s)).toBe(before);
  return trail!;
}

test('письмо о серии, решение, удержание и повторное распоряжение на планёрке', () => {
  const { day, toLetter } = startWeek();
  const { json, batch, code } = toLetter(false);
  const tomorrow = day + DAY + MORNING;
  for (const decision of [undefined, 'release', 'hold'] as const) {
    const s = fromSave(db, json);
    if (decision) apply(db, s, { kind: 'release', decision, batch });
    expect(meeting(s).batches[0].pending).toBe(true);
    apply(db, s, { kind: 'advance', seconds: tomorrow - s.t });
    const t = meeting(s);
    const b = t.batches[0];
    const hold = decision === 'hold';
    expect(b.code).toBe(code);
    expect(b.steps.map(x => [x.player, x.decision])).toEqual([
      ...(decision ? [[true, decision]] : []), [false, decision ?? 'release'],
    ]);
    expect(b.held).toBe(hold);
    expect(t.goal).toEqual({ value: hold ? 0 : 1, target: 12 });
    if (!hold) continue;
    const started = b.steps.at(-1)!.t;
    expect(b.heldFor).toBe(tomorrow - started);
    const kept = fromSave(db, toSave(s));
    apply(db, kept, { kind: 'advance', seconds: 6 * DAY });
    expect(meeting(kept).batches[0].heldFor).toBe(kept.t - started);
    expect(meeting(kept).goal?.value).toBe(3);
    apply(db, s, { kind: 'release', decision: 'release', batch });
    expect(meeting(s).batches[0]).toMatchObject({ pending: true, held: true });
    apply(db, s, { kind: 'advance', seconds: 6 * DAY });
    const week = meeting(fromSave(db, toSave(s)));
    expect(week.batches[0].steps.map(x => x.decision)).toEqual(['hold', 'hold', 'release', 'release']);
    expect(week.batches[0].heldFor).toBe(s.batches[batch].released! - started);
    expect(week.goal?.value).toBe(4);
    expect(week.batches[0].pending).toBe(false);
    apply(db, s, { kind: 'advance', seconds: 2 * DAY });
    expect(decisionTrail(db, s)?.batches.length ?? 0).toBe(0);
  }
}, 180000);

test('у приоритета видна очередь и итог, скрытых результатов и будущих решений нет', () => {
  const { s, rush, day } = startWeek();
  expect(decisionTrail(db, s)).toBeUndefined();
  apply(db, s, rush);
  const t = meeting(s);
  expect(t.samples[0]).toMatchObject({ rank: 1, wait: 'shift', lot: rush.lot });
  expect(t.samples[0].outcome).toBeUndefined();
  expect(JSON.stringify(t)).not.toContain('result');
  expect(t.batches).toEqual([]);
  apply(db, s, { kind: 'advance', seconds: day + DAY + MORNING - s.t });
  const sample = meeting(s).samples[0];
  expect(sample.outcome).toBe('released');
  expect(sample.done).toBe(sample.total);
  expect(sample.at).toBe(s.lots[rush.lot].since);
}, 90000);

test('на планёрку попадает только последний утверждённый план, без будущих итогов', () => {
  const { s } = startWeek();
  const plan = { at: s.t, shifts: [{ batch: 'B10', from: s.batches.B10.notBefore, notBefore: s.t }], fast: [] };
  apply(db, s, { kind: 'recoverPlan', name: 'А', plan });
  expect(meeting(s).plan?.name).toBe('А');
  expect(meeting(s).plan?.closed).toBeUndefined();
  apply(db, s, { kind: 'advance', seconds: 16 * DAY });
  const final = meeting(s).plan!;
  expect(final.closed?.at).toBe(final.until);
  expect(final.closed?.released).toBe(s.planning.executions![0].closed!.released);
}, 120000);
