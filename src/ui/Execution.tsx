import { useState } from 'react';
import type { Ymd } from '../engine/core/calendar';
import type { Range } from '../engine/plan/run';
import type { RecoveryMeasure } from '../engine/types';
import { dayText, durText, money, named, num, priceText, T, whenText } from '../i18n';
import type { GanttView } from '../sim/plan';
import { db } from './db';

type Reports = NonNullable<GanttView['executions']>;
type Report = Reports[number];
type Format = (n: number) => string;

const job = (batch: string) => T.gantt.order(Number(batch.slice(1)));
const delta = (n: number, f: Format = durText) => (n < 0 ? '−' : n > 0 ? '+' : '') +
  (f === durText && n && Math.abs(n) < 60 ? Math.abs(n) + ' ' + T.execution.sec : f(Math.abs(n)));
const band = (r: Range, f: Format) => r[0] === r[2] ? f(r[1]) : f(r[0]) + ' … ' + f(r[2]);
const state = (e: Report) => !e.final ? T.execution.live : e.facts.at < e.until ? T.execution.revised : T.execution.closed;

function measure(m: RecoveryMeasure) {
  if (m.kind === 'maintain') return m.machine + ' · ' + named(db?.spares[m.spare]?.name, m.part);
  if (m.kind === 'overtime') return T.morning.depts[m.dept] + ' · ' + T.ref.modes[m.mode];
  return T.journal.tab(m.tab) + ' · ' + (m.kind === 'also' ? named(db?.roles[m.role]?.name, m.role)
    : named(db?.shifts[m.shift]?.name, m.shift) + ' · ' + dayText(m.from));
}

function Summary({ e }: { e: Report }) {
  const t = T.execution;
  const { facts: a, prediction: p } = e;
  const done = e.final && a.at === e.until;
  const row = (label: string, actual: number | undefined, range: Range | undefined, fmt: Format) => {
    const diff = done && range && actual !== undefined ? actual - range[1] : undefined;
    const outside = done && range && actual !== undefined && (actual < range[0] || actual > range[2]);
    return <tr>
      <td>{label}</td><td>{range ? fmt(range[1]) : '—'}</td>
      <td>{range ? band(range, fmt) : '—'}</td><td><b>{actual === undefined ? '—' : fmt(actual)}</b></td>
      <td>{diff === undefined ? '—' : delta(diff, fmt)}{outside && <div className="warn">{t.outside}</div>}</td>
    </tr>;
  };
  const sales = done && p?.sales && a.sales ? [...new Set([...Object.keys(p.sales), ...Object.keys(a.sales)])].map(id => {
    const before = p.sales?.[id], after = a.sales?.[id];
    return { id, before: before?.qty ?? 0, after: after?.qty ?? 0, diff: (after?.value ?? 0) - (before?.value ?? 0) };
  }).filter(r => r.diff || r.before !== r.after).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)) : [];
  return <section data-test="execution-summary">
    <b>{p ? t.reference : t.noRun}</b>
    {!done && <span className="warn">{e.final ? t.interrupted : t.pending}</span>}
    <table className="grid">
      <thead><tr><th/><th>{t.forecast}</th><th>{t.limits}</th><th>{done ? t.actual : t.current}</th><th>{t.error}</th></tr></thead>
      <tbody>
        {row(T.policies.metric.released, a.released, p?.released, n => String(n))}
        {row(T.recovery.cash, a.cash, p?.cash, money)}
        {row(T.recovery.margin, a.margin, p?.margin, money)}
        {row(T.recovery.ot, a.ot, p?.ot, durText)}
      </tbody>
    </table>
    {sales.length > 0 && <details data-test="execution-sales">
      <summary>{t.sales} · {money(a.margin! - p!.margin![1], true)}</summary>
      <small>{t.salesNote}</small>
      <table className="grid"><thead><tr><th/><th>{t.packs}</th><th>{t.contribution}</th></tr></thead>
        <tbody>{sales.map(r => <tr key={r.id}><td>{named(db?.skus[r.id]?.name, r.id)}</td>
          <td>{num(r.before)} → {num(r.after)}</td><td>{delta(r.diff, priceText)}</td></tr>)}</tbody>
      </table>
    </details>}
    {p && <div className="execution-effect">
      <b>{t.effect}</b>
      <span>{T.recovery.cash} · {money(p.effect.cash[1], true)}</span>
      <span>{T.recovery.margin} · {p.effect.margin ? money(p.effect.margin[1], true) : '—'}</span>
      <span>{T.recovery.ot} · {delta(p.effect.overtime[1])}</span>
      <small>{t.note}</small>
    </div>}
  </section>;
}

function Jobs({ e, when }: { e: Report; when: Format }) {
  const [selected, select] = useState('');
  const t = T.execution;
  const shifted = new Set(e.plan.shifts.map(r => r.batch));
  const rows = e.jobs.map((j, i) => ({ ...j, ...e.facts.jobs[i], planned: j.stages.at(-1)?.to, moved: shifted.has(j.batch) }))
    .sort((a, b) => Number(b.moved) - Number(a.moved));
  const pick = rows.find(j => j.batch === selected) ?? rows[0];
  if (!pick) return null;
  const stops = pick.rows.flatMap(r => r.stops ?? []);
  return <section data-test="execution-jobs">
    <b>{t.jobs}</b>
    <table className="grid">
      <thead><tr><th>{t.stageReview}</th><th>{t.prior}</th><th>{t.quick}</th><th>{t.twin}</th><th>{t.actual}</th><th>{t.error} · {t.quick}</th></tr></thead>
      <tbody>{rows.map(j => {
        const estimate = e.prediction?.bulk[j.batch];
        const diff = j.end !== undefined && j.planned !== undefined ? j.end - j.planned : undefined;
        return <tr key={j.batch}>
          <td><button type="button" data-test={'execution-' + j.batch} aria-pressed={j === pick} className={j === pick ? 'on' : ''}
            onClick={() => select(j.batch)}>{job(j.batch)}</button>{j.moved && ' · ' + t.shifts}</td>
          <td>{j.previous === undefined ? '—' : when(j.previous)}</td>
          <td>{j.planned === undefined ? '—' : when(j.planned)}</td>
          <td title={estimate && band(estimate, when)}>{estimate ? when(estimate[1]) : '—'}</td>
          <td>{j.end !== undefined ? when(j.end) : j.status === 'cancelled' ? t.cancelled : j.planned !== undefined && j.planned < e.facts.at ? t.late : t.notReady}</td>
          <td><span className={diff && diff > 0 ? 'warn' : ''}>{diff === undefined ? '—' : delta(diff)}</span></td>
        </tr>;
      })}</tbody>
    </table>
    <b>{t.stageReview} · {job(pick.batch)}</b>
    {pick.end !== undefined && pick.previous !== undefined &&
      <span>{t.vsPrior} · {delta(pick.end - pick.previous)}</span>}
    {pick.end !== undefined && e.prediction?.bulk[pick.batch] &&
      <span>{t.vsTwin} · {delta(pick.end - e.prediction.bulk[pick.batch][1])}</span>}
    <small>{t.explain}</small>
    {!!pick.rows.length && <table className="grid" data-test="execution-stages">
      <thead><tr><th>{t.stage}</th><th>{t.gap}</th><th>{t.work}</th><th>{t.total}</th></tr></thead>
      <tbody>{pick.rows.map((r, i) => <tr key={i}>
        <td>{T.stages[r.stage] ?? r.stage}</td><td>{delta(r.gap)}</td><td>{delta(r.work)}</td><td>{delta(r.gap + r.work)}</td>
      </tr>)}</tbody>
    </table>}
    {(pick.end === undefined || !pick.rows.length || pick.rows.length < pick.stages.length) && <small>{t.incomplete}</small>}
    {pick.wait && <div>{t.wait} · {T.wait[pick.wait.why]} · {when(pick.wait.from)} — {when(pick.wait.to)} · {durText(pick.wait.to - pick.wait.from)}</div>}
    {stops.map((r, i) => <div key={i}>{t.stop} · {r.part} · {when(r.from)} — {when(r.to)}</div>)}
    <small>{pick.wait || stops.length ? t.evidence : t.unknown}</small>
  </section>;
}

export function ExecutionReview({ reports, start }: { reports: Reports; start: Ymd }) {
  const [index, setIndex] = useState(0);
  const e = reports[index] ?? reports[0];
  const { facts: a, plan, prediction: p } = e;
  const t = T.execution;
  const when = (n: number) => whenText(start, n);
  const shifted = e.jobs.flatMap((j, i) => {
    const due = j.stages.at(-1)?.to;
    if (!plan.shifts.some(r => r.batch === j.batch) || due === undefined || due > a.at) return [];
    return [(a.jobs[i].end ?? Infinity) <= due];
  });
  const due = a.orders.filter(status => status && status !== 'open');
  return <div className="recovery execution" data-test="execution">
    <div className="recovery-wait">
      <select aria-label={t.choose} data-test="execution-pick" value={index} onChange={ev => setIndex(Number(ev.target.value))}>
        {reports.map((r, i) => <option value={i} key={i}>{r.name ?? t.choose} · {when(r.plan.at)}</option>)}
      </select>
      <b>{state(e)}</b><span>{when(plan.at)} — {when(e.until)}</span>
      <small>{t.actual} · {when(a.at)}</small>
    </div>
    <Summary e={e}/>
    <div className="recovery-grid">
      <section data-test="execution-actions">
        <b>{t.actions} · {t.paid} {priceText(e.fee)}</b>
        {shifted.length > 0 && <span>{t.completed} · {shifted.filter(Boolean).length}/{shifted.length}</span>}
        {plan.shifts.map(r => {
          const i = e.jobs.findIndex(j => j.batch === r.batch);
          const result = a.jobs[i];
          const previous = e.jobs[i]?.previous;
          return <div key={r.batch}>{job(r.batch)} · {when(r.from)} → {when(r.notBefore)}
            {result?.notBefore !== r.notBefore && ' · ' + t.status.changed}
            {result?.end !== undefined && previous !== undefined &&
              <div>{t.vsPrior} · {delta(result.end - previous)}</div>}
          </div>;
        })}
        {plan.fast.map((r, i) => {
          const f = a.deliveries[i];
          return <div key={r.po}>{r.po} · {priceText(r.fee)} · {when(r.eta)} → {f.came !== undefined ? when(f.came)
            : f.status === 'cancelled' ? t.cancelled : a.at > r.eta ? t.late : t.ordered}</div>;
        })}
        {plan.measures?.map((m, i) => <div key={i}>{T.recovery[m.kind]} · {measure(m)} · <b>{t.status[a.measures[i]]}</b></div>)}
      </section>
      <section>
        <b>{due.length === 0 ? t.orders : t.orderResult + ' ' + due.filter(s => s === 'shipped').length + '/' + due.length}</b>
        {!e.orders.length && <span>{t.noOrders}</span>}
        {e.orders.map(({ order, due }, i) => {
          const estimate = p?.orders.find(o => o.order === order);
          const impact = p?.effect.orders.find(o => o.order === order);
          return <div key={order}><b>{order}</b> · {when(due)} · {a.orders[i] ? t.status[a.orders[i]] : t.missing}
            {p && estimate && <div className="muted">{T.recovery.risk} · {T.plan.fails(estimate.fails, p.seeds)}
              {!!impact?.saved && ' · ' + T.recovery.saved + ' ' + T.recovery.count(impact.saved, p.seeds)}
              {!!impact?.lost && ' · ' + T.recovery.lost + ' ' + T.recovery.count(impact.lost, p.seeds)}</div>}
          </div>;
        })}
      </section>
    </div>
    <Jobs key={index} e={e} when={when}/>
  </div>;
}
