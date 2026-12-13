import type { Range, RunSum } from '../engine/plan/run';
import { durText, money, named, T, whenText } from '../i18n';
import type { Why } from '../engine/plan/schedule';
import type { GanttView } from '../sim/plan';
import { db } from './db';
import { type Actions, type Hud, holds } from './store';

const job = (id: string) => T.gantt.order(Number(id.slice(1)));
const sku = (id?: string) => id ? named(db?.skus[id]?.name, id) : '';
const duration = (v: number) => (v < 0 ? '−' : v > 0 ? '+' : '') + durText(Math.abs(v));
const signed = (v: number) => money(v, true);

const tally = (r: Range) => r[0] === r[2] ? String(r[1]) : r[1] + ' (' + r[0] + '–' + r[2] + ')';

function Effect({ base, sum, start }: { base: RunSum; sum: RunSum; start: Hud['start'] }) {
  const x = sum.impact!;
  const t = T.recovery;
  const figure = (label: string, value: Range | null | undefined, format: (n: number) => string) => (
    <div>
      <span className="muted">{label}</span>
      <strong>{value ? format(value[1]) : t.unknown}</strong>
      {value && value[0] !== value[2] && <small>{format(value[0])} … {format(value[2])}</small>}
    </div>
  );
  const affected = x.orders.filter(o => o.saved || o.lost);
  return <section className="recovery-effect" data-test="recovery-impact">
    <b>{t.paired} · {T.policies.metric.released} {tally(base.released)} → {tally(sum.released)}</b>
    <div className="recovery-figures">
      {figure(t.end, x.delay, duration)}
      {figure(t.margin, x.margin, signed)}
      {figure(t.cash, x.cash, signed)}
      {figure(t.ot, x.overtime, duration)}
    </div>
    {affected.map(o => <div key={o.order}>
      {named(db?.customers[o.customer]?.name, o.customer)} · {o.order} · {whenText(start, o.due)}
      {o.saved > 0 && <span className="ok"> · {t.saved} {t.count(o.saved, sum.seeds)}</span>}
      {o.lost > 0 && <span className="bad"> · {t.lost} {t.count(o.lost, sum.seeds)}</span>}
    </div>)}
    {!affected.length && <span>{x.orders.length ? t.unchanged : T.plan.noOrders}</span>}
    <span className="muted">{t.note}</span>
  </section>;
}

export function Recovery({ hud, actions, v, stale, materials, whyText }: {
  hud: Hud; actions: Actions; v: GanttView; stale: boolean; materials: boolean; whyText: (why: Why) => string;
}) {
  const t = T.recovery;
  const g = hud.gantt;
  const view = v.recovery;
  const one = g.draft.length === 1 && !g.urgent.length && !g.drop.length && !g.routes?.length;
  if (g.urgent.length || g.drop.length || g.routes?.length || g.draft.length > 1) return <p>{t.other}</p>;
  if (!view || one !== view.inDraft) return <p>{T.app.loading}</p>;
  const x = view.preview;
  const mine = holds(hud, 'production');
  const when = (at?: number) => at === undefined ? t.unknown : whenText(hud.start, at);
  const waiting = view.waiting.length > 0 && <div className="recovery-wait">
    <b>{t.wait}</b>
    {view.waiting.map(w => <span key={w.id}>{job(w.id)} · {named(db?.materials[w.material]?.name, w.material)}</span>)}
    {materials && <button type="button" onClick={() => actions.ganttTab('mrp')}>{T.mrp.tab}</button>}
  </div>;
  if (!x) return <div className="recovery"><p>{one ? t.other : t.empty}</p>{waiting}</div>;
  const { pick, original, proposed, change } = x;
  const available = proposed.kit !== undefined && proposed.end !== undefined;
  const restore = pick.previous !== undefined && pick.previous > v.now;
  const changed = original.end !== undefined && proposed.end !== undefined ? proposed.end - original.end : undefined;
  const sum = hud.plan.sums[1];
  const key = (r: typeof view.before[number]) => r.order + '/' + r.sku;
  const gaps = new Map([...view.before, ...x.after].map(r => [key(r), r]));
  return <div className="recovery" data-test="recovery">
    <div className="recovery-grid">
      <section className="recovery-pick">
        <label htmlFor="recover-job">{t.pick}</label>
        <select id="recover-job" value={pick.batch} disabled={one} onChange={e => actions.recoverBatch(e.target.value)} data-test="recovery-pick">
          {view.choices.map(c => <option key={c.batch} value={c.batch}>{job(c.batch)} · {sku(c.sku)}{c.risk ? ' · ' + t.risk : ''}</option>)}
        </select>
        {pick.due !== undefined && <span>{pick.order ?? job(pick.batch)} · {when(pick.due)}</span>}
        <b>{one ? T.plan.draftCol : restore ? t.restore : t.earlier}</b>
        <span className="muted">{one ? t.check : restore ? t.restoreHint : t.earlyHint}</span>
        {!available && <span className="warn">{t.noTime}</span>}
        {!one && (mine
          ? <button type="button" className="on" disabled={!available || v.now !== hud.t} onClick={() => actions.recoverDraft()} data-test="recovery-add">{t.draft}</button>
          : <span className="muted">{t.seat}</span>)}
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
        {x.later.length ? <div className="warn">{t.later} · {x.later.map(b => job(b.batch) + ' ' + (b.delay === undefined ? t.unknown : duration(b.delay))).join(', ')}</div>
          : <div className="muted">{t.noLater}</div>}
        {gaps.size ? <div>
          <b>{t.short}</b>
          {[...gaps].map(([id, r]) => <div key={id}>
            {named(db?.customers[r.customer]?.name, r.customer)} · {r.order} · {sku(r.sku)} · {when(r.due)}
            <strong> · {view.before.find(l => key(l) === id)?.short ?? 0} → {x.after.find(l => key(l) === id)?.short ?? 0}</strong>
          </div>)}
        </div> : <span>{t.none}</span>}
        {!x.estimated && <span className="muted">{t.uncertain}</span>}
      </section>
    </div>
    {one && hud.plan.sums[0] && sum?.impact && (stale ? <span className="warn">{t.stale}</span> : <Effect base={hud.plan.sums[0]} sum={sum} start={hud.start}/>)}
    {waiting}
  </div>;
}
