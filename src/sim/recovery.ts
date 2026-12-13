// Восстановление в кампании. Переносы до комплектовки и ускорение поставок.
// Даты из журнала и прогноза. Изменяемый завод и данные двойника сюда не передаются.
import { type ContentDb, DEPTS } from '../content/types';
import { DAY, momentOf } from '../engine/core/calendar';
import { type Change, type Forecast, forecast } from '../engine/plan/schedule';
import { partType, wearAt } from '../engine/maint';
import { pendingOf, rosterFrom, scheduleOn } from '../engine/shifts';
import { emptyRecovery, fastOffer, spareBalance, validRecovery } from '../engine/plan/recoveryDraft';
import { editInFrozen, priceOf } from '../engine/plan/price';
import type { PlantState, RecoveryPlan } from '../engine/types';
import { disruptionOf, type Signal } from './disruption';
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
  draft?: { change: Change; plan: Forecast; jobs: Jobs }, signal?: Signal) {
  const previous = new Map<string, number>();
  for (const { d } of s.journal) {
    if (d.kind !== 'shift') continue;
    if (d.notBefore === s.batches[d.batch]?.notBefore && d.from < d.notBefore) previous.set(d.batch, d.from);
    else previous.delete(d.batch);
  }
  const risk = new Set(jobs.uncovered.map(x => x.sku));
  const waiting = jobs.rows.filter(r => r.status === 'waiting' && r.material).map(r => ({ id: r.id, material: r.material! }));
  const incident = signal && disruptionOf(db, s, base, signal);
  const related = new Set(incident?.related);
  const order = signal?.event.kind === 'orderRisk';
  const priority = (id: string) => Number(related.has(id));
  const choices = jobs.rows.filter(r => r.status === 'reserved' && r.notBefore > s.t &&
    (!order || related.has(r.id) || draft?.change.batch === r.id)).map(r => ({
    key: r.id, start: Math.max(s.t, previous.get(r.id) ?? s.t), batch: r.id, sku: r.sku, approved: r.notBefore, due: r.due, order: r.goal?.kind === 'order' ? r.goal.order : undefined,
    risk: !!r.late || (!!r.sku && risk.has(r.sku)), previous: previous.get(r.id),
  })).sort((a, b) => priority(a.batch) - priority(b.batch) || Number(b.risk) - Number(a.risk) || Number(b.previous !== undefined) - Number(a.previous !== undefined));
  // Один подходящий комплект. Можно не занимать склад сразу, а сдвинуть срок на сутки.
  if (incident?.active && choices.length === 1) {
    const c = choices[0];
    const start = c.approved - DAY;
    if (start > s.t && start !== c.start) choices.push({ ...c, key: c.batch + '/day', start });
  }
  const common = { choices, waiting, before: jobs.uncovered, inDraft: !!draft, incident, selected };
  const pick = draft ? choices.find(c => c.batch === draft.change.batch && c.start === draft.change.notBefore)
    ?? choices.find(c => c.batch === draft.change.batch) : choices.find(c => c.key === selected) ?? choices[0];
  const first = bounds(db, s, base);
  function compare(pick: typeof choices[number]) {
    const change = draft?.change ?? { batch: pick.batch, notBefore: pick.start };
    const next = draft?.plan ?? forecast(db, s, [change]);
    const after = draft?.jobs ?? jobsOf(db, s, next);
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
    return { pick, change, obstacle, original: first.get(pick.batch) ?? {}, proposed: second.get(pick.batch) ?? {},
      later, after: after.uncovered, estimated: jobs.tail !== undefined && jobs.pub !== undefined };
  }
  // Только из извещения, не более двух вариантов рядом. Выбранное задание считаем один раз.
  const preview = pick && (draft || !incident || incident.active) ? compare(pick) : undefined;
  const options = incident?.active && !draft ? choices.slice(0, 2).map(c => {
    const x = preview?.pick === c ? preview : compare(c);
    return { key: c.key, start: c.start, batch: c.batch, sku: c.sku, end: x.proposed.end, was: x.original.end,
      later: x.later.length, short: x.after.reduce((total, r) => total + r.short, 0) };
  }) : [];
  return { ...common, preview, options };
}

export type RecoveryView = ReturnType<typeof recoveryView>;

// Одно расписание для всех решений. Подставляем только обещанные сроки поставщика.
// В отличие от прогона здесь нет ни платежей, ни хода времени.
export function combinedView(db: ContentDb, s: PlantState, base: Forecast, jobs: Jobs, plan: RecoveryPlan) {
  const key = JSON.stringify(plan);
  if (plan.at !== s.t || !emptyRecovery(plan) && !validRecovery(db, s, plan)) return { key, valid: false as const };
  const { shifts, fast } = plan;
  const pos = { ...s.pos };
  for (const x of fast) pos[x.po] = { ...pos[x.po], eta: x.eta };
  const policy = { ...s.policy };
  const edits = plan.measures ?? [];
  for (const m of edits) if (m.kind === 'overtime') policy[m.dept] = m.mode;
  const next = forecast(db, { ...s, pos, policy }, shifts);
  const after = jobsOf(db, s, next);
  const first = bounds(db, s, base);
  const second = bounds(db, s, next);
  const changed = new Set(shifts.map(x => x.batch));
  const dates = shifts.map(x => ({
    ...x, sku: s.batches[x.batch].sku, was: first.get(x.batch)?.end, end: second.get(x.batch)?.end,
  }));
  const later = jobs.rows.flatMap(({ id }) => {
    const was = first.get(id)?.end;
    const end = second.get(id)?.end;
    return !changed.has(id) && was !== undefined && (end === undefined || end > was)
      ? [{ batch: id, delay: end === undefined ? undefined : end - was }] : [];
  });
  const available = jobs.rows.filter(r => !changed.has(r.id) && r.status === 'reserved' && r.notBefore > s.t)
    .map(r => ({ batch: r.id, from: r.notBefore, sku: r.sku }));
  const offers = Object.values(s.pos).flatMap(po => {
    if (po.status !== 'ordered' || fast.some(x => x.po === po.id)) return [];
    const x = fastOffer(db, s, po.id);
    return x ? [{ offer: x, supplier: po.supplier, materials: po.lines.map(l => l.material) }] : [];
  });
  const edit = { changes: shifts };
  const day = momentOf(s.start, s.t).day;
  const roles = [...new Set(db.scenarios[s.scenario].staff.map(x => x.role))].filter(id => !db.roles[id].same);
  const people = Object.values(s.people).filter(p => !p.quit).map(p => ({
    person: p.id, tab: p.tab, role: p.role, current: scheduleOn(p, day),
    transfer: !pendingOf(s, p) && !edits.some(m => m.kind === 'roster' && m.person === p.id),
    roles: edits.some(m => m.kind === 'also' && m.person === p.id) ? [] : roles.filter(id => id !== p.role && !p.also?.includes(id)),
  }));
  const hours = DEPTS.filter(d => !edits.some(m => m.kind === 'overtime' && m.dept === d))
    .map(dept => ({ dept, from: s.policy[dept] }));
  const balance = spareBalance(db, s, edits);
  const parts = Object.values(s.parts).flatMap(pt => {
    if (pt.state !== 'ok' || pt.task || pt.plan) return [];
    const type = partType(db, pt);
    const { machine, type: part, of, installed } = pt;
    const selected = edits.some(m => m.kind === 'maintain' && m.machine === machine && m.part === part);
    const free = balance.get(type.spare) ?? 0;
    if (!selected && free < 1) return [];
    return [{ machine, part, of, installed, spare: type.spare, free, selected, duration: type.replace, wear: wearAt(type, pt.done) }];
  }).sort((a, b) => b.wear - a.wear);
  return { key, valid: true as const, available, offers, dates, later, people, hours, parts, transferDay: rosterFrom(day),
    fee: fast.reduce((total, x) => total + x.fee, 0),
    price: editInFrozen(db, s, edit) ? priceOf(db, s, base, next, edit) : undefined,
    before: jobs.uncovered, after: after.uncovered, estimated: after.tail !== undefined && after.pub !== undefined };
}
