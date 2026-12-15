import { type ContentDb, DEPTS } from '../../content/types';
import { momentOf } from '../core/calendar';
import { partType } from '../maint';
import { pendingOf, rosterFrom, scheduleOn } from '../shifts';
import { forecast } from './schedule';
import { fastQuote } from '../supply';
import type { PlantState, RecoveryMeasure, RecoveryPlan } from '../types';

export function fastOffer(db: ContentDb, s: PlantState, po: string) {
  const q = fastQuote(db, s, po);
  if ('why' in q) return;
  return { po, from: s.pos[po].eta, eta: q.eta, fee: q.net + q.vat };
}

export function spareBalance(db: ContentDb, s: PlantState, edits: RecoveryMeasure[]) {
  const left = new Map(Object.entries(s.spares).map(([id, r]) => [id, r.qty - r.reserved]));
  // Пока машина занята, замена уже запланирована, но запчасть ещё не в резерве.
  for (const p of Object.values(s.parts)) {
    if (!p.plan || p.task) continue;
    const id = partType(db, p).spare;
    left.set(id, (left.get(id) ?? 0) - 1);
  }
  for (const m of edits) if (m.kind === 'maintain') left.set(m.spare, (left.get(m.spare) ?? 0) - 1);
  return left;
}

export function validMeasures(db: ContentDb, s: PlantState, edits: RecoveryMeasure[]) {
  const day = momentOf(s.start, s.t).day;
  const seen = new Set<string>();
  const left = spareBalance(db, s, edits);
  return edits.every(m => {
    const id = m.kind + '/' + ('person' in m ? m.person : m.kind === 'overtime' ? m.dept : m.machine + '/' + m.part);
    if (seen.has(id)) return false;
    seen.add(id);
    switch (m.kind) {
      case 'also':
      case 'roster': {
        const p = s.people[m.person];
        if (!p || p.quit || p.tab !== m.tab) return false;
        if (m.kind === 'also') return m.role !== p.role && !p.also?.includes(m.role) &&
          db.scenarios[s.scenario].staff.some(x => x.role === m.role) && !db.roles[m.role].same;
        return !pendingOf(s, p) && m.current === scheduleOn(p, day) && m.current !== m.shift &&
          Object.hasOwn(db.shifts, m.shift) && m.from === rosterFrom(day);
      }
      case 'overtime':
        return DEPTS.includes(m.dept) && s.policy[m.dept] === m.from &&
          (m.mode === 'finish' || m.mode === 'need') && m.mode !== m.from;
      case 'maintain': {
        const pt = s.parts[m.machine + '/' + m.part];
        return pt?.state === 'ok' && pt.machine === m.machine && pt.type === m.part && pt.installed === m.installed &&
          !pt.plan && !pt.task && partType(db, pt).spare === m.spare && (left.get(m.spare) ?? -1) >= 0;
      }
      default: return false;
    }
  });
}

export function emptyRecovery(p: RecoveryPlan) {
  return !p.shifts.length && !p.fast.length && !p.measures?.length;
}

export function validRecovery(db: ContentDb, s: PlantState, plan: RecoveryPlan) {
  const { at, shifts, fast } = plan;
  if (at !== s.t || emptyRecovery(plan) || !validMeasures(db, s, plan.measures ?? []) ||
      new Set(shifts.map(x => x.batch)).size !== shifts.length ||
      new Set(fast.map(x => x.po)).size !== fast.length) return false;
  return shifts.every(({ batch, from, notBefore }) => {
    const b = s.batches[batch];
    return b?.status === 'reserved' && b.notBefore === from &&
      Number.isSafeInteger(notBefore) && notBefore >= at && notBefore < from;
  }) && fast.every(({ po, from, eta, fee }) => {
    const offer = fastOffer(db, s, po);
    return offer && offer.from === from && offer.eta === eta && offer.fee === fee;
  });
}

// Та же оценка в редакторе и в записи на момент утверждения.
export function quickRecovery(db: ContentDb, s: PlantState, plan: RecoveryPlan) {
  const { shifts, fast } = plan;
  const pos = { ...s.pos };
  for (const x of fast) pos[x.po] = { ...pos[x.po], eta: x.eta };
  const policy = { ...s.policy };
  const edits = plan.measures ?? [];
  for (const m of edits) if (m.kind === 'overtime') policy[m.dept] = m.mode;
  return forecast(db, { ...s, pos, policy }, shifts);
}
