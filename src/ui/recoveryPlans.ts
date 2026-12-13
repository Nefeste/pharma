import type { RecoveryPlan } from '../engine/types';
import type { SavedRecovery } from './store';

export const PLAN_LIMIT = 3;
export const NAME_LIMIT = 32;

// Варианты лежат рядом с камерой в шапке конкретной ячейки. Проверка ресурсов
// остаётся в потоке расчёта и повторяется перед применением.
export function restorePlans(raw: unknown): SavedRecovery[] {
  if (!Array.isArray(raw)) return [];
  const rows: SavedRecovery[] = [];
  for (const item of raw.slice(0, PLAN_LIMIT)) {
    const p: RecoveryPlan = item?.plan;
    if (typeof item?.name !== 'string' || !item.name.trim() || item.name.length > NAME_LIMIT ||
        rows.some(x => x.name === item.name) || !Number.isSafeInteger(p?.at) ||
        !Array.isArray(p.shifts) || !p.shifts.every(x => typeof x?.batch === 'string' && Number.isSafeInteger(x.from) && Number.isSafeInteger(x.notBefore)) ||
        !Array.isArray(p.fast) || !p.fast.every(x => typeof x?.po === 'string' && [x.from, x.eta, x.fee].every(Number.isSafeInteger)) ||
        (p.measures !== undefined && (!Array.isArray(p.measures) || !p.measures.every(m =>
          m && typeof m === 'object' && ['also', 'roster', 'maintain', 'overtime'].includes(m.kind) &&
          Object.values(m).every(v => typeof v === 'string' || Number.isSafeInteger(v)))))) continue;
    rows.push({ name: item.name, plan: p });
  }
  return rows;
}

export function canSave(plans: SavedRecovery[], name: string, plan: RecoveryPlan) {
  return !!name.trim() && name.trim().length <= NAME_LIMIT && plans.length < PLAN_LIMIT &&
    !plans.some(r => r.name === name.trim() || JSON.stringify(r.plan) === JSON.stringify(plan));
}
