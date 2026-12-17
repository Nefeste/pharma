import { useEffect, useRef, useState } from 'react';
import type { PlanImpact, Range, RunSum } from '../engine/plan/run';
import { durText, money, named, priceText, T, whenText } from '../i18n';
import type { Why } from '../engine/plan/schedule';
import type { GanttView } from '../sim/plan';
import { DAY } from '../engine/core/calendar';
import { priceLine } from './price';
import { db } from './db';
import { ExecutionReview } from './Execution';
import { MeasureRows, ResourcePicker, SavedPlans } from './RecoveryOptions';
import { type Actions, type Hud, holds, hasDecisions } from './store';

const job = (id: string) => T.gantt.order(Number(id.slice(1)));
const sku = (id?: string) => id ? named(db?.skus[id]?.name, id) : '';
const duration = (v: number) => (v < 0 ? '−' : v > 0 ? '+' : '') + durText(Math.abs(v));
const signed = (v: number) => money(v, true);

const tally = (r: Range) => r[0] === r[2] ? String(r[1]) : r[1] + ' (' + r[0] + '–' + r[2] + ')';

function Effect({ base, sum, start, batches, impact: x }: { impact: PlanImpact; batches: string[]; base: RunSum; sum: RunSum; start: Hud['start'] }) {
  const t = T.recovery;
  const figure = (label: string, value: Range | null | undefined, format: (n: number) => string) => (
    <div key={label}>
      <span className="muted">{label}</span>
      <strong>{value ? format(value[1]) : t.unknown}</strong>
      {value && value[0] !== value[2] && <small>{format(value[0])} … {format(value[2])}</small>}
    </div>
  );
  const others = Object.entries(x.delays)
    .filter((item): item is [string, Range] => !batches.includes(item[0]) && item[1] !== null && Math.abs(item[1][1]) >= 60)
    .sort((a, b) => b[1][1] - a[1][1]);
  const extremes = [others.find(([, d]) => d[1] > 0), others.slice().reverse().find(([, d]) => d[1] < 0)];
  const affected = x.orders.filter(o => o.saved || o.lost);
  return <section className="recovery-effect" data-test="recovery-impact">
    <b>{t.paired} · {T.policies.metric.released} {tally(base.released)} → {tally(sum.released)}</b>
    <div className="recovery-figures">
      {batches.map(id => figure(job(id) + ' · ' + t.end, x.delays[id], duration))}
      {figure(t.margin, x.margin, signed)}
      {figure(t.cash, x.cash, signed)}
      {figure(t.ot, x.overtime, duration)}
    </div>
    {others.length > 0 && <div data-test="recovery-neighbours">
      {t.neighbours}
      {extremes.map(item => item && <span key={item[0]} className={item[1][1] > 0 ? 'warn' : 'ok'}>
        {' · '}{job(item[0])} {duration(item[1][1])}
      </span>)}
    </div>}
    {affected.map(o => <div key={o.order}>
      {named(db?.customers[o.customer]?.name, o.customer)} · {o.order} · {whenText(start, o.due)}
      {o.saved > 0 && <span className="ok"> · {t.saved} {t.count(o.saved, sum.seeds)}</span>}
      {o.lost > 0 && <span className="bad"> · {t.lost} {t.count(o.lost, sum.seeds)}</span>}
    </div>)}
    {!affected.length && <span>{x.orders.length ? t.unchanged : T.plan.noOrders}</span>}
    <span className="muted">{t.note}</span>
  </section>;
}

function Incident({ hud, v, actions, materials, stale }: {
  hud: Hud; v: GanttView; actions: Actions; materials: boolean; stale: boolean;
}) {
  const t = T.recovery;
  const source = hud.gantt.source;
  const view = v.recovery;
  const info = view?.incident;
  const heading = useRef<HTMLElement>(null);
  useEffect(() => { heading.current?.focus(); }, [info?.id]);
  if (!info || !view || !source) return null;
  const { event, at } = source.signal;
  const supply = event.kind === 'materialLate' || event.kind === 'poLate';
  const crew = event.kind === 'leaveStart' || event.kind === 'left';
  const hint = crew ? t.role : supply ? t.supply : event.kind === 'orderRisk' ? t.demand : info.line ? t.line : t.repair;
  const [current, proposed] = hud.plan.sums;
  const order = event.kind === 'orderRisk' && view.inDraft && !stale && current && proposed ? event.order : undefined;
  const risk = (plan?: RunSum) => {
    const row = plan?.orders.find(o => o.order === order);
    return plan && row ? t.count(row.fails, plan.seeds) : t.outside;
  };
  const boxes = view.before.reduce((sum, r) => sum + r.short, 0);
  const shortage = (n: number) => n ? t.boxes + ' ' + n : t.covered;
  const names = [...info.materials.map(id => named(db?.materials[id]?.name, id)), ...info.skus.map(sku)];
  const details = () => {
    if (supply && materials) actions.ganttTab('mrp');
    else if (supply) actions.go({ panel: 'ref', tab: 'partners' });
    else if (crew) actions.go({ panel: 'ref', tab: 'people' });
    else if (source.row.go) {
      actions.toggleGantt();
      actions.go(source.row.go);
    }
  };
  return <>
    <section ref={heading} tabIndex={-1} className="incident" data-test="incident">
      <div className="incident-head">
        <b>{whenText(hud.start, at)} · {source.row.text}</b>
        {info.active && (supply || crew || source.row.go) &&
          <button type="button" onClick={details} data-test="incident-details">
            {supply ? (materials ? T.mrp.tab : T.recovery.partners) : crew ? t.staff : event.kind === 'orderRisk' ? T.top.latestMeeting : t.inspect}
          </button>}
      </div>
      {info.active ? <>
        <span>{names.length > 0 && names.join(', ') + ' · '}{hint}</span>
        <span className="muted">{info.related.length ? t.related + ' · ' + info.related.map(job).join(', ') : t.noMatch}</span>
      </> : <span data-test="incident-resolved">{t.resolved}</span>}
      {order && <strong data-test="incident-risk">{t.failed} · {order} · {risk(current)} → {risk(proposed)}</strong>}
    </section>
    {!view.inDraft && <div className="incident-choices" aria-label={t.preview} role="group">
      <button type="button" onClick={() => {
        if (info.stop && holds(hud, 'director')) actions.stopChoice(info.stop, 'keep');
        actions.toggleGantt();
      }} data-test="incident-keep">
        <b>{t.keep}</b><span>{t.unchangedPlan} · {shortage(boxes)}</span>
      </button>
      {view.options.map(o => <button type="button" key={o.key} onClick={() => actions.recoverBatch(o.key)}
        aria-pressed={o.key === view.preview?.pick.key} data-test="incident-option" data-batch={o.batch} data-start={o.start}>
        <b>{job(o.batch)} · {t.limit} {whenText(hud.start, o.start)}</b>
        {o.end === undefined ? <span>{t.unknown}</span> : <>
          <span>{t.end} · {o.was === undefined ? t.unknown : o.end < o.was ? T.plan.earlier(durText(o.was - o.end)) : o.end > o.was ? T.plan.laterBy(durText(o.end - o.was)) : t.unchangedPlan}</span>
          <span><span className={o.later ? 'warn' : ''}>{o.later ? t.delayed + ' ' + o.later : t.noDelay}</span> · {shortage(o.short)}</span>
        </>}
      </button>)}
    </div>}
  </>;
}

export function Recovery(props: Parameters<typeof Editor>[0]) {
  const [review, show] = useState(!!props.hud.gantt.reviewExecution);
  const reports = props.v.executions;
  if (!reports?.length || props.hud.gantt.combo) return <Editor {...props}/>;
  return <>
    <div className="recovery-wait">
      <button type="button" aria-pressed={review} data-test="execution-open" onClick={() => show(!review)}>
        {review ? T.execution.back : T.execution.title}
      </button>
      {!review && <><b>{reports[0].name}</b>
        <span className="muted">{whenText(props.hud.start, reports[0].plan.at)}</span></>}
    </div>
    {review ? <ExecutionReview reports={reports} start={props.hud.start}/> : <Editor {...props}/>}
  </>;
}

function Editor({ hud, actions, v, stale, materials, whyText }: {
  hud: Hud; actions: Actions; v: GanttView; stale: boolean; materials: boolean; whyText: (why: Why) => string;
}) {
  const t = T.recovery;
  const g = hud.gantt;
  if (g.combo) return <Combined hud={hud} actions={actions} v={v} stale={stale}/>;
  const view = v.recovery;
  const one = g.draft.length === 1 && !g.urgent.length && !g.drop.length && !g.routes?.length;
  const busy = g.urgent.length || g.drop.length || g.routes?.length || g.draft.length > 1;
  if (g.source?.existing && (one || busy)) return <p data-test="incident-existing">{g.source.row.text} · {t.existing}</p>;
  if (busy) return <p>{t.other}</p>;
  if (!view || one !== view.inDraft || view.incident?.id !== g.source?.signal.id) return <p>{T.app.loading}</p>;
  const incident = <Incident hud={hud} v={v} actions={actions} materials={materials} stale={stale}/>;
  if (view.incident && !view.incident.active && !one) return <div className="recovery">{incident}</div>;
  const x = view.preview;
  const mine = holds(hud, 'production');
  const when = (at?: number) => at === undefined ? t.unknown : whenText(hud.start, at);
  const waiting = view.waiting.length > 0 && <div className="recovery-wait">
    <b>{t.wait}</b>
    {view.waiting.map(w => <span key={w.id}>{job(w.id)} · {named(db?.materials[w.material]?.name, w.material)}</span>)}
    {materials && <button type="button" onClick={() => actions.ganttTab('mrp')}>{T.mrp.tab}</button>}
  </div>;
  const blank = !one && holds(hud, 'director') && <button type="button" disabled={v.now !== hud.t}
    onClick={() => actions.combineRecovery(true)} data-test="resources-open">{t.blank}{g.savedPlans?.length ? ' · ' + g.savedPlans.length : ''}</button>;
  if (!x) return <div className="recovery">{incident}{blank}<p>{one ? t.other : g.source?.signal.event.kind === 'orderRisk' ? t.noSku : t.empty}</p>{waiting}</div>;
  const { pick, original, proposed, change } = x;
  const available = proposed.kit !== undefined && proposed.end !== undefined;
  const restore = pick.previous === change.notBefore && change.notBefore > v.now;
  const dayEarlier = !restore && change.notBefore > v.now;
  const changed = original.end !== undefined && proposed.end !== undefined ? proposed.end - original.end : undefined;
  const sum = hud.plan.sums[1];
  return <div className="recovery" data-test="recovery">
    {incident}
    <div className="recovery-wait">{blank}</div>
    <div className="recovery-grid">
      <section className="recovery-pick">
        <label htmlFor="recover-job">{t.pick}</label>
        <select id="recover-job" value={pick.key} disabled={one} onChange={e => actions.recoverBatch(e.target.value)} data-test="recovery-pick">
          {view.choices.map(c => <option key={c.key} value={c.key}>{job(c.batch)} · {sku(c.sku)}{g.source ? ' · ' + when(c.start) : ''}{c.risk ? ' · ' + t.risk : ''}</option>)}
        </select>
        {pick.due !== undefined && <span>{pick.order ?? job(pick.batch)} · {when(pick.due)}</span>}
        <b>{one ? T.plan.draftCol : restore ? t.restore : dayEarlier ? t.dayEarlier : t.earlier}</b>
        <span className="muted">{one ? t.check : restore ? t.restoreHint : dayEarlier ? t.dayHint : t.earlyHint}</span>
        {!available && <span className="warn">{t.noTime}</span>}
        {!one && !(view.incident?.stop && holds(hud, 'director')) && (mine
          ? <button type="button" className="on" disabled={!available || v.now !== hud.t || view.selected !== (g.recoverBatch ?? '')} onClick={() => actions.recoverDraft()} data-test="recovery-add">{t.draft}</button>
          : <span className="muted">{t.seat}</span>)}
        {holds(hud, 'director') && change.notBefore >= v.now && change.notBefore < pick.approved &&
          <button type="button" disabled={v.now !== hud.t || view.selected !== (g.recoverBatch ?? '') || view.incident?.active === false}
            onClick={() => actions.combineRecovery()} data-test="combine">{one ? t.extend : t.compose}</button>}
      </section>
      <section className="recovery-dates">
        <table className="grid">
          <thead><tr><th/><th>{t.plan}</th><th>{t.proposed}</th></tr></thead>
          <tbody>
            <tr><td>{t.limit}</td><td>{when(pick.approved)}</td><td>{when(change.notBefore)}</td></tr>
            <tr><td>{t.kit}</td><td>{when(original.kit)}</td><td>{when(proposed.kit)}</td></tr>
            <tr><td>{t.end}</td><td>{when(original.end)}</td><td>{when(proposed.end)}</td></tr>
          </tbody>
        </table>
        {changed !== undefined && <b className={changed < 0 ? 'ok' : changed > 0 ? 'bad' : ''} data-test="recovery-gain">
          {changed < 0 ? T.plan.earlier(durText(-changed)) : changed > 0 ? T.plan.laterBy(durText(changed)) : t.same}
        </b>}
        {x.obstacle && <div>{whyText(x.obstacle)}</div>}
        <Risks before={view.before} x={x} when={when}/>
      </section>
    </div>
    {one && hud.plan.sums[0] && sum && hud.plan.impact && (stale ? <span className="warn">{t.stale}</span> : <Effect impact={hud.plan.impact} batches={[pick.batch]} base={hud.plan.sums[0]} sum={sum} start={hud.start}/>)}
    {waiting}
  </div>;
}

function Risks({ before, x, when }: {
  before: GanttView['jobs']['uncovered'];
  x: { later: { batch: string; delay?: number }[]; after: GanttView['jobs']['uncovered']; estimated: boolean };
  when: (at: number) => string;
}) {
  const t = T.recovery;
  const key = (r: GanttView['jobs']['uncovered'][number]) => r.order + '/' + r.sku;
  const gaps = new Map([...before, ...x.after].map(r => [key(r), r]));
  return <>
    {x.later.length ? <div className="warn">{t.later} · {x.later.map(b => job(b.batch) + ' ' + (b.delay === undefined ? t.unknown : duration(b.delay))).join(', ')}</div>
      : <div className="muted">{t.noLater}</div>}
    {gaps.size ? <div>
      <b>{t.short}</b>
      {[...gaps].map(([id, r]) => <div key={id}>
        {named(db?.customers[r.customer]?.name, r.customer)} · {r.order} · {sku(r.sku)} · {when(r.due)}
        <strong> · {before.find(l => key(l) === id)?.short ?? 0} → {x.after.find(l => key(l) === id)?.short ?? 0}</strong>
      </div>)}
    </div> : <span>{t.none}</span>}
    {!x.estimated && <span className="muted">{t.uncertain}</span>}
  </>;
}

function Combined({ hud, v, actions, stale }: { hud: Hud; v: GanttView; actions: Actions; stale: boolean }) {
  const [selection, select] = useState('');
  const [supplier, pick] = useState('');
  const t = T.recovery;
  const plan = hud.gantt.combo!;
  const x = v.combined;
  if (plan.at !== hud.t || x?.valid === false) return <p className="warn" data-test="combined-stale">{t.review}</p>;
  if (!holds(hud, 'director')) return <p>{t.director}</p>;
  if (!x || x.key !== JSON.stringify(plan)) return <p>{T.app.loading}</p>;
  const when = (at?: number) => at === undefined ? t.unknown : whenText(hud.start, at);
  const options = x.available.flatMap(({ batch, from, sku }) => {
    const times = from - DAY > plan.at ? [plan.at, from - DAY] : [plan.at];
    return times.map(notBefore => ({ id: batch + (notBefore > plan.at ? '/day' : ''), sku, shift: { batch, from, notBefore } }));
  });
  const move = options.find(o => o.id === selection) ?? options[0];
  const delivery = x.offers.find(o => o.offer.po === supplier) ?? x.offers[0];
  const { shifts, fast } = plan;
  const [base, sum] = hud.plan.sums;
  const event = hud.gantt.source?.signal.event;
  const failures = (r: RunSum) => {
    const row = event?.kind === 'orderRisk' && r.orders.find(o => o.order === event.order);
    return row ? t.count(row.fails, r.seeds) : t.outside;
  };
  return <div className="recovery combined" data-test="combined">
    {hud.gantt.source && <b>{hud.gantt.source.row.text}</b>}
    <div className="recovery-grid">
      <section className="recovery-pick">
        {move && <>
          <label htmlFor="combined-job">{t.pick}</label>
          <select id="combined-job" value={move.id} onChange={e => select(e.target.value)}>
            {options.map(o => <option key={o.id} value={o.id}>{job(o.shift.batch)} · {sku(o.sku)} · {when(o.shift.notBefore)}</option>)}
          </select>
          <button type="button" onClick={() => actions.editRecovery({ ...plan, shifts: [...shifts, move.shift] })} data-test="combined-add">{t.addShift}</button>
        </>}
        {delivery && <>
          <label htmlFor="combined-po">{t.expedite}</label>
          <select id="combined-po" value={delivery.offer.po} onChange={e => pick(e.target.value)}>
            {x.offers.map(o => <option key={o.offer.po} value={o.offer.po}>{o.offer.po} · {named(db?.suppliers[o.supplier]?.name, o.supplier)} · {priceText(o.offer.fee)}</option>)}
          </select>
          <span className="muted">{delivery.materials.map(id => named(db?.materials[id]?.name, id)).join(', ')}</span>
          <span>{when(delivery.offer.from)} → {when(delivery.offer.eta)}</span>
          <button type="button" onClick={() => actions.editRecovery({ ...plan, fast: [...fast, delivery.offer] })} data-test="combined-fast">{t.expedite} · {priceText(delivery.offer.fee)}</button>
        </>}
        <ResourcePicker plan={plan} x={x} actions={actions}/>
        <div className="combined-risk">
          <b>{t.load}</b>
          <Risks before={x.before} x={x} when={when}/>
          {x.price && (x.price.major || x.price.minor || x.price.formats) ? <small>{priceLine({ ...x.price, later: [] }, job)}</small> : null}
        </div>
      </section>
      <section>
        {!hasDecisions(plan) && <span>{t.noDecisions}</span>}
        <strong data-test="combined-fee">{t.fee} · {priceText(x.fee)}</strong>
        {fast.length > 0 && <small>{t.includesFee}</small>}
        <MeasureRows plan={plan} x={x} actions={actions}/>
        {x.dates.map(r => <div className="combined-row" key={r.batch} data-test={'combined-' + r.batch}>
          <div><b>{job(r.batch)} · {sku(r.sku)}</b>
            <div>{t.limit} · {when(r.from)} → {when(r.notBefore)}</div>
            <div>{t.end} · {when(r.was)} → {when(r.end)}
              {r.end !== undefined && r.was !== undefined && r.end !== r.was &&
                <b className={r.end > r.was ? 'warn' : 'ok'}> · {duration(r.end - r.was)}</b>}</div>
          </div>
          <button type="button" aria-label={t.remove + ' ' + job(r.batch)} onClick={() => actions.editRecovery({ ...plan, shifts: shifts.filter(y => y.batch !== r.batch) })}>{t.remove}</button>
        </div>)}
        {fast.map(r => <div className="combined-row" key={r.po} data-test={'combined-' + r.po}>
          <div><b>{t.expedite} · {r.po} · {priceText(r.fee)}</b><div>{when(r.from)} → {when(r.eta)}</div></div>
          <button type="button" aria-label={t.remove + ' ' + r.po} onClick={() => actions.editRecovery({ ...plan, fast: fast.filter(y => y.po !== r.po) })}>{t.remove}</button>
        </div>)}
      </section>
    </div>
    <SavedPlans hud={hud} actions={actions}/>
    {!stale && base && sum && hud.plan.impact && <>
      {event?.kind === 'orderRisk' && <b>{event.order} · {t.failed} · {failures(base)} → {failures(sum)}</b>}
      <Effect impact={hud.plan.impact} batches={shifts.map(r => r.batch)} base={base} sum={sum} start={hud.start}/>
    </>}
  </div>;
}
