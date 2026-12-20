import { HOUR, momentOf } from '../engine/core/calendar';
import { clock, durText, named, num, pctText, T, whenText } from '../i18n';
import type { FloorBoard } from '../sim/floor';
import type { NowView } from '../sim/now';
import { RoomEventCard } from './RoomEventCard';
import { Handover } from './Handover';
import { LineStop } from './LineStop';
import { db } from './db';
import type { Actions, Hud } from './store';

type Shift = NonNullable<NowView['shift']>;
const percent = (v?: number) => v === undefined ? '—' : pctText(Math.min(v, 10000));

function Hours({ b, time, at }: { b: FloorBoard; at: number; time: (at: number) => string }) {
  const w = T.shiftDesk;
  const peak = Math.max(1, ...b.hours.flatMap(h => [h.plan, h.fact ?? 0]));
  return <div className="shift-hours" data-test="shift-hours">
    <div className="shift-cap"><b>{w.perHour}</b><span>{w.fact} / {w.plan}</span></div>
    <div className="shift-bars">
      {b.hours.map((h, i) => {
        const current = i === b.now;
        const behind = !current && h.fact !== undefined && h.fact < h.plan;
        return <div key={i} className={current ? 'current' : ''} aria-current={current ? 'time' : undefined}>
          <span>{time(b.from + i * HOUR)}</span>
          <div className="shift-column" aria-hidden="true">
            <i style={{ height: (h.fact ?? 0) / peak * 100 + '%' }} />
            {h.plan > 0 && <em style={{ bottom: h.plan / peak * 100 + '%' }}/>}
          </div>
          <b className={behind ? 'warn' : ''}>{h.fact === undefined ? '—' : num(h.fact)}</b>
          <span>{num(h.plan)}</span>
        </div>;
      })}
    </div>
    {b.now !== undefined && <small>{at >= b.from + (b.now + 1) * HOUR ? w.closing : w.partial} · {time(b.from + b.now * HOUR)} – {time(b.from + (b.now + 1) * HOUR)}</small>}
  </div>;
}

export function ShiftDesk({ v, hud, actions }: { v: Shift; hud: Hud; actions: Actions }) {
  const w = T.shiftDesk;
  const line = v.lines[hud.now.shift ?? 0] ?? v.lines[0];
  if (!line) return <div className="empty">{w.empty}</div>;
  const { board: b, pace, equipment, sum, batch } = line;
  const when = (t: number) => whenText(hud.start, t);
  const time = (t: number) => clock(momentOf(hud.start, t).sec);
  const machine = (k: number) => named(db?.machines[equipment[k].type]?.name, equipment[k].type);
  const batchLink = (item: { bn: number; code: string }) =>
    <button type="button" data-test="shift-dossier" onClick={() => actions.openDossier(item.bn)}>
      {item.code} · {T.dossier.button}
    </button>;
  const stops = v.stops.filter(r => r.n === line.n);
  const ongoing = stops.filter(r => r.active || (r.stopped !== undefined && r.resumed === undefined && r.ended === undefined));
  const recent = stops.filter(r => !ongoing.includes(r));
  const card = (r: typeof stops[number]) => <LineStop key={r.key.machine + '/' + r.key.part + '/' + r.key.at}
    r={r} hud={hud} actions={actions}/>;
  const { oee, loss, neighbour } = sum;
  return <div className="shift-desk" data-test="shift-desk">
    <div className="shift-cap">
      <div className="filters">{v.lines.map(l => <button type="button" key={l.n}
        className={l === line ? 'on' : ''} aria-pressed={l === line} onClick={() => actions.showShift(l.n)}>
        {T.morning.line(l.n + 1)}{l.equipment.some(m => m.fault) && ' · ' + T.machine.fail}
      </button>)}</div>
      <button type="button" data-test="shift-compare" onClick={() => actions.openKpi(undefined, line.n)}>{T.shiftWeek.compare}</button>
      <span>{when(v.at)}</span>
    </div>
    {line.environment && (line.environment.restored === undefined || hud.now.watch === 'room') &&
      <RoomEventCard row={line.environment} hud={hud} actions={actions}/>}
    <Handover key={line.n} v={v} room={line.room} hud={hud} actions={actions}/>
    {ongoing.map(card)}
    <section className="shift-summary">
      <div className="shift-cap">
        {b ? <><b>{b.to === undefined ? w.live : w.closed} · {named(db?.shifts[b.shift]?.name, b.shift)}</b>
          <span>{when(b.from)} – {when(b.to ?? b.ends)}</span></> : <b>{w.none}</b>}
      </div>
      <div className="shift-figures">
        <div>
          <span>{w.packed}</span>
          <strong data-test="shift-output">{b ? num(b.fact) : '—'}{b && b.plan > 0 && ' / ' + num(b.plan)}</strong>
          {b && (b.plan > 0 ? <span>{pctText(Math.round(10000 * b.fact / b.plan))}</span> : w.noPlan)}
        </div>
        <div data-test="shift-pace" className={pace && pace.delta < 0 ? 'behind' : ''}>
          <span>{w.pace}{pace && b && ' · ' + time(b.from + pace.count * HOUR)}</span>
          <strong>{pace ? (pace.delta > 0 ? '+' : '') + num(pace.delta) : '—'}</strong>
          {pace ? num(pace.fact) + ' / ' + num(pace.plan) : b && b.plan > 0 && w.first}
        </div>
        <div><span>{w.today}</span><strong>{percent(oee?.oee)}</strong>
          {oee && <details>
            <summary title={w.parts}>{[oee.a, oee.p, oee.q].map(percent).join(' · ')}</summary>
            {T.floor.oee(percent(oee.oee), percent(oee.a), percent(oee.p), percent(oee.q))}
          </details>}
        </div>
      </div>
      {b && <Hours b={b} at={v.at} time={time}/>}
    </section>
    {loss && sum.key !== undefined && <section className="shift-loss" data-test="shift-loss">
      <b>{w.loss} · {T.morning.lineLoss[loss.what](machine(sum.key), durText(loss.sec))}</b>
      {neighbour && <div>{w.adjacent} · {T.morning.neighbour[neighbour.what](machine(neighbour.k), durText(neighbour.sec))}</div>}
    </section>}
    <section className="shift-equipment">
      <div className="shift-cap"><b>{w.equipment}</b>
        {batch ? <span>{w.current} · {batchLink(batch)}</span> : <span>{w.noBatch}</span>}
      </div>
      {equipment.map((m, k) => <button key={k} type="button" className="shift-machine" data-test="shift-machine"
        title={w.open} onClick={e => actions.follow({ kind: 'machine', line: line.n, k }, e.currentTarget)}>
        <span>{machine(k)}{k === sum.key && <small> · {w.key}</small>}</span>
        <span className={m.fault ? 'warn' : ''}>{m.fault ? T.machine.fail : m.state ? T.machine[m.state] : '—'} ↗</span>
        {m.wait && <span>{T.stops.wait[m.wait.kind]}{'k' in m.wait && ' · ' + machine(m.wait.k)}</span>}
        {m.fault && <span className="warn">{m.fault.since !== undefined && w.since + ' ' + when(m.fault.since) + ' · '}
          {T.morning.repair[m.fault.repair]}</span>}
      </button>)}
      {line.finished.length > 0 && <details><summary>{w.completed} · {line.finished.length}</summary>
        {line.finished.map(r => <div key={r.bn}>{when(r.at)} · {batchLink(r)}</div>)}</details>}
    </section>
    {recent.length > 0 && <details><summary>{T.stops.recent} · {recent.length}</summary>{recent.map(card)}</details>}
    {batch && <section className="shift-demand">
      <div className="shift-cap"><b>{w.demand} · {line.demand.length}</b>
        <button type="button" data-test="shift-recovery" onClick={() => {
          if (!hud.gantt.open) actions.toggleGantt();
          if (!hud.gantt.combo) actions.ganttTab('recovery');
        }}>{T.recovery.tab}</button>
      </div>
      {line.demand.map(r => <button type="button" key={r.order} className="shift-machine" data-test="shift-order"
        title={w.order} onClick={e => actions.follow({ kind: 'order', n: r.n }, e.currentTarget)}>
        <span>{T.card.orderTitle(r.n)} · {when(r.due)}</span>
        <span className={r.short ? 'warn' : ''}>{r.short ? w.risk : w.covered} ↗</span>
      </button>)}
    </section>}
    <section data-test="shift-review">
      <b>{w.review} · {v.queue.length}</b>
      {v.queue.map(r => <div key={r.bn} className="shift-cap">
        <span>{w.step[r.step]}{r.busy ? ' · ' + w.busy : r.wait ? ' · ' + T.wait[r.wait]
          : (r.step === 'check' || r.step === 'decision') && ' · ' + w.queued}</span>{batchLink(r)}
      </div>)}
    </section>
  </div>;
}
