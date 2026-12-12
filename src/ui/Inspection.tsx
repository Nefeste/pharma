import { useState } from 'react';
import { momentOf } from '../engine/core/calendar';
import { clock, dateText, dayText, durText, named, T, whenText } from '../i18n';
import type { GoalsView } from '../sim/goals';
import type { ObservationView } from '../sim/inspection';
import { assetClass, workName } from './assets';
import { db } from './db';
import type { Actions, Hud } from './store';

type View = NonNullable<GoalsView['inspection']>;
type Walk = NonNullable<View['walk']>;
type Start = Hud['start'];

function Finding({ row, start, actions, severity, task }: { row: ObservationView; task?: string; severity?: string; start: Start; actions: Actions }) {
  const w = T.inspection;
  const text = row.kind === 'training'
    ? w.person(named(db?.roles[row.role]?.name, row.role), row.tab, row.docs.join(', '))
    : row.kind === 'assets'
    ? [T.assets.named(assetClass(row), T.assets.inv(row.inv)), row.missing.map(work => workName(row, work)).join(', ')].join(' · ')
    : row.kind === 'deviations'
    ? w.deviation(row.id, dateText(momentOf(start, row.due)))
    : [T.build.site[row.code], row.ref].join(' · ');
  const thing = row.thing;
  return (
    <li data-test="inspection-finding" data-source={'id' in row ? row.id : row.ref} data-kind={row.kind}>
      {severity && <strong>{severity} · </strong>}
      {thing ? (
        <button type="button" className="link" title={row.kind === 'deviations' ? w.capa : undefined} onClick={e => actions.follow(thing, e.currentTarget, row.kind === 'deviations' ? 'capa' : undefined)}>{text}</button>
      ) : text}
      {task && <div className="small" data-test="inspection-action">{task}</div>}
    </li>
  );
}

function Findings({ rows, start, actions }: { rows: ObservationView[]; start: Start; actions: Actions }) {
  return (
    <ul>
      {rows.map((row, i) => <Finding key={i} row={row} start={start} actions={actions} />)}
    </ul>
  );
}

const areaName = (a: Walk['areas'][number]) => a.name ? named(a.name, a.area) : T.inspection.common;

function Stops({ entry, start, actions }: { entry: Walk['journal'][number]; start: Start; actions: Actions }) {
  const w = T.inspection;
  return (
    <ol>
      {entry.stops.map(stop => {
        const check = stop.check;
        const at = check ? momentOf(start, check.at) : undefined;
        return (
          <li key={stop.area} data-test="inspection-stop" data-area={stop.area} data-checked={!!check}>
            <b>{areaName(stop)}</b>
            {at ? <span className="muted"> · {at.day !== momentOf(start, entry.started).day ? `${dateText(at)} · ` : ''}{clock(at.sec)}</span> : null}
            <div className="small">
              {check && 'observations' in check && check.observations.length > 0
                ? <Findings rows={check.observations} start={start} actions={actions} />
                : check ? 'unreachable' in check ? w.unreachable : w.checked : w.waiting}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function SelfInspection({ walk, start, actions }: { walk: Walk; start: Start; actions: Actions }) {
  const w = T.inspection;
  const [pick, setPick] = useState<string[]>([]);
  const last = walk.journal.at(-1);
  const active = last && !last.end ? last : undefined;
  const next = active?.stops.find(stop => !stop.check);
  const history = walk.journal.filter(entry => entry.end).reverse();
  const selected = walk.areas.filter(a => pick.includes(a.area)).map(a => a.area);
  return (
    <section className="pbody" aria-labelledby="inspection-walk-title" data-test="inspection-walk">
      <b id="inspection-walk-title">{w.walk}</b>
      {!walk.allowed ? <p className="muted">{w.readOnly}</p> : null}
      {active ? (
        <div data-test="inspection-active" data-walk={active.id}>
          <Stops entry={active} start={start} actions={actions} />
          {walk.allowed && next ? (
            <div className="row">
              <button type="button" className="take" data-test="inspection-visit" data-area={next.area} onClick={() => actions.selfInspection({ kind: 'selfInspection', op: 'visit', id: active.id, area: next.area })}>
                {next.name ? w.visit(areaName(next)) : w.visitCommon}
              </button>
              <button type="button" data-test="inspection-interrupt" onClick={() => actions.selfInspection({ kind: 'selfInspection', op: 'stop', id: active.id })}>{w.stop}</button>
            </div>
          ) : null}
        </div>
      ) : walk.allowed ? (
        <fieldset className="inspection-areas">
          <legend>{w.areas}</legend>
          {walk.areas.map(a => (
            <label key={a.area}>
              <input type="checkbox" data-test="inspection-area" data-area={a.area} checked={pick.includes(a.area)}
                onChange={e => setPick(e.target.checked ? [...pick, a.area] : pick.filter(id => id !== a.area))} />
              {areaName(a)}
            </label>
          ))}
          <button type="button" className="take" data-test="inspection-begin" disabled={selected.length === 0} onClick={() => actions.selfInspection({ kind: 'selfInspection', op: 'start', areas: selected })}>{w.begin}</button>
        </fieldset>
      ) : null}
      <section aria-labelledby="inspection-log-title" data-test="inspection-log">
        <b id="inspection-log-title">{w.journal}</b>
        {!history.length && !active ? <p className="muted">{w.emptyJournal}</p> : null}
        {history.map(entry => {
          const started = momentOf(start, entry.started);
          const status = entry.end?.interrupted ? w.interrupted : w.complete;
          return (
            <details key={entry.id} data-test="inspection-log-entry" data-walk={entry.id} data-interrupted={!!entry.end?.interrupted}>
              <summary>{dateText(started)} · {clock(started.sec)} · {status}</summary>
              <Stops entry={entry} start={start} actions={actions} />
            </details>
          );
        })}
      </section>
    </section>
  );
}

function Visit({ visit, start, actions }: { visit: NonNullable<View['official']>; start: Start; actions: Actions }) {
  const w = T.inspection;
  const when = (at: number) => [dateText(momentOf(start, at)), clock(momentOf(start, at).sec)].join(' · ');
  const latest = visit.reports.at(-1);
  const list = (rows: typeof visit.initial) => rows.length ? (
    <ul>{rows.map((f, i) => (
      <Finding key={i} row={f.row} start={start} actions={actions} severity={T.dev.cls[f.cls]} />
    ))}</ul>
  ) : <p className="ok">{w.checked}</p>;
  return (
    <section data-test="inspection-official">
      {!latest ? <>
        <b>{w.phase.begin} · {when(visit.started)}</b>
        <p>{w.until} · {when(visit.finish)}</p>
        {list(visit.initial)}
      </> : <>
        <b>{visit.reports.length === 1 ? w.report : w.again} · {when(latest.at)}</b>
        <p role="status" data-test="inspection-verdict" data-hold={visit.hold}>
          <strong>{visit.hold ? w.hold : w.clear}</strong>
          {visit.waiting > 0 && <span> · {w.waitingBatches} — {visit.waiting}</span>}
        </p>
        {visit.end && <p data-test="inspection-outcome" data-result={visit.end.reason}>
          <strong>{w.outcome[visit.end.reason]}</strong> · {when(visit.end.at)}
        </p>}
        {visit.actions.length > 0 ? <>
          <b>{w.plan}</b>
          <ol>{visit.actions.map((f, i) => (
            <Finding key={i} row={f.row} start={start} actions={actions} severity={T.dev.cls[f.cls]}
              task={[w.task[f.row.kind], f.late ? w.overdue : w.due, when(f.due)].join(' · ')} />
          ))}</ol>
          {!visit.end && visit.critical > 0 && <p>{w.warning}</p>}
        </> : <p className="ok">{w.checked}</p>}
        {latest.findings.length > 0 && (visit.allowed
          ? <button type="button" className="take" data-test="inspection-repeat"
              onClick={() => actions.selfInspection({ kind: 'selfInspection', op: 'repeat', report: visit.reports.length })}>{w.action}</button>
          : <p>{w.repeatHint}</p>)}
        {visit.reports.slice(0, -1).map((r, i) => (
          <details key={i} data-test="inspection-prior">
            <summary>{i === 0 ? w.report : w.again} · {when(r.at)}</summary>
            {list(r.findings)}
          </details>
        ))}
        <details><summary>{w.initial} · {when(visit.started)}</summary>{list(visit.initial)}</details>
      </>}
      <h3>{w.live}</h3>
    </section>
  );
}

function Preparation({ prep, start, actions }: { prep: NonNullable<View['prep']>; start: Start; actions: Actions }) {
  const w = T.inspection.prep;
  const [pick, setPick] = useState('');
  const key = (r: typeof prep.choices[number]) => [r.person, r.code, r.rev, r.until, r.queued].join('/');
  const row = pick ? prep.choices.find(r => key(r) === pick) : prep.choices[0];
  const person = (r: { role: string; tab: number }) => T.card.person(named(db?.roles[r.role]?.name, r.role), r.tab);
  const send = (first: boolean) => {
    if (!row) return;
    const { person, code, rev, until, queued } = row;
    setPick(key(row));
    actions.selfInspection({ kind: 'selfInspection', op: 'prepare', person, code, rev, until, queued, first });
  };
  const status = (order: typeof prep.orders[number]) => (
    <div data-test="prep-order" data-person={order.person} data-code={order.code} data-complete={!!order.result}>
      <b>{person(order)} · {order.code}</b>
      <div className="small">{whenText(start, order.at)} · {order.first ? w.first : w.free}</div>
      {order.total > 0 && <div className="small">{w.remaining(order.remaining, order.total)}</div>}
      {order.result ? <>
        <div className="ok">{w.renewed(whenText(start, order.result.at), dayText(order.result.until))}</div>
        <div className="small">{w.spent(durText(order.studyTime!), durText(order.result.checkTime))}</div>
      </> : order.current ? (order.busy ? T.why.taskBusy : T.why.taskOpen)(T.tasks[order.current]) : w.cancelled}
    </div>
  );
  if (!prep.choices.length && !prep.orders.length) return null;
  return (
    <section className="inspection-prep" data-test="inspection-prep" aria-label={w.title}>
      <b>{w.title}</b>
      {prep.orders.length > 0 && <div role="status">{status(prep.orders[0])}</div>}
      {prep.orders.length > 1 && <details>
        <summary>{w.history} · {prep.orders.length - 1}</summary>
        {prep.orders.slice(1).map(o => <div key={o.task}>{status(o)}</div>)}
      </details>}
      {prep.choices.length > 0 && <select aria-label={w.choose} data-test="prep-select" value={row ? key(row) : ''}
          onChange={e => setPick(e.target.value)}>
        <option value="" disabled>{w.choose}</option>
        {prep.choices.map(r => <option key={key(r)} value={key(r)} data-person={r.person} data-code={r.code}>
          {person(r)} · {r.code}
        </option>)}
      </select>}
      {row && <>
        <div>
          <button type="button" className="link" data-test="prep-person"
            onClick={() => actions.show({ kind: 'person', n: Number(row.person.slice(1)) })}>{w.openPerson}</button>
          {' · '}{w.valid(dayText(row.until))}
        </div>
        <div className="small">{row.doing && <div>{T.why.taskBusy(T.tasks[row.doing])}</div>}
          {row.waiting ? w.queue(row.count, T.tasks[row.waiting]) : w.empty}
        </div>
        <div>{w.time(durText(row.study), durText(prep.check))}</div>
        <div className="muted small">{row.queued ? w.queued : w.auto(dayText(row.scheduled))} {w.hint}</div>
        <div className="row">
          {!row.queued && <button type="button" data-test="prep-free" onClick={() => send(false)}>{w.free}</button>}
          <button type="button" data-test="prep-first" onClick={() => send(true)}>{w.first}</button>
        </div>
      </>}
    </section>
  );
}

export function Inspection({ view, start, actions }: { view: View; start: Start; actions: Actions }) {
  const w = T.inspection;
  const next = view.next;
  const keys = ['training', 'assets', 'deviations', 'layout'] as const;
  return (
    <section className="pbody" data-test="inspection">
      {view.official ? <Visit visit={view.official} start={start} actions={actions} /> : <>
        <p data-test="inspection-date">{w.date(dateText(momentOf(start, view.at)))}</p>
        {next ? <div data-test="inspection-next">
          <b>{w.next}</b>
          <div>
            <button type="button" className="link" onClick={() => actions.show(next.thing)}>
              {T.assets.named(assetClass(next), T.assets.inv(next.inv))} · {workName(next, next.work)}
            </button>
          </div>
          <div>{w.expires} · {dateText(momentOf(start, next.expires))}</div>
          {next.booked !== undefined && <div>{w.booked} · {dateText(momentOf(start, next.booked))}</div>}
        </div> : <p className="muted">{w.nothing}</p>}
      </>}
      {view.disposal && <p data-test="inspection-disposal">
        {w.disposal(view.disposal.transfers, view.disposal.occupied, view.disposal.places)}
      </p>}
      {view.qa && <div data-test="inspection-qa" data-mode={view.qa.mode}>
        <b>{T.journal.names.qa} · {T.journal.modes[view.qa.mode]}</b>
        <div className="small">{w.prep.qa[view.qa.mode]}</div>
        <button type="button" className="link" data-test="inspection-decisions" onClick={() => {
          actions.toggleGoals();
          actions.openJournal(view.qa?.next?.n);
        }}>
          {view.qa.next ? w.prep.assess(view.qa.next.id, whenText(start, view.qa.next.due)) : w.prep.journal}
        </button>
      </div>}
      {view.prep && <Preparation prep={view.prep} start={start} actions={actions} />}
      {keys.map(key => view[key].length > 0 ? (
        <details key={key} data-test="inspection-check" data-check={key} data-count={view[key].length}>
          <summary>{w[key]} · {view[key].length}</summary>
          <Findings rows={view[key]} start={start} actions={actions} />
        </details>
      ) : <p key={key} className="muted" data-test="inspection-check" data-check={key} data-count="0">{w[key]} · 0</p>)}
      {view.stock && <details data-test="inspection-stock">
        <summary>{w.stock(view.stock.checked, view.stock.mixups.length)}</summary>
        {!view.stock.complete ? <p>{w.incomplete}</p> : !view.stock.checked ? <p>{w.noData}</p> : null}
        {view.stock.mixups.length > 0 && <ul>{view.stock.mixups.map((m, i) => (
          <li key={i}>{dateText(momentOf(start, m.at))} · {w.mixup(m.batch, m.container, m.expected, m.actual)}</li>
        ))}</ul>}
      </details>}
      {view.walk ? <SelfInspection walk={view.walk} start={start} actions={actions} /> : null}
    </section>
  );
}
