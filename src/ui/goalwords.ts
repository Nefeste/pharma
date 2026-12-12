// Цели сценария словами (Б9; геймдизайн, §15.1): что требует цель и что видно сейчас — без оценок игрока (§26.1).
import type { Goal } from '../content/types';
import { momentOf, type Ymd } from '../engine/core/calendar';
import { money, pctText, T } from '../i18n';

/** Что требует цель; цель с даты — «с» этой даты (`start` — начало партии). */
export function goalText(g: Goal, start: Ymd): string {
  const w = T.campaign.goal;
  if (g.kind === 'inspectionClosed' || g.kind === 'inspectionCritical' || g.kind === 'warehouseMixups') return w[g.kind];
  if (g.kind === 'firstDelivery') return w.firstDelivery(g.v);
  const what =
    g.kind === 'capsuleOee' ? w.capsuleOee(pctText(g.v, g.v % 100 === 0 ? 0 : 2)) :
      g.kind === 'released' ? w.released(g.v) : g.kind === 'otif' ? w.otif(pctText(g.v)) : g.kind === 'cash' ? w.cash(money(g.v)) : g.kind === 'missDays' ? w.missDays(g.v) : g.kind === 'noRepeat' ? w.noRepeat(g.v) : w.lateDevs(g.v);
  if (g.from === undefined) return what;
  const m = momentOf(start, g.from).date;
  return w.since(T.date.full(m.d, T.date.months[m.m - 1], m.y), what);
}

/** Число цели словами: серии и отклонения — штуки, доля — проценты, касса — рубли; нечего считать — «ещё нет». */
export function goalValueText(g: Goal, v: number | undefined): string {
  if (g.kind === 'inspectionClosed') return v === undefined ? T.inspection.pending : v ? T.inspection.passed : T.inspection.failed;
  if (g.kind === 'inspectionCritical' && v === undefined) return T.inspection.pending;
  if (g.kind === 'warehouseMixups' && v === undefined) return T.inspection.noData;
  if (g.kind === 'capsuleOee') return v === undefined ? T.campaign.capsuleOee.none : pctText(v, 2);
  if (v === undefined) return T.campaign.none;
  return g.kind === 'otif' ? pctText(v) : g.kind === 'cash' ? money(v) : String(v);
}
