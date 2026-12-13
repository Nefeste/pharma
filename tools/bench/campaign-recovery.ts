import { version } from '../../package.json';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { kpiPick, sincePeriod } from '../../src/engine/kpi';
import { pairedDelay, pairedImpact, runPlan, summarize } from '../../src/engine/plan/run';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command } from '../../src/engine/types';
import { ganttView } from '../../src/sim/plan';
import { startWeek } from './first-week';

export function delayedWeek() {
  const { json, point } = startWeek().toLetter(false);
  const s = fromSave(db, json);
  const shift = { kind: 'shift', batch: 'B7', notBefore: s.batches.B7.notBefore + DAY, by: 'player' } satisfies Command;
  if (apply(db, s, shift).some(x => x.kind === 'refused')) throw new Error('shift');
  return { json, point, shift, delayed: toSave(s) };
}

export function campaignRecovery(alternative = false) {
  const recovery = alternative ? 'B10' : '';
  const watch = alternative ? ['B10', 'B11'] : ['B7', 'B8'];
  const { json, point, shift, delayed } = delayedWeek();
  const s = fromSave(db, delayed);
  const q = { view: 'gantt' as const, from: s.t, to: s.t + 3 * DAY, recovery };
  const preview = ganttView(db, s, q).recovery?.preview;
  if (!preview || preview.change.batch !== (recovery || shift.batch)) throw new Error('candidate');
  const command: Command = { kind: 'shift', ...preview.change, by: 'player' };
  const draft = ganttView(db, s, { ...q, draft: [preview.change] });
  const opts = { days: 14, seeds: 5 };
  const before = runPlan(db, s, [], opts);
  const after = runPlan(db, s, [command], opts);
  if (toSave(s) !== delayed) throw new Error('snapshot');
  const actual = (save: string, edit?: Command) => {
    const game = fromSave(db, save);
    if (edit && apply(db, game, edit).some(x => x.kind === 'refused')) throw new Error('restore');
    apply(db, game, { kind: 'advance', seconds: opts.days * DAY });
    const errors = check(db, game);
    if (errors.length) throw new Error(errors.join('\n'));
    return { cash: game.cash.balance, ...kpiPick(db, game, sincePeriod(game, s.t), ['margin', 'revenue']),
      released: Object.values(game.batches).filter(b => b.released !== undefined && b.released >= s.t && b.released < game.t).length,
      ends: watch.map(id => game.batches[id].records.at(-1)?.end),
      orders: Object.values(game.orders).filter(o => o.due >= s.t && o.due < game.t).map(o => [o.id, o.status]) };
  };
  return { version, point, seed: s.seed, at: s.t, shift, command, preview, price: draft.price,
    opts, current: summarize(before, opts.days), revised: summarize(after, opts.days), impact: pairedImpact(before, after),
    delays: watch.map(id => pairedDelay(id, before, after)),
    actual: { original: actual(json), current: actual(delayed), revised: actual(delayed, command) } };
}

if (import.meta.main) console.log(JSON.stringify(campaignRecovery(process.argv.includes('--alternative')), null, 2));
