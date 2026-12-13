import type { ContentDb } from '../../content/types';
import { fastQuote } from '../supply';
import type { PlantState, RecoveryPlan } from '../types';

export function fastOffer(db: ContentDb, s: PlantState, po: string) {
  const q = fastQuote(db, s, po);
  if ('why' in q) return;
  return { po, from: s.pos[po].eta, eta: q.eta, fee: q.net + q.vat };
}

// Сдвиг меняет только своё задание, ускорение — только свой заказ.
// При уникальных строках проверенные условия остаются в силе до исполнения.
export function validRecovery(db: ContentDb, s: PlantState, plan: RecoveryPlan) {
  const { at, shifts, fast } = plan;
  if (at !== s.t || !shifts.length && !fast.length ||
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
