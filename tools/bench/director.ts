// «Виртуальный директор» сценария (Б9, шаг 3; геймдизайн, §29.5, начало; docs/specs/2026-10-vertical-slice.md, «Б9»):
// сценарий с пропущенными письмами и всеми отделами «сам» до конца срока на каждом зерне — выполнены ли цели и цели «на
// отлично». Тест CI — три зерна (tools/test/winter.test.ts), длинный прогон — отсюда, отчёт — в журнал проверок.
// С `--carry` (Б9, шаг 4) — кампания подряд: сценарий 1 до конца срока, «Следующий сценарий», межсезонье и сценарий 2
// до конца своего срока на том же заводе.
// Д2: scn.c4 с чистого листа; scn.c3 --carry с прежним заводом. --seed-start позволяет разнести прогоны по процессам.
//   bun tools/bench/director.ts [--seeds 20] [--seed-start 1] [--scenario scn.c2] [--carry]
import { db } from '../../src/content';
import type { Id, Scenario } from '../../src/content/types';
import { DAY } from '../../src/engine/core/calendar';
import { nextScenario, playerStart } from '../../src/engine/carry';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryCompletedAt, firstDeliveryOf } from '../../src/engine/first-delivery';
import { goalSpan, goalsNow } from '../../src/engine/goals';
import { check } from '../../src/engine/invariants';

interface CapsulesRun {
  qualification?: number;
  transfer?: number;
  delivery?: number;
  stage?: string;
  shipped: number;
  waiting: { phase?: string; materials: Id[] }[];
  minCash: number;
  findings: string[];
}

export interface DirectorRun {
  seed: number;
  /** цели без «на отлично» выполнены все */
  main: boolean;
  /** и «на отлично» тоже */
  top: boolean;
  values: (number | undefined)[];
  capsules?: CapsulesRun;
}

/** Один прогон: новый завод сценария на зерне, письма пропущены, сутки за сутками до конца срока. */
export function direct(scenario: Id, seed: number, carry = false): DirectorRun {
  const s = newPlant(db, { scenario, seed });
  if (carry) {
    toEnd(s);
    const n = apply(db, s, { kind: 'next' });
    if (n.length && n[0]?.kind === 'refused') throw new Error(`${scenario}: переход отказан — ${JSON.stringify(n[0])}`);
    // межсезонье: письма следующего сценария приходят на его старте — пропускать их после
    const at = playerStart(db, s);
    while (s.t < at) apply(db, s, { kind: 'advance', seconds: Math.min(DAY, at - s.t) });
  }
  return toEnd(s, seed);
}

/** Письма пропущены, сутки за сутками до конца срока текущего сценария завода; итог — его цели. */
function toEnd(s: ReturnType<typeof newPlant>, seed = 0): DirectorRun {
  if (s.heads.letters) apply(db, s, { kind: 'letter', op: 'skipAll' });
  const scenario = s.scenario;
  const { from, to: deadline } = goalSpan(db, s);
  let to = deadline;
  if (to === undefined) throw new Error(`${scenario}: у сценария нет срока`);
  const contract = db.scenarios[scenario].firstDelivery ? firstDeliveryOf(s) : undefined;
  const day = (at: number) => Math.max(0, Math.ceil((at - from) / DAY));
  let qualification: number | undefined;
  let minCash = s.cash.balance;
  while (s.t < to) {
    apply(db, s, { kind: 'advance', seconds: Math.min(DAY, to - s.t) });
    if (db.scenarios[scenario].inspection) to = goalSpan(db, s).to ?? to;
    if (contract) {
      if (qualification === undefined && Object.values(s.assets).some(a => a.type === 'eq.encapsulator' && !a.path && a.recs.some(r => r.work === 'qual'))) qualification = day(s.t);
      minCash = Math.min(minCash, s.cash.balance);
      to = deliveryCompletedAt(s, contract) ?? to;
    }
  }
  const g = goalsNow(db, s);
  const result: DirectorRun = { seed, main: g.goals.filter(x => !x.goal.top).every(x => x.met), top: g.goals.every(x => x.met), values: g.goals.map(x => x.v) };
  if (contract) {
    const product = db.skus[contract.delivery.sku].product;
    const project = Object.values(s.portfolio?.projects ?? {}).find(p => p.product === product && p.stage !== 'stopped');
    const at = deliveryCompletedAt(s, contract);
    const waiting = Object.values(s.batches).filter(b => b.product === product && !['released', 'rejected', 'cancelled'].includes(b.status));
    result.capsules = {
      qualification, transfer: project?.stage === 'done' ? day(project.since) : undefined, delivery: at === undefined ? undefined : day(at),
      stage: project?.stage, shipped: g.goals.find(x => x.goal.kind === 'firstDelivery')?.v ?? 0,
      waiting: waiting.map(b => ({ phase: b.phase ?? b.status, materials: b.short?.map(m => m.material) ?? [] })),
      minCash, findings: check(db, s),
    };
  }
  return result;
}

if (import.meta.main) {
  const arg = (k: string) => {
    const i = process.argv.indexOf(`--${k}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const seeds = Number(arg('seeds') ?? 20);
  const first = Number(arg('seed-start') ?? 1);
  const carry = process.argv.includes('--carry');
  const bounded = (sc: Scenario | undefined) => sc?.days !== undefined || sc?.firstDelivery !== undefined || sc?.inspection !== undefined;
  const list = arg('scenario') ? [arg('scenario')!] : Object.values(db.scenarios)
    .filter(x => x.campaign !== undefined && bounded(x) && (!carry || bounded(nextScenario(db, x.id))))
    .map(x => x.id);
  for (const id of list) {
    const t0 = performance.now();
    const runs = Array.from({ length: seeds }, (_, i) => direct(id, i + first, carry));
    const share = (f: (r: DirectorRun) => boolean) => Math.round((100 * runs.filter(f).length) / runs.length);
    console.log(JSON.stringify({ scenario: id, carry, seeds, main: share(r => r.main), top: share(r => r.top), ms: Math.round(performance.now() - t0), runs: runs.map(r => [r.seed, r.main ? 1 : 0, r.top ? 1 : 0, ...r.values]),
      ...(runs.some(r => r.capsules) ? { capsules: runs.map(r => ({ seed: r.seed, ...r.capsules })) } : {}) }));
  }
}
