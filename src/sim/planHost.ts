// Прогон плана в своём потоке (docs/specs/2026-10-plan-run.md, «Второй поток»): снимок строкой — в состояние, каждый
// вариант — на всех зёрнах (src/engine/plan/run.ts), ход — после каждого зерна (Б5г), итог варианта — как только
// готов. Без привязки к виду потока: Web Worker окна (planWorker.ts), `worker_threads` в тестах — у каждого своя тонкая
// обёртка.
import type { ContentDb } from '../content/types';
import { pairedDelay, pairedImpact, type PlanImpact, runPlan, type SeedOut, summarize } from '../engine/plan/run';
import { foreign } from '../engine/seats';
import { validRecovery } from '../engine/plan/recoveryDraft';
import { fromSave } from '../engine/save';
import { labels } from './plan';
import type { FromPlan, ToPlan } from './protocol';

export function planRun(db: ContentDb, msg: ToPlan, post: (m: FromPlan) => void) {
  const t0 = performance.now();
  try {
    const s = fromSave(db, msg.json);
    // Между запросом окна и снимком мог пройти ещё один шаг. Не выдаём отказ
    // за успешный вариант с нулевой разницей.
    for (const variant of msg.variants) {
      for (const cmd of variant) {
        if (cmd.kind === 'recoverPlan' && (foreign(s, cmd, db) || !validRecovery(db, s, cmd.plan))) throw new Error('planChanged');
      }
    }
    let base: SeedOut[] | undefined;
    msg.variants.forEach((variant, index) => {
      const t = performance.now();
      const seed = (k: number) => post({ kind: 'seed', id: msg.id, index, k, ms: Math.round(performance.now() - t) });
      const runs = runPlan(db, s, variant, { days: msg.days, seeds: msg.seeds }, seed);
      const sum = summarize(runs, msg.days);
      if (index === 0 && !variant.length) base = runs;
      let comparison: PlanImpact | undefined;
      if (base && variant.length === 1 && (index === 1 && variant[0].kind === 'shift' || variant[0].kind === 'recoverPlan')) {
        const impact = pairedImpact(base, runs);
        if (impact) {
          const delays: PlanImpact['delays'] = {};
          for (const { batch } of sum.batches) delays[batch] = pairedDelay(batch, base, runs).range;
          comparison = { ...impact, delays };
        }
      }
      const batches = labels(s, sum.batches.map(b => b.batch));
      post({ kind: 'variant', id: msg.id, index, at: s.t, sum, impact: comparison, batches, ms: Math.round(performance.now() - t) });
    });
    post({ kind: 'done', id: msg.id, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    post({ kind: 'error', id: msg.id, message: e instanceof Error ? e.message : String(e) });
  }
}
