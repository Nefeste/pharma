import { Climate } from './Climate';
import { dayText, durText, named, num, T, whenText } from '../i18n';
import type { NowView } from '../sim/now';
import { db } from './db';
import { type Actions, holds, type Hud } from './store';

type Shift = NonNullable<NowView['shift']>;
type Review = Shift['reviews'][number];
type Props = { hud: Hud; actions: Actions };

function Person({ p, actions }: { p: Review['author']; actions: Actions }) {
  if (!p) return <>—</>;
  const name = named(db?.roles[p.role]?.name, p.role) + ' № ' + p.tab;
  return p.current ? <button type="button" className="link" data-test="watch-person"
    onClick={e => actions.follow({ kind: 'person', n: Number(p.id.slice(1)) }, e.currentTarget)}>{name} ↗</button> : <>{name}</>;
}

function Batch({ item, actions }: { item: Review['batch']; actions: Actions }) {
  return item && <button type="button" className="link" data-test="watch-batch"
    onClick={() => actions.openDossier(item.n)}>{item.code} ↗</button>;
}

export function ReviewRow({ r, hud, actions, dossier }: Props & { r: Review; dossier?: boolean }) {
  const w = T.handover;
  const when = (at: number) => whenText(hud.start, at);
  const pool = r.pool;
  const held = r.by === 'player' && r.until !== undefined && r.until > hud.t;
  return <article className="handover-row" data-test="watch-review" data-id={r.id}>
    <div className="shift-cap">
      <b>{r.id} · {named(db?.tests[r.method]?.name, r.method)}</b>
      <span>{T.lotCode(...r.lot)} {!dossier && <Batch item={r.batch} actions={actions}/>}</span>
    </div>
    <div>{w.by} · {when(r.measured)} · <Person p={r.author} actions={actions}/></div>
    {r.passed !== undefined && <div data-test="watch-passed">{r.by === 'player' ? w.player : w.auto} · {when(r.passed)}
      {r.until !== undefined && <> · {w.planned} {when(r.until)}</>}</div>}
    <div className="shift-cap">
      <b className={pool ? 'warn' : ''}>{pool ? (held ? w.held : w.why[pool.why]) : r.done !== undefined ? w.done + ' · ' + when(r.done) : w.pending}</b>
      <span>{w.waiting} · {durText(r.wait)}</span>
    </div>
    {r.accepted !== undefined && <div data-test="watch-accepted">{w.start} · {when(r.accepted)} · <Person p={r.checker} actions={actions}/></div>}
    {pool && <>
      <div>{w.counted} · {pool.on} / {pool.qualified} / {pool.ready.length}</div>
      <small>{w.rule}</small>
      {r.passed === undefined && <div>{r.until !== undefined ? w.next + ' · ' + when(r.until) : w.noShift}</div>}
      {holds(hud, 'quality') ? <div className="handover-actions">
        {pool.ready.map(p => <button key={p.id} type="button" data-test="watch-assign"
          onClick={() => actions.passReview(r.id, p.id)}>{w.take} · № {p.tab}</button>)}
        {r.passed === undefined && r.until !== undefined && <button type="button" data-test="watch-pass"
          onClick={() => actions.passReview(r.id)}>{w.pass}</button>}
      </div> : <small>{w.quality}</small>}
    </>}
  </article>;
}

export function Handover({ v, room: lineRoom, actions, hud }: Props & { v: Shift; room: Shift['lines'][number]['room'] }) {
  const w = T.handover;
  const when = (at: number) => whenText(hud.start, at);
  const selected = hud.now.watch;
  const room = v.rooms.find(r => r.id === hud.now.room) ?? lineRoom;
  const latest = room?.readings[0];
  const blocked = v.rooms.filter(r => r.climate?.hold).length;
  const tab = (key: NonNullable<typeof selected>, title: string, warn: boolean) =>
    <button type="button" data-test={'watch-tab-' + key} aria-expanded={selected === key}
      className={selected === key ? 'on' : warn ? 'warn' : ''}
      onClick={() => actions.showShift(hud.now.shift, selected === key ? undefined : key)}>{title}</button>;
  return <section className="handover">
    <div className="handover-actions filters">
      {room && tab('room', w.rooms + ' · ' + (blocked ? T.climate.hold + ' · ' + blocked :
        room.climate ? w[room.climate.trend.at(-1)?.sample ? 'normal' : 'missing'] :
        latest ? w[latest.state] : T.climate.pending), !!blocked || latest?.state === 'missing')}
      {tab('due', w.dueTitle + ' · ' + v.due.length, !!v.due.length)}
      {tab('review', w.reviews + ' · ' + v.reviews.filter(r => r.done === undefined).length, v.reviews.some(r => r.pool))}
    </div>
    {selected === 'room' && room && <div data-test="watch-room">
      <div className="handover-actions filters">{v.rooms.map(r => <button key={r.id} type="button"
        data-test={'climate-room-' + r.id} aria-pressed={r.id === room.id} onClick={() => actions.showShift(hud.now.shift, 'room', r.id)}
        className={r.id === room.id ? 'on' : r.climate?.hold ? 'warn' : ''}>
        {r.climate?.hold && '▲ '}{(T.roomTypes as Record<string, string>)[r.type]}{r.climate?.eco && ' ↓'}
      </button>)}</div>
      <div className="shift-cap handover-row">
        <button type="button" data-test="watch-room-open" onClick={e => actions.follow({ kind: 'room', i: room.i }, e.currentTarget)}>
          {(T.roomTypes as Record<string, string>)[room.type]} ↗</button>
        <b>{w.now} · {room.phase ? T.floor.part[room.phase] : '—'}</b>
      </div>
      <Climate room={room} hud={hud} actions={actions}/>
      {!!latest && <>
        <div className="shift-cap"><b>{w.source} · {T.climate.events}</b></div>
        {room.readings.map(r => <article className="handover-row" data-test="watch-reading" data-state={r.state} key={r.at}>
          <div className="shift-cap">
            <b className={['outside', 'missing'].includes(r.state) ? 'warn' : ''}>{when(r.at)} · {w[r.state]}</b>
            {r.sample ? <strong>{num(r.sample.temp10 / 10, 1)} {w.limit} · {r.sample.humidity}% · ΔP {r.sample.pressure} {w.pressure}</strong> : <span>{w.gap}</span>}
          </div>
          <div>{r.phase && T.floor.part[r.phase]} <Batch item={r.batch} actions={actions}/> · {r.operator ?
            <>{r.job && T.tasks[r.job]} <Person p={r.operator} actions={actions}/></> : w.noOperator}</div>
        </article>)}
      </>}
      <div className="handover-row"><b>{w.changes}</b>
        {!room.changes.length && <small> · {w.none}</small>}
        {room.changes.map((r, i) => <div key={i}>{when(r.at)} · {T.floor.part[r.phase]} <Batch item={r.batch} actions={actions}/></div>)}
      </div>
    </div>}
    {selected === 'due' && <div data-test="watch-due">
      {!v.due.length && <div className="handover-row">{w.none}</div>}
      {v.due.map(r => <article className="handover-row" key={r.person.id + r.code}>
        <div className="shift-cap"><b><Person p={r.person} actions={actions}/> · {r.code}</b>
          <span>{r.busy ? w.busy : r.on ? w.free : w.off}</span></div>
        <b className="warn">{w.end} {dayText(r.until)} · {w.days(r.left)}</b>
        <div>{r.jobs.length ? w.jobs + ' · ' + r.jobs.map(k => T.tasks[k]).join(', ') : w.noJobs}</div>
        <div>{w.training} · {r.study ? T.tasks[r.study] + ' · ' + (r.active ? w.active : w.queued) : '—'}</div>
      </article>)}
    </div>}
    {selected === 'review' && <div data-test="watch-reviews">
      <div className="handover-row"><b>{w.log}</b> · {v.reviews.length ? w.recent : w.none}</div>
      {v.reviews.map(r => <ReviewRow key={r.id} r={r} hud={hud} actions={actions}/>)}
    </div>}
  </section>;
}
