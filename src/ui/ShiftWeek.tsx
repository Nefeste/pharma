import { useState } from 'react';
import { DAY, HOUR, momentOf } from '../engine/core/calendar';
import { clock, dayText, named, num, pctText, T, whenText } from '../i18n';
import type { ShiftWeekView } from '../sim/shiftWeek';
import { db } from './db';
import type { Actions, Hud } from './store';

type Props = { hud: Hud; actions: Actions };
type Report = Props & { v: ShiftWeekView };
type Row = ShiftWeekView['shifts'][number];
const key = (r: Pick<Row, 'shift' | 'from'>) => r.from + '/' + r.shift;
const pct = (value?: number) => value === undefined ? '—' : pctText(value, 1);
const date = (hud: Hud, t: number) => whenText(hud.start, t).split(' ')[0];
const shift = (id: string) => named(db?.shifts[id]?.name, id);

function Comparison({ hud, v }: Report) {
  const w = T.shiftWeek;
  const [chosen, pick] = useState<string>();
  const [ref, setRef] = useState<string>();
  const a = v.shifts.find(r => key(r) === chosen) ?? v.shifts.at(-1);
  if (!a) return <section>{w.empty}</section>;
  const others = v.shifts.filter(r => r !== a);
  const b = others.find(r => key(r) === ref) ?? others.at(-1);
  const several = v.shifts.some((t, i) => i > 0 && Math.floor(t.to / DAY) === Math.floor(v.shifts[i - 1].to / DAY));
  const peak = Math.max(1, ...v.shifts.flatMap(r => [r.fact, r.plan]));
  const label = (r: Row) => shift(r.shift) + ' · ' + whenText(hud.start, r.from) + ' – ' + whenText(hud.start, r.to);
  const metric = (name: string, x?: number, y?: number, share = false) => {
    const fmt = (n?: number) => n === undefined ? '—' : share ? pctText(n, 2) : num(n);
    const diff = x !== undefined && y !== undefined ? x - y : undefined;
    return <tr><th scope="row">{name}</th><td>{fmt(x)}</td><td>{fmt(y)}</td>
      <td>{diff === undefined ? '—' : (diff > 0 ? '+' : '') + (share ? num(diff / 100, 2) + ' ' + w.points : num(diff))}</td></tr>;
  };
  const effort = (r?: Row) => r?.crew?.need ? num(r.crew.here / HOUR, 2) + ' / ' + num(r.crew.need / HOUR, 2) : '—';
  const time = (t: number) => clock(momentOf(hud.start, t).sec);
  return <section className="week-packs">
    <div className="shift-cap"><b>{w.closed}</b><span>{w.key}</span></div>
    <div className="shift-bars week-bars">
      {v.days.flatMap(d => {
        const rows = v.shifts.filter(r => r.to >= d.from && r.to < d.from + DAY);
        return rows.length ? rows.map(r =>
          <button type="button" key={key(r)} data-test="week-bar" aria-pressed={a === r} title={label(r)}
            className={a === r ? 'current' : ''} onClick={() => { if (r === b) setRef(key(a)); pick(key(r)); }}>
            {date(hud, r.to)}{several && <span>{time(r.to)}</span>}
            <span className="shift-column" aria-hidden="true">
              <i style={{ height: 100 * r.fact / peak + '%' }} />
              {r.plan > 0 && <em style={{ bottom: 100 * r.plan / peak + '%' }} />}
            </span>
            <b className={r.fact < r.plan ? 'warn' : ''}>{num(r.fact)}</b><span>{r.plan ? num(r.plan) : '—'}</span>
          </button>) : [<div key={d.from}><span>{date(hud, d.from)}</span>—</div>];
      })}
    </div>
    <div className="week-selected" data-test="week-selected">{label(a)}{!a.plan && ' · ' + T.shiftDesk.noPlan}</div>
    {b ? <label className="shift-cap">{w.reference}
      <select data-test="week-ref" value={key(b)} onChange={e => setRef(e.currentTarget.value)}>
        {others.map(r => <option key={key(r)} value={key(r)}>{label(r)}</option>)}
      </select>
    </label> : <div>{w.single}</div>}
    <table data-test="week-table">
      <thead><tr><th/><th>{whenText(hud.start, a.to)}</th><th>{b ? whenText(hud.start, b.to) : '—'}</th><th>{w.diff}</th></tr></thead>
      <tbody>
        {metric(T.shiftDesk.packed, a.fact, b?.fact)}
        {metric(T.shiftDesk.plan, a.plan || undefined, b?.plan || undefined)}
        {metric(w.target, a.attainment, b?.attainment, true)}
        {metric(w.rate, a.rate, b?.rate)}
        {metric(w.coverage, a.coverage, b?.coverage, true)}
        <tr><th scope="row">{w.effort}</th><td>{effort(a)}</td><td>{effort(b)}</td><td>—</td></tr>
      </tbody>
    </table>
    <small>{w.basis}</small>
    {a.hours?.length ? <details><summary>{w.hours} · {date(hud, a.from)}</summary>
      <div className="shift-bars">{a.hours.map((h, i) => <div key={i}><span>{time(a.from + i * HOUR)}</span><b>{num(h)}</b></div>)}</div>
    </details> : null}
  </section>;
}

function Quality({ hud, v, actions }: Report) {
  const [selected, select] = useState<number>();
  const w = T.shiftWeek;
  const day = v.days.find(d => d.from === selected && d.batches.length) ?? v.days.filter(d => d.batches.length).at(-1);
  return <section>
    <div className="shift-cap"><b>{w.rft}</b><strong>{pct(v.rft)}{v.count > 0 && ' · ' + v.clean + '/' + v.count}</strong></div>
    <div className="shift-cap muted">{w.releases}<span>{w.today}</span></div>
    <div className="week-plot">
      <svg viewBox="0 0 700 110" preserveAspectRatio="none" aria-hidden="true">
        {v.days.map(({ rft }, i) => {
          if (rft === undefined) return null;
          const prev = v.days[i - 1]?.rft;
          const x = 50 + i * 100;
          const y = 100 - rft * 0.009;
          return <g key={i}>
            {prev !== undefined && <line x1={x - 100} y1={100 - prev * 0.009} x2={x} y2={y}/>}
            <line x1={x} y1={y} x2={x} y2={y} strokeLinecap="round" vectorEffect="non-scaling-stroke" style={{ strokeWidth: day === v.days[i] ? 10 : 7 }}/>
          </g>;
        })}
      </svg>
      {v.days.map(d => <button key={d.from} type="button" data-test="week-day" disabled={!d.batches.length}
        aria-pressed={day === d} onClick={() => select(d.from)}>
        {date(hud, d.from)}<b>{d.rft === undefined ? '—' : pct(d.rft)}</b>
        <span>{d.batches.length ? d.clean + '/' + d.batches.length : '—'}</span>
      </button>)}
    </div>
    <div className="week-sample">{day ? <>
      <b>{date(hud, day.from)} · {pct(day.rft)}</b>
      {day.batches.map(b => <button key={b.bn} type="button" data-test="week-batch" onClick={() => actions.openDossier(b.bn)}>
        {b.code} · {b.clean ? w.clean : w.dev} ↗
      </button>)}
    </> : w.missing}</div>
  </section>;
}

function Staffing({ v, hud, actions }: Report) {
  const w = T.shiftWeek;
  return <section>
    <div className="shift-cap"><b>{w.people}</b><span>{whenText(hud.start, v.at)}</span></div>
    <div className="week-role muted"><span/>{[w.need, w.staffed, w.on, w.trained, w.free].map(t => <span key={t}>{t}</span>)}</div>
    {v.crew.map(c => <details key={c.role}>
      <summary data-test="week-role" className="week-role">
        <b>{named(db?.roles[c.role]?.name, c.role)}</b>
        <span>{c.need}</span><span>{c.here}</span><span>{c.on}</span>
        <span className={c.qualified < c.need ? 'warn' : ''}>{c.qualified}</span><span>{c.free}</span>
      </summary>
      {c.people.map(p => <button key={p.n} type="button" className="shift-machine" data-test="week-person"
        onClick={e => actions.follow({ kind: 'person', n: p.n }, e.currentTarget)}>
        <b>№ {p.tab} ↗</b>
        {p.here ? w.staffed : p.assigned ? w.walking : p.work ? T.tasks[p.work] : p.free ? w.ready : !p.miss ? w.late : ''}
        {!p.on && w.overtime}
        {p.miss ? <span className="warn">{w.lack} · {p.miss}</span> : p.until !== undefined && <span>{w.until} {dayText(p.until)}</span>}
      </button>)}
    </details>)}
    <small>{w.roles}</small>
  </section>;
}

export function ShiftWeek({ hud, actions }: Props) {
  const { report: v, month } = hud.kpi;
  const w = T.shiftWeek;
  return <div className="kpi panel" id="kpi" role="dialog" aria-labelledby="kpi-title" data-test="kpi">
    <div className="phead">
      <b id="kpi-title">{w.title}</b>
      {v && <span className="muted">{date(hud, v.days[0].from)} – {whenText(hud.start, v.at)}</span>}
      {Array.from({ length: v?.lines ?? 0 }, (_, n) => <button type="button" key={n} aria-pressed={n === v?.line}
        className={n === v?.line ? 'on' : ''} onClick={() => actions.openKpi(month, n)}>{T.morning.line(n + 1)}</button>)}
      <button type="button" className="kmonth" data-test="week-month" onClick={() => actions.openKpi(month)}>{w.month}</button>
      <button type="button" className="close" onClick={() => actions.toggleKpi()} title={T.card.closeHint}>✕</button>
    </div>
    {!v ? T.app.loading : <div className="shift-desk week-grid" data-test="week-grid" key={v.line}>
      <div>
        {!v.lines ? T.shiftDesk.empty : <>
          {v.live.map(r => <section className="shift-cap week-live" key={key(r)}>
            <b>{T.shiftDesk.live} · {shift(r.shift)} · {whenText(hud.start, r.from)}</b>
            <span>{T.shiftDesk.packed} · {num(r.fact)} / {r.plan ? num(r.plan) : T.shiftDesk.noPlan}</span>
          </section>)}
          <Comparison v={v} actions={actions} hud={hud}/>
        </>}
      </div>
      <div>
        <Quality v={v} actions={actions} hud={hud}/>
        {!!v.lines && <section><div className="shift-cap"><b>{w.oee}</b><span>{w.today}</span></div>
            <div className="week-oee">{v.days.map(d => <div key={d.from} title={d.oee && T.floor.oee(pct(d.oee.oee), pct(d.oee.a), pct(d.oee.p), pct(d.oee.q))}>
              {date(hud, d.from)}<b>{d.oee ? pctText(d.oee.oee) : '—'}</b>
            </div>)}</div>
        </section>}
        {!!v.crew.length && <Staffing v={v} actions={actions} hud={hud}/>}
      </div>
    </div>}
  </div>;
}
