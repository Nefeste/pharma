// Восстановление в кампании. Утверждённый план и один перенос до комплектовки.
// Даты из журнала и прогноза. Изменяемый завод и данные двойника сюда не передаются.
import type { ContentDb } from '../content/types';
import { type Change, type Forecast, forecast } from '../engine/plan/schedule';
import type { PlantState } from '../engine/types';
import { type Jobs, jobsOf } from './jobs';

function bounds(db: ContentDb, s: PlantState, f: Forecast) {
  const times = new Map<string, { kit?: number; end?: number }>();
  for (const b of f.bars) {
    if (!b.batch || (b.kind !== 'kit' && b.kind !== 'stage')) continue;
    const row = times.get(b.batch) ?? {};
    if (b.kind === 'kit' && !b.pack) {
      // Полоса включает ожидание смены. Для карточки нужен час начала работы.
      row.kit = b.from;
      for (const w of f.why[b.batch] ?? []) {
        if ((w.why === 'shift' || w.why === 'hours') && w.bar === 'kit') row.kit = Math.max(row.kit, w.at);
      }
    }
    if (b.kind === 'stage' && b.stage === db.recipes[s.batches[b.batch].recipe].stages.at(-1)?.id) row.end = b.to;
    times.set(b.batch, row);
  }
  return times;
}

export function recoveryView(db: ContentDb, s: PlantState, base: Forecast, jobs: Jobs, selected: string,
  draft?: { change: Change; plan: Forecast; jobs: Jobs }) {
  const previous = new Map<string, number>();
  for (const { d } of s.journal) {
    if (d.kind !== 'shift') continue;
    if (d.notBefore === s.batches[d.batch]?.notBefore && d.from < d.notBefore) previous.set(d.batch, d.from);
    else previous.delete(d.batch);
  }
  const risk = new Set(jobs.uncovered.map(x => x.sku));
  const waiting = jobs.rows.filter(r => r.status === 'waiting' && r.material).map(r => ({ id: r.id, material: r.material! }));
  const choices = jobs.rows.filter(r => r.status === 'reserved' && r.notBefore > s.t).map(r => ({
    batch: r.id, sku: r.sku, approved: r.notBefore, due: r.due, order: r.goal?.kind === 'order' ? r.goal.order : undefined,
    risk: !!r.late || (!!r.sku && risk.has(r.sku)), previous: previous.get(r.id),
  })).sort((a, b) => Number(b.risk) - Number(a.risk) || Number(b.previous !== undefined) - Number(a.previous !== undefined));
  const pick = choices.find(c => c.batch === (draft?.change.batch ?? selected)) ?? (draft ? undefined : choices[0]);
  const common = { choices, waiting, before: jobs.uncovered, inDraft: !!draft };
  if (!pick) return { ...common, preview: undefined };

  const change = draft?.change ?? { batch: pick.batch, notBefore: Math.max(s.t, pick.previous ?? s.t) };
  const next = draft?.plan ?? forecast(db, s, [change]);
  const after = draft?.jobs ?? jobsOf(db, s, next);
  const first = bounds(db, s, base);
  const second = bounds(db, s, next);
  const later: { batch: string; delay?: number }[] = [];
  for (const row of jobs.rows) {
    if (row.id === pick.batch) continue;
    const a = first.get(row.id)?.end;
    const b = second.get(row.id)?.end;
    if (a !== undefined && (b === undefined || b > a)) later.push({ batch: row.id, delay: b === undefined ? undefined : b - a });
  }
  const reasons = next.why[pick.batch] ?? [];
  const obstacle = reasons.find(w => w.why === 'repair' || w.why === 'unfit' || w.why === 'visit')
    ?? reasons.find(w => w.why === 'hours' || w.why === 'shift' || w.why === 'room' || w.why === 'kitting');
  const preview = { pick, change, obstacle, original: first.get(pick.batch) ?? {}, proposed: second.get(pick.batch) ?? {},
    later, after: after.uncovered, estimated: jobs.tail !== undefined && jobs.pub !== undefined };
  return { ...common, preview };
}

export type RecoveryView = ReturnType<typeof recoveryView>;
