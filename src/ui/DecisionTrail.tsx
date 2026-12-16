import { durText, money, T, whenText } from '../i18n';
import type { MorningView } from '../sim/report';
import type { Actions, Hud } from './store';

export function DecisionTrail({ v, hud, actions }: { v: MorningView; hud: Hud; actions: Actions }) {
  if (!v.trail) return null;
  const { batches, samples, goal, plan } = v.trail;
  const t = T.trail;
  const when = (n: number) => whenText(hud.start, n);
  const close = () => actions.closeMorning(false);
  return <section className="decision-trail" data-test="morning-trail">
    <div className="trail-head">
      <b>{t.title}</b>
      {goal && <button type="button" data-test="trail-goal" onClick={() => {
        close();
        actions.showLetter({ panel: 'goals' });
      }}>{t.goal} · {goal.value} / {goal.target}</button>}
    </div>
    {batches.map((row, i) => {
      const held = v.held.find(h => h.bn === row.id);
      const unit = held?.unit;
      const last = row.steps.at(-1);
      return <details key={row.id} open={i === 0} data-test="trail-batch">
        <summary><b>{row.code}</b> · {row.held ? <span className="warn">{t.held}</span>
          : last && !last.player ? t.result[last.decision] : t.pending}
          {row.heldFor > 0 && ' · ' + t.duration + ' ' + durText(row.heldFor)}
        </summary>
        {row.prompt !== undefined && <div className="muted">{t.letter} · {when(row.prompt)}</div>}
        <ol>
          {row.steps.map((step, j) => <li key={j} className={step.player ? 'ordered' : ''}>
            <time>{when(step.t)}</time>
            <span>{step.player ? t.player : t.qp}</span>
            <b>{step.player ? T.journal.decision[step.decision] : t.result[step.decision]}</b>
          </li>)}
        </ol>
        {row.pending && last && <div className="muted">{t.pending}</div>}
        <div className="trail-actions">
          {unit !== undefined && <button type="button" data-test="trail-revisit" onClick={() => {
            close();
            actions.show({ kind: 'unit', n: unit });
          }}>{t.revisit}</button>}
          <button type="button" data-test="trail-dossier" onClick={() => {
            close();
            actions.openDossier(row.id);
          }}>{t.dossier}</button>
        </div>
      </details>;
    })}
    {samples.map(r => <div key={r.lot} className="trail-item" data-test="trail-sample">
      <b>{t.priority} · {r.batch ?? T.lotCode(...r.code)}</b>
      {r.rank !== undefined && <span>{t.rank} · {r.rank}</span>}
      {r.wait && <span className="warn">{T.wait[r.wait]}</span>}
      {!!r.total && <span>{t.checked} · {r.done}/{r.total}</span>}
      {r.outcome && <span>{T.status[r.outcome]}{r.at !== undefined && ' · ' + when(r.at)}</span>}
      {!r.outcome && <button type="button" data-test="trail-queue" onClick={() => {
        close();
        actions.showLetter({ panel: 'lab', target: { lot: r.lot, code: r.code } });
      }}>{t.queue}</button>}
    </div>)}
    {plan && <div className="trail-item" data-test="trail-plan">
      <b>{plan.name ?? T.execution.choose} · {when(plan.at)}</b>
      <span>{plan.closed ? T.execution.closed : T.execution.live} · {when(plan.until)}</span>
      {plan.fee > 0 && <span>{T.execution.paid} · {money(plan.fee)}</span>}
      {plan.closed && <>
        <span>{T.policies.metric.released} · {plan.closed.released}</span>
        {plan.closed.orders > 0 && <span>{T.execution.orderResult} · {plan.closed.onTime}/{plan.closed.orders}</span>}
      </>}
      {hud.gantt.combo ? <span className="muted">{t.draft}</span>
        : <button type="button" data-test="trail-review" onClick={actions.reviewExecution}>{T.execution.title}</button>}
    </div>}
    <small className="muted">{t.window}</small>
  </section>;
}
