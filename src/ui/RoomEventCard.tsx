import { durText, money, num, T, whenText } from '../i18n';
import type { RoomEvent } from '../sim/environment';
import { holds, type Actions, type Hud } from './store';

export function RoomEventCard({ row: r, hud, actions, meeting }: {
  row: RoomEvent; hud: Hud; actions: Actions; meeting?: boolean;
}) {
  const w = T.roomEvent;
  const when = (at: number) => whenText(hud.start, at);
  const price = (cost: number) => cost ? money(cost) : w.free;
  const { choice, shift, batch, dev } = r;
  const active = r.restored === undefined;
  return <div className={'line-stop' + (active ? ' pending' : '')} data-test={meeting ? 'meeting-environment' : 'room-event'}>
    <div className="shift-cap">
      <b>{T.morning.line(r.n + 1)} · {meeting ? w.title : active ? w.stopped : w.restored}</b>
      {batch && <button className="link" type="button" onClick={() => actions.openDossier(batch.n)}>
        {batch.code} · {T.dossier.button}</button>}
    </div>
    <div className="stop-steps">
      <span>{when(r.at)} {r.temp !== undefined && <>· {num(r.temp / 10, 1)} °C · {w.limit} ≤ {num(r.guide / 10)} °C</>}</span>
      {dev && <button type="button" className="link" data-test="room-dev"
        onClick={e => actions.follow({ kind: 'dev', n: dev.n }, e.currentTarget)}>
        {T.dev.no(dev.n)} · {dev.status && T.dev.state[dev.status]} ↗</button>}
    </div>
    {active && <div>{w.blocked}</div>}
    {choice ? <div data-test="room-decision">{w.decision} · {when(choice.at)} · <b>{w[choice.action]}</b></div>
      : <div>{active ? w.routine : w.automatic} · {when(r.due)}</div>}
    {r.options.length > 0 && (holds(hud, 'director') ?
      <div className="room-options">{r.options.map(o =>
        <button type="button" key={o.action} data-test={'room-' + o.action} disabled={o.late || !o.funds}
          onClick={() => actions.roomChoice(r.line, r.at, o.action)}>
          <b>{w[o.action]}</b><span>{when(o.due)} · {price(o.cost)}</span>
          <span>{o.late ? w.late : !o.funds ? w.funds : o.cost ? w.forecast + ' · ' + durText(r.due - o.due) : w.expected}</span>
        </button>)}</div> : <small>{w.authority}</small>)}
    {active && choice && <div>{w.expected} · {when(choice.due)} · {price(choice.cost)}</div>}
    {r.restored !== undefined && <>
      <div className="stop-numbers">
        <div><small>{w.elapsed}</small><b>{durText(r.duration)}</b></div>
        <div><small>{w.saved}</small><b>{durText(r.saved ?? 0)}</b></div>
        <div><small>{w.cost}</small><b>{money(choice?.cost ?? 0)}</b></div>
        {shift?.fact !== undefined && <div><small>{w.shift}</small><b>{num(shift.fact)} / {num(shift.plan)}</b></div>}
      </div>
      <div className="stop-steps"><span>{w.restored} · {when(r.restored)}</span>
        <span>{!r.flowing ? w.idle : r.resumed !== undefined ? w.running + ' · ' + when(r.resumed) : w.pending}</span></div>
      {shift?.after !== undefined && <div data-test="room-after">{w.after} · <b>{num(shift.after)} {w.units}</b></div>}
    </>}
    {meeting && <div className="shift-cap"><small>{w.review}</small>
      <button type="button" data-test="meeting-room-open" onClick={() => actions.showShift(r.n, 'room')}>{w.open} ↗</button></div>}
  </div>;
}
