// Один снимок. Задания берём из вариантов окна, а не задаём номера вручную.
import { version } from '../../package.json';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { kpiPick, sincePeriod } from '../../src/engine/kpi';
import { pairedImpact, runPlan, summarize } from '../../src/engine/plan/run';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command } from '../../src/engine/types';
import { ganttView } from '../../src/sim/plan';

export function riskSnapshot() {
  const s = newPlant(db, { scenario: 'scn.c3' });
  apply(db, s, { kind: 'seat', seats: ['director'] });
  const event = apply(db, s, { kind: 'advance', seconds: 8 * DAY }).find(n => n.kind === 'orderRisk');
  if (!event) throw new Error('orderRisk');
  const q = { view: 'gantt' as const, from: s.t, to: s.t + 3 * DAY, recovery: '', signal: { id: 1, at: s.t, event } };
  return { s, q, event };
}

export function compareEvents() {
  const { s, q, event } = riskSnapshot();
  const save = toSave(s);
  const { options, before } = ganttView(db, s, q).recovery!;
  const opts = { days: 14, seeds: 5 };
  const base = runPlan(db, s, [], opts);
  function play(commands: Command[]) {
    const game = fromSave(db, save);
    for (const cmd of commands) if (apply(db, game, cmd).some(n => n.kind === 'refused')) throw new Error('shift');
    apply(db, game, { kind: 'advance', seconds: opts.days * DAY });
    const errors = check(db, game);
    if (errors.length) throw new Error(errors.join('\n'));
    return { order: game.orders[event.order].status, cash: game.cash.balance,
      ...kpiPick(db, game, sincePeriod(game, s.t), ['margin', 'revenue']),
      released: Object.values(game.batches).filter(b => b.released !== undefined && b.released >= s.t && b.released < game.t).length };
  }
  const variants = options.map(({ batch, key }) => {
    const preview = ganttView(db, s, { ...q, recovery: key }).recovery!.preview!;
    if (preview.change.batch !== batch || preview.proposed.end === undefined) throw new Error(batch);
    const commands: Command[] = [{ kind: 'shift', ...preview.change, by: 'player' }];
    const runs = runPlan(db, s, commands, opts);
    return { preview, impact: pairedImpact(base, runs), result: summarize(runs, opts.days), actual: play(commands) };
  });
  if (toSave(s) !== save) throw new Error('snapshot');
  return { version, at: s.t, seed: s.seed, event, before, options, opts,
    current: { result: summarize(base, opts.days), actual: play([]) }, variants };
}

if (import.meta.main) console.log(JSON.stringify(compareEvents(), null, 2));
