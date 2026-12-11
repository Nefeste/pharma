// Д2. OEE капсулонаполнительной машины по законченным стадиям из досье серий.
import type { ContentDb, Id, RecipeStage } from '../content/types';
import { HOUR } from './core/calendar';
import { oee, type Oee } from './lean';
import { unitsPerHour } from './modes';
import type { Batch, PlantState, StageRecord } from './types';

type Work = { batch: Batch; record: StageRecord; stage: RecipeStage; machine: Id };

export interface CapsuleOee extends Oee {
  machine: Id;
  inv?: number;
  setup: number;
  downtime: number;
}

export function capsuleOee(db: ContentDb, s: PlantState, product: Id, from: number, until: number): CapsuleOee | undefined {
  const work: Work[] = [];
  for (const batch of Object.values(s.batches)) {
    const recipe = db.recipes[batch.recipe];
    const stage = recipe?.stages.find(st => st.equipment.includes('eq.encapsulator'));
    if (!stage) continue;
    for (const record of batch.records) {
      if (record.stage !== stage.id || record.start < from || record.end > until) continue;
      const machine = record.equipment.find(e => s.assets[e]?.type === 'eq.encapsulator') ??
        (stage.equipment.length === 1 && record.equipment.length === 1 ? record.equipment[0] : undefined);
      if (machine) work.push({ batch, record, stage, machine });
    }
  }
  const ordered = work.filter(w => w.batch.product === product).sort((a, b) => a.record.end - b.record.end || a.record.start - b.record.start);
  const machine = (ordered.find(w => w.batch.for?.kind === 'project') ?? ordered[0])?.machine;
  if (!machine) return undefined;

  const totals = { ideal: 0, run: 0, out: 0 };
  let good = 0;
  let setup = 0;
  let downtime = 0;
  for (const { record, stage, batch, machine: unit } of work) {
    if (unit !== machine) continue;
    const rate = unitsPerHour(stage, undefined);
    if (!rate || record.ipc.length === 0) continue;
    const elapsed = record.end - record.start;
    const stopped = Math.min(elapsed, (record.stops ?? []).reduce((n, stop) => n + stop.to - stop.from, 0));
    const prepared = Math.min(stage.time.setup, elapsed - stopped);
    const nominal = (seconds: number) => Math.floor((rate * seconds) / HOUR);
    const running = nominal(elapsed - stopped - prepared);
    const { units, mass } = db.recipes[batch.recipe].batch;
    const produced = Math.min(running, Math.floor((record.out * units) / mass));
    totals.ideal += nominal(elapsed);
    totals.run += running;
    totals.out += produced;
    if (record.ipc.every(m => m.pass)) good += produced;
    setup += prepared;
    downtime += stopped;
  }
  const value = oee(totals, good);
  const inv = s.assets[machine]?.inv;
  return value && { ...value, machine, ...(inv === undefined ? {} : { inv }), setup, downtime };
}
