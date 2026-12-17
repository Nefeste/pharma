import { durText, named, num, T, whenText } from '../i18n';
import type { StopRow } from '../sim/stops';
import { db } from './db';
import { holds, type Actions, type Hud } from './store';

interface Props {
  r: StopRow;
  hud: Hud;
  actions: Actions;
  meeting?: boolean;
}

function Outcome({ r, hud, actions, meeting }: Props) {
  const t = T.stops;
  const when = (at: number) => whenText(hud.start, at);
  const hour = (h?: typeof r.pace.before) => h
    ? when(h.from) + ' · ' + num(h.fact) + ' / ' + num(h.plan)
    : t.noHour;
  const { before, after, total } = r.pace;
  return <>
    <div className="stop-steps">
      <span>{t.failure} · {when(r.key.at)}</span>
      {r.started !== undefined && <span>{t.waiting} · {durText(r.started - r.key.at)}{r.spare && ' · ' + t.spare}</span>}
      {r.stopped !== undefined && <span>{t.halt} · {when(r.stopped)}</span>}
      {r.repaired !== undefined && <span>{t.fixed} · {when(r.repaired)}
        {r.started !== undefined && ' · ' + durText(r.repaired - r.started)}</span>}
      {r.resumed !== undefined && r.stopped !== undefined && <span>{t.flow} · {when(r.resumed)}
        {' · ' + t.interval + ' ' + durText(r.resumed - r.stopped)}</span>}
    </div>
    <div className="stop-numbers">
      <div>{t.before}<b>{hour(before)}</b></div>
      <div>{t.after}<b>{hour(after)}</b></div>
      {total?.fact !== undefined && <div>
        {total.plan ? total.fact >= total.plan ? t.met : t.short + ' ' + num(total.plan - total.fact) : t.total}
        <b>{num(total.fact)} / {total.plan ? num(total.plan) : T.shiftDesk.noPlan}</b>
      </div>}
    </div>
    <small>{t.hour}</small>
    {r.orders.length > 0 && <div className="stop-orders">
      <b>{t.orders}</b>
      {r.orders.map(o => <div key={o.n}>
        <button type="button" className="link" onClick={e => {
          const thing = { kind: 'order' as const, n: o.n };
          if (!meeting) actions.follow(thing, e.currentTarget);
          else { actions.closeMorning(false); actions.show(thing); }
        }}>{T.card.orderTitle(o.n)} ↗</button>
        {' · ' + when(o.due) + ' · ' + t.stock + ' · ' + (o.short ? T.shiftDesk.risk : T.shiftDesk.covered)}
        {' · '}<strong>{T.card.orderStatus[o.status]}</strong>
      </div>)}
    </div>}
  </>;
}

export function LineStop(props: Props) {
  const { r, hud, actions, meeting } = props;
  const t = T.stops;
  const when = (at: number) => whenText(hud.start, at);
  const machine = db?.machines[r.type];
  const part = machine?.parts.find(p => p.id === r.key.part);
  const title = named(machine?.name, r.type) + ' · ' + named(part?.name, r.key.part);
  const open = r.stopped !== undefined && r.resumed === undefined && r.ended === undefined;
  const latest = hud.morning.view?.trail?.plan?.stop;
  const linked = latest && latest.at === r.key.at && latest.machine === r.key.machine && latest.part === r.key.part;
  const machines = !meeting && r.active ? hud.now.view?.shift?.lines[r.n]?.equipment : undefined;
  const tail = machines?.at(-1)?.state;
  const feed: string[] = [];
  if (machines) for (let k = r.k + 1; k < machines.length && machines[k].wait?.kind === 'feed'; k++) {
    feed.push(named(db?.machines[machines[k].type]?.name, machines[k].type));
  }
  const status = r.resumed !== undefined ? t.flow : r.ended !== undefined ? t.closed
    : open ? r.active ? t.active : t.noRestart : tail === 'run' || tail === 'slow' ? t.running : t.noFlow;
  const decision = r.choice;
  return <div className={'line-stop' + (r.active || open ? ' pending' : '')} data-test="line-stop">
    <div className="shift-cap">
      <b>{T.morning.line(r.n + 1)} · {status}</b>
      <button type="button" className="link" onClick={() => actions.openDossier(r.bn)}>{r.code} · {T.dossier.button}</button>
    </div>
    <div className="stop-steps">
      <button type="button" className="link" data-test="stop-machine" onClick={e => {
        const thing = { kind: 'machine' as const, line: r.n, k: r.k };
        if (meeting) { actions.closeMorning(false); actions.show(thing); }
        else actions.follow(thing, e.currentTarget);
      }}>{title} ↗</button>
      {r.active && <span>{t.failure} · {when(r.key.at)} · {t.since} {durText(hud.t - r.key.at)}</span>}
    </div>
    {feed.length > 0 && <div className="muted" data-test="stop-feed">{t.noFeed} · {feed.join(' → ')}</div>}
    {r.active && <div>{r.started !== undefined ? t.working : r.queued ? T.morning.repair.open : t.missing}
      {r.wait && ' · ' + T.wait[r.wait]}</div>}
    {decision ? <div data-test="stop-decision">{t.decision} · {when(decision.at)} · <b>{t.choice[decision.kind]}</b>
      {decision.name && ' · ' + decision.name}</div> : meeting && <div>{t.auto}</div>}
    {!meeting && r.active && !decision && (holds(hud, 'director') ? <>
      <div className="stop-steps">
        <button type="button" data-test="stop-keep" onClick={() => actions.stopChoice(r.key, 'keep')}>{t.keep}</button>
        {r.queued && <button type="button" data-test="stop-priority" onClick={() => actions.stopChoice(r.key, 'priority')}>{t.priority}</button>}
        <button type="button" className="on" data-test="stop-compare" onClick={() => actions.recoverNotice(r.key)}>
          {hud.gantt.combo ? T.recovery.combined : t.compare}
        </button>
      </div>
      {r.queued && <small>{t.priorityHint}</small>}
    </> : <small>{t.director}</small>)}
    {meeting ? <Outcome {...props}/> : <details><summary>{t.orders} · {r.orders.length} · {t.hour}</summary>
      <Outcome {...props}/></details>}
    {meeting && <div className="stop-steps">
      <button type="button" onClick={() => actions.showShift(r.n)}>{T.shiftDesk.tab} · {T.morning.line(r.n + 1)}</button>
      {decision?.kind === 'plan' && linked && !hud.gantt.combo &&
        <button type="button" data-test="stop-review" onClick={actions.reviewExecution}>{T.execution.title}</button>}
    </div>}
  </div>;
}
