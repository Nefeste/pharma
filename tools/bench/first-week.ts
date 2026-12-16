// Две развилки директора. Время — секунды завода, деньги — копейки. Только команды игры.
import { version } from '../../package.json';
import { db } from '../../src/content';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { fingerprint } from '../../src/engine/core/hash';
import { apply, MORNING, newPlant } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { mrpPlan } from '../../src/engine/plan/mrp';
import { editInFrozen, editPrice, priceDays } from '../../src/engine/plan/price';
import { pairedDelay, runPlan } from '../../src/engine/plan/run';
import { sopBest } from '../../src/engine/plan/sop';
import { forecast } from '../../src/engine/plan/schedule';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command, PlantState } from '../../src/engine/types';
import { chronicleView } from '../../src/sim/chronicle';
import { goalsView } from '../../src/sim/goals';
import { labView } from '../../src/sim/lab';
import { lettersView } from '../../src/sim/letters';
import { morningView } from '../../src/sim/report';

function issue(s: PlantState, cmd: Command) {
  const bad = apply(db, s, cmd).find(n => n.kind === 'refused');
  if (bad) throw new Error(JSON.stringify({ cmd, bad }));
}

function queue(s: PlantState) {
  return labView(db, s).rows.filter(r => r.rank).map(r => ({
    lot: r.lot, batch: r.batch, rank: r.rank, wait: r.pending?.wait,
  }));
}

function meeting(s: PlantState, since: number) {
  const errors = check(db, s);
  if (errors.length) throw new Error(errors.join('\n'));
  const { date, day, sec } = momentOf(s.start, s.t);
  const { session, held, shipments } = morningView(db, s, { view: 'morning', day, since });
  if (!session) throw new Error('Нет итога за игру');
  const goal = goalsView(db, s).goals.find(g => g.goal.kind === 'released')!;
  return { date, sec, session, held: held.map(h => h.code), shipments, released: goal.v, target: goal.goal.v };
}

// Пробная правка на копии. Даже пустой результат MRP требует проверки условий его запуска.
function planning(s: PlantState, simulate: boolean) {
  const before = fingerprint(s);
  const mrp = mrpPlan(db, s);
  const sc = db.scenarios[s.scenario];
  const missing = [!sc.plan && 'plan', !sc.supply && 'supply', !s.planning.forecast && 'forecast'].filter(Boolean);
  const days = priceDays(db, s);
  const base = forecast(db, s, [], [], [], s.t + days * DAY);
  const task = Object.values(s.batches).find(b => b.status === 'reserved' && b.notBefore >= s.t);
  if (!task) throw new Error('Нет задания для пробы');
  const edit = { changes: [{ batch: task.id, notBefore: task.notBefore + DAY }] };
  const frozen = editInFrozen(db, s, edit);
  const price = editPrice(db, s, edit);
  const { base: flat, result, cover } = sopBest(db, s, mrp.from);
  const sop = { from: mrp.from, baseMean: flat.mean, candidateMean: result.mean, cover };
  // Горизонт и зёрна одинаковы. runPlan не возвращает отказов команд, проверяем отдельно на копии.
  const shift = { kind: 'shift', ...edit.changes[0], by: 'player' } satisfies Command;
  issue(fromSave(db, toSave(s)), shift);
  const run = (commands: Command[]) => runPlan(db, s, commands, { days, seeds: 3, twin: true })
    .map(({ seed, orders, cash, released, switches, batches }) => ({
      seed, orders, cash, released, switches, batches: batches.filter(b => b.batch === task.id || price.later.some(l => l.batch === b.batch)),
    }));
  const trials = simulate ? { original: run([]), shifted: run([shift]) } : undefined;
  const delays = trials && price.later.map(l => ({
    forecast: l.sec, ...pairedDelay(l.batch, trials.original, trials.shifted),
  }));
  if (fingerprint(s) !== before) throw new Error('Расчёт изменил завод');
  return { sop, trials, delays, mrp: { missing, rows: mrp.rows.length, orders: mrp.planned.length },
    days, bars: base.bars.length, stuck: base.stuck, edit, frozen, price };
}

export function startWeek() {
  const s = newPlant(db, { scenario: 'scn.c1' });
  const seat = { kind: 'seat', seats: ['director'] } satisfies Command;
  issue(s, seat);
  const start = s.t;
  const day = start - momentOf(s.start, start).sec;
  const saved = toSave(s);
  const before = queue(s);
  if (!before[1]) throw new Error('В очереди меньше двух проб');
  const rush = { kind: 'rush', lot: before[1].lot, by: 'player' } satisfies Command;

  function toLetter(priority: boolean) {
    const p = fromSave(db, saved);
    if (priority) issue(p, rush);
    const after = queue(p);
    issue(p, { kind: 'advance', seconds: day + 9 * HOUR - p.t });
    const letter = lettersView(db, p).rows.find(r => r.id === 'let.c1.release');
    if (!letter?.go || !('dossier' in letter.go) || !letter.facts.batch) throw new Error('Нет перехода к досье из письма');
    return { after, point: fingerprint(p), json: toSave(p), at: p.t, batch: 'B' + letter.go.dossier, code: letter.facts.batch };
  }

  return { s, seat, day, start, before, rush, toLetter };
}

export function firstWeek(simulate = false) {
  const { s, seat, day, start, before, rush, toLetter } = startWeek();
  const base = toLetter(false);
  const raised = toLetter(true);
  function play(point: typeof base, decision?: 'hold' | 'release', resume = false) {
    const p = fromSave(db, point.json);
    const commands: { at: number; cmd: Command }[] = [];
    function decide(choice: 'hold' | 'release') {
      const cmd = { kind: 'release', batch: point.batch, decision: choice } satisfies Command;
      commands.push({ at: p.t, cmd });
      issue(p, cmd);
    }
    if (decision) decide(decision);
    issue(p, { kind: 'advance', seconds: day + DAY + MORNING - p.t });
    const tomorrow = meeting(p, start);
    if (resume) decide('release');
    issue(p, { kind: 'advance', seconds: 6 * DAY });
    const week = meeting(p, start);
    const entries = chronicleView(db, p, { view: 'chronicle', scale: 'all', back: 0 }).rows
      .filter(({ e }) => e.k === 'released' && e.b === point.batch).map(({ e }) => e);
    return { point: point.point, commands, tomorrow, week, entries, end: fingerprint(p) };
  }

  return {
    version, scenario: s.scenario, seed: s.seed, start, seat, snapshot: fingerprint(s),
    queue: { before, rush, after: raised.after }, letter: { at: base.at, batch: base.batch, code: base.code },
    delegate: play(base), priority: play(raised), release: play(base, 'release'),
    hold: play(base, 'hold'), resume: play(base, 'hold', true), planning: planning(fromSave(db, base.json), simulate),
  };
}

if (import.meta.main) {
  const withPlan = process.argv.includes('--trail');
  const i = process.argv.indexOf(withPlan ? '--trail' : '--held');
  if (i < 0) console.log(JSON.stringify(firstWeek(true), null, 2));
  else {
    const path = process.argv[i + 1];
    if (!path) throw new Error(process.argv[i] + ' <file>');
    const { day, toLetter } = startWeek();
    const { json, batch } = toLetter(withPlan);
    const p = fromSave(db, json);
    issue(p, { kind: 'release', batch, decision: 'hold' });
    if (withPlan) {
      const shifts = [{ batch: 'B10', from: p.batches.B10.notBefore, notBefore: p.t }];
      issue(p, { kind: 'recoverPlan', name: '№ 10', plan: { at: p.t, shifts, fast: [] } });
    }
    issue(p, { kind: 'advance', seconds: day + (withPlan ? 1 : 7) * DAY + MORNING - 60 - p.t });
    await Bun.write(path, toSave(p));
  }
}
