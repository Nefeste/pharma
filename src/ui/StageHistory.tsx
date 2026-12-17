import { useRef, useState } from 'react';
import { ATTR_SCALE, ATTRS } from '../content/types';
import { durText, named, num, T, whenText } from '../i18n';
import type { StageEvent } from '../sim/stageHistory';
import type { DossierView } from '../sim/dossier';
import { DevBody } from './Decide';
import { capaName, clsText, headText, partWords } from './capa';
import { db, docText } from './db';
import type { Actions, Hud } from './store';
import { StageMeter } from './StageMeter';

function describe(e: StageEvent) {
  const w = T.stageHistory;
  switch (e.kind) {
    case 'start': case 'finish': return w[e.kind];
    case 'stop': case 'resume':
      return w[e.kind] + ' · ' + (e.machine ? partWords({ machine: e.machine, part: e.part }) : e.part);
    case 'repair': return [w.repair, ...e.tabs.map(n => '№ ' + n)].join(' · ');
    case 'opened': return T.dev.opened + ' · ' + T.morning.devKinds[e.what];
    case 'classify': return w.changed + ' · ' + clsText(e.from) + ' → ' + clsText(e.to);
    case 'assess': case 'assessed': return w[e.kind] + ' · ' + T.dev[e.verdict];
    case 'capa': case 'done': case 'checked':
      return (e.kind === 'checked' ? (e.ok ? w.ok : w.repeat) : e.kind === 'done' ? w.done : w.assigned) +
        ' · № ' + e.n + ' · ' + capaName(e.action);
    case 'ipc': {
      const method = db?.tests[e.test];
      if (!method) return e.test;
      const unit = ATTRS[method.attr].unit;
      const scale = ATTR_SCALE[unit];
      // Соседние значения по разные стороны границы должны различаться и на экране.
      const value = (n?: number) => n === undefined ? '' : num(n / scale, n % scale ? 2 : 0) +
        (unit === 'av' || unit === 'qual' ? '' : ' ' + T.units[unit]);
      const limits = e.min !== undefined || e.max !== undefined ? T.dev.limits(value(e.min), value(e.max)) : '';
      return <>{named(method.name, e.test)} · <b>{value(e.result)}</b> · {e.pass ? T.shiftDesk.inside : T.shiftDesk.outside}
        {limits && <div className="muted">{limits}</div>}</>;
    }
  }
}

export function StageHistory({ hud, actions, v }: { hud: Hud; actions: Actions; v: DossierView }) {
  const w = T.stageHistory;
  const review = useRef<HTMLElement>(null);
  const jump = (id: string) => {
    const section = review.current?.querySelector<HTMLElement>('#history-' + id);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  };
  const [important, filter] = useState(false);
  const q = hud.dossier.history!;
  const h = v.history;
  const st = v.stages?.find(s => s.stage === q.stage);
  const next = st && v.stages?.[st.k + 1];
  if (!h || h.stage !== q.stage) return <div>{T.app.loading}</div>;
  const card = h.dev === q.dev ? h.card : undefined;
  const events = h.events.filter(e => !important || e.dev !== undefined || e.kind === 'stop' || e.kind === 'resume' || e.kind === 'repair' || (e.kind === 'ipc' && !e.pass));
  const devs = v.devs?.filter(d => d.stage === q.stage) ?? [];
  const samples = h.events.filter(e => e.kind === 'ipc');
  const outside = samples.filter(e => !e.pass).length;
  const show = (dev: number) => {
    if (q.dev !== dev) actions.reviewDossier({ stage: q.stage, dev });
    if (review.current) {
      review.current.scrollTop = 0;
      review.current.focus({ preventScroll: true });
    }
  };
  const state = !st ? undefined : h.stopped ? w.stopped : h.walking ? w.walking :
    h.wait ? w.waiting + ' · ' + T.wait[h.wait] : st.state === 'now' ? (st.from === undefined ? w.waiting : w.active) : T.dossier.stageState[st.state];
  return <div className="stage-history" data-test="stage-history">
    <div className="history-info">
      <div><b>{st ? T.stages[st.stage] ?? st.stage : w.batch}</b>
        {state && <strong className={h.stopped || h.wait ? 'warn' : ''}> · {state}</strong>}
        {st?.from !== undefined && st.to === undefined && ' · ' + w.elapsed + ' ' + durText(hud.t - st.from)}
        {st && <div className="muted">{docText('recipes', v.recipe)} · {st.equipment.map(m => named(db?.equipment[m.type]?.name, m.type)).join(', ')}</div>}
      </div>
      {st && st.people.length > 0 && <div>{w.by}<div>{st.people.map(p => '№ ' + p.tab).join(', ')}</div></div>}
      {samples.length > 0 && <div>{w.samples} · {samples.length}<div className={outside ? 'warn' : ''}>{T.shiftDesk.outside} · {outside}</div></div>}
      {next && st?.state === 'done' && <button type="button" onClick={() => actions.reviewDossier({ stage: next.stage, dev: next.devs[0] })}>
        {w.next} → {T.stages[next.stage] ?? next.stage}
      </button>}
    </div>
    <div className="history-columns">
      <section aria-label={w.title}>
        <div className="history-filter">
          {[false, true].map(mode => <button type="button" key={String(mode)} aria-pressed={important === mode} className={important === mode ? 'on' : ''}
            data-test={mode ? 'history-important' : 'history-all'} onClick={() => filter(mode)}>{mode ? w.important : w.all}</button>)}
        </div>
        <ol className="history-log" data-test="history-log" tabIndex={0} aria-label={w.title}>
          {events.map((e, i) => {
            const warn = e.kind === 'stop' || e.kind === 'opened' || (e.kind === 'ipc' && !e.pass) || (e.kind === 'checked' && !e.ok);
            const by = 'by' in e && e.by;
            return <li key={[e.at, e.kind, e.dev, i].join('/')} data-event={e.kind} className={warn ? 'warn' : ''}>
              <time>{whenText(hud.start, e.at)}</time>
              <div>{describe(e)}{by && <div className="muted">{by === 'player' ? T.dev.who_.player : headText(by)}</div>}</div>
              {e.dev !== undefined && <button type="button" data-test="history-link" aria-pressed={q.dev === e.dev} onClick={() => show(e.dev!)}>{T.dev.no(e.dev)}</button>}
            </li>;
          })}
          {!events.length && <li>{w.missing}</li>}
        </ol>
      </section>
      <section ref={review} className="history-review" tabIndex={0} aria-label={w.review} data-test="history-review">
        <div className="history-filter"><b>{devs.length ? w.review : w.recorded}</b>
          {devs.map(d => <button type="button" key={d.n} aria-pressed={q.dev === d.n} onClick={() => show(d.n)}>{T.dev.no(d.n)}</button>)}
        </div>
        {q.dev !== undefined && h.dev !== q.dev ? T.app.loading : card ? <>
          <div className="history-links">
            <b>{T.morning.devKinds[card.what]}</b>
            <button type="button" data-test="history-assess" onClick={() => jump('assess')}>{T.dev.assess} ↓</button>
            <button type="button" data-test="history-capa" onClick={() => jump('capa')}>{T.dev.capa} ↓</button>
          </div>
          <DevBody key={card.dev} embedded c={card} hud={hud} actions={actions} start={hud.start}/>
        </> : <div>{q.dev !== undefined ? w.missingCard : devs.length ? w.detail : w.empty}</div>}
        {st && st.params.map(p => <StageMeter key={p.id} p={p}/>)}
      </section>
    </div>
  </div>;
}
