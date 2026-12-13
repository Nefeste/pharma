import { version } from '../../package.json';
import { db } from '../../src/content';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { fingerprint } from '../../src/engine/core/hash';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { type Forecast, forecast, forecastWithCrew } from '../../src/engine/plan/schedule';
import { fromSave } from '../../src/engine/save';
import { startWeek } from './first-week';

// Одно исходное сохранение, одно распоряжение. Сверяем не выпуск, а конец последних стадий.
export function crewStudy() {
  const { json, point } = startWeek().toLetter(false);
  const s = fromSave(db, json);
  const until = s.t + 5 * DAY;
  const target = 'B8';
  const count = db.recipes[s.batches[target].recipe].stages.length;
  const finish = (f: Forecast) => {
    const stages = f.bars.filter(b => b.kind === 'stage' && b.batch === target);
    return stages.length === count && stages[count - 1].to <= until ? stages[count - 1].to : null;
  };
  const run = (hours: number) => {
    const changes = hours ? [{ batch: 'B7', notBefore: s.batches.B7.notBefore + hours * HOUR }] : [];
    const fast = forecast(db, s, changes, [], [], until);
    const named = forecastWithCrew(db, s, changes, until);
    const game = fromSave(db, json);
    for (const change of changes) {
      const ns = apply(db, game, { kind: 'shift', ...change, by: 'player' });
      if (ns.some(n => n.kind === 'refused')) throw new Error('shift');
    }
    apply(db, game, { kind: 'advance', seconds: until - game.t });
    const errors = check(db, game);
    if (errors.length) throw new Error(errors.join('\n'));
    const records = game.batches[target].records;
    return { hours, fast: finish(fast), named: finish(named), game: records[count - 1]?.end ?? null, bookings: named.bookings, conflicts: named.conflicts };
  };
  const base = run(0);
  const variants = [6, 12, 18, 24, 25, 36, 48].map(hours => {
    const next = run(hours);
    const delta = (field: 'fast' | 'named' | 'game') => {
      const a = base[field], b = next[field];
      return a === null || b === null ? null : b - a;
    };
    return { ...next, delay: { fast: delta('fast'), named: delta('named'), game: delta('game') } };
  });
  if (fingerprint(s) !== point) throw new Error('snapshot');
  return { version, scenario: s.scenario, seed: s.seed, start: s.t, until, target, point, base, variants };
}

if (import.meta.main) console.log(JSON.stringify(crewStudy(), null, 2));
