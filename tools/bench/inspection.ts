// Д3, шаг 4. Один снимок на пост. Только команды игрока, время от момента выбора в секундах.
// bun tools/bench/inspection.ts [--carry] [--seed 1] [--seat quality|supply] [--delegate|--recover]
import { db } from '../../src/content';
import { playerStart } from '../../src/engine/carry';
import { DAY } from '../../src/engine/core/calendar';
import { fingerprint } from '../../src/engine/core/hash';
import { liveOf } from '../../src/engine/docs';
import { apply, newPlant } from '../../src/engine/engine';
import { goalSpan, goalsNow } from '../../src/engine/goals';
import { inspectionEvidence, roleQueue, studyChoices } from '../../src/engine/inspection';
import { inspectionView } from '../../src/sim/inspection';
import { check } from '../../src/engine/invariants';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command, PlantState } from '../../src/engine/types';

function issue(s: PlantState, cmd: Command) {
  const refusal = apply(db, s, cmd).find(n => n.kind === 'refused');
  if (refusal) throw new Error(JSON.stringify({ cmd, refusal }));
}

function start(carry: boolean, seed: number) {
  const s = newPlant(db, { scenario: carry ? 'scn.c4' : 'scn.c5', seed });
  if (carry) {
    issue(s, { kind: 'letter', op: 'skipAll' });
    while (s.t < goalSpan(db, s).to!) issue(s, { kind: 'advance', seconds: Math.min(DAY, goalSpan(db, s).to! - s.t) });
    issue(s, { kind: 'next' });
    while (s.t < playerStart(db, s)) issue(s, { kind: 'advance', seconds: Math.min(DAY, playerStart(db, s) - s.t) });
  }
  return s;
}

function compare(initial: string, seat: 'quality' | 'supply') {
  const original = fromSave(db, initial);
  if (original.scenario !== 'scn.c5' || original.t !== playerStart(db, original)) throw new Error('Нужен старт «Инспекции»');
  issue(original, { kind: 'seat', seats: [seat] });
  issue(original, { kind: 'letter', op: 'skipAll' });
  const choices = studyChoices(liveOf(db, original.portfolio?.docs), original);
  const queue = (person: string) => roleQueue(original, person).filter(t => t.kind !== 'train');
  const choice = choices.find(r => queue(r.person).length) ?? choices[0];
  if (!choice) return console.log(JSON.stringify({ seat, choices: 0 }));
  const { person, code, rev, until, queued } = choice;
  const jobs = queue(person).map(t => t.id);
  const point = toSave(original);
  console.log(JSON.stringify({ seat, point: fingerprint(original), at: original.t, choice, jobs }));
  const modes = process.argv.includes('--recover') ? ['recover'] as const : process.argv.includes('--delegate') ? ['delegate'] as const : ['auto', 'free', 'first'] as const;
  for (const mode of modes) {
    if (queued && mode === 'free') continue;
    const s = fromSave(db, point);
    if (mode === 'delegate') issue(s, { kind: 'mode', head: 'qa', mode: 'auto', by: 'player' });
    else if (mode === 'free' || mode === 'first') issue(s, { kind: 'selfInspection', op: 'prepare', person, code, rev, until, queued, first: mode === 'first' });
    let trained: number | undefined;
    let cleared: number | undefined;
    const observe = () => {
      const rec = s.people[person]?.train[code];
      if (trained === undefined && rec && rec.until !== until) trained = s.t - original.t;
      if (jobs.length && cleared === undefined && jobs.every(id => !s.tasks[id])) cleared = s.t - original.t;
      return true;
    };
    let delegated = false;
    while (!goalsNow(db, s).ended) {
      if (mode === 'recover' && s.inspectionVisit?.reports.length) {
        if (!delegated) {
          issue(s, { kind: 'mode', head: 'qa', mode: 'auto', by: 'player' });
          delegated = true;
        }
        if (!inspectionEvidence(liveOf(db, s.portfolio?.docs), s).length) {
          issue(s, { kind: 'selfInspection', op: 'repeat', report: s.inspectionVisit.reports.length });
          continue;
        }
      }
      const seconds = Math.min(DAY, goalSpan(db, s).to! - s.t);
      apply(db, s, { kind: 'advance', seconds }, observe);
    }
    const visit = s.inspectionVisit!;
    const errors = check(db, s);
    console.log(JSON.stringify({ seat, mode, trained, cleared, at: s.t, entry: visit.initial.length,
      findings: visit.reports[0].findings.length, goals: goalsNow(db, s).goals.map(g => g.met),
      disposal: inspectionView(db, s, true)?.disposal, reports: visit.reports.map(r => [r.at, r.findings.length]), sources: visit.reports[0].findings.map(f => f.row.kind), checks: s.story.inspectionStock?.checked, errors }));
    if (errors.length) throw new Error('Нарушены условия целостности завода');
  }
}

const arg = (k: string) => {
  const i = process.argv.indexOf('--' + k);
  return i < 0 ? undefined : process.argv[i + 1];
};
const carry = process.argv.includes('--carry');
const seed = Number(arg('seed') ?? (carry ? 1 : db.scenarios['scn.c5'].seed));
const file = arg('start');
const snapshot = file ? await Bun.file(file).text() : toSave(start(carry, seed));
for (const seat of ['quality', 'supply'] as const) {
  if ((process.argv.includes('--delegate') || process.argv.includes('--recover')) && seat !== 'quality') continue;
  if (!arg('seat') || arg('seat') === seat) compare(snapshot, seat);
}
