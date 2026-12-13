import { version } from '../../package.json';
import { compareFlow } from '../../src/engine/plan/flow';
import { type Incident, type Snapshot, reviewRecovery } from '../../src/engine/plan/recovery';
import { input, plan as sales } from './flow';

export function savedPlan(): Snapshot {
  const plan = compareFlow(input).best!;
  return {
    salesVersion: sales.salesVersion, input, now: 6, frozenUntil: 12, editCost: 3,
    approved: plan.details.map(({ id, from }) => ({ id, from })),
    receipts: [{ id: 'initial', format: 'A', at: 0, units: 3 }, { id: 'delivery', format: 'B', at: 6, units: 2 }],
  };
}

export const events: Incident[] = [
  { kind: 'absence', person: 'S2', from: 7, to: 10 },
  { kind: 'delay', receipt: 'delivery', until: 9 },
  { kind: 'outage', from: 8, to: 11 },
];

if (import.meta.main) {
  const snapshot = savedPlan();
  if (process.argv[2] !== undefined) snapshot.editCost = Number(process.argv[2]);
  console.log(JSON.stringify({ version, snapshot, runs: events.map(e => reviewRecovery(snapshot, e)) }, null, 2));
}
