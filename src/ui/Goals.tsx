// Цели сценария (Б9; геймдизайн, §15.1): цель, что видно сейчас, выполнена ли; в конце срока — итог и «Играть дальше».
// Числа — записи завода из потока (src/sim/goals.ts); итог не оценивает игрока (§26.1).
import { db } from './db';
import { momentOf } from '../engine/core/calendar';
import { dateText, durText, named, pctText, T } from '../i18n';
import { goalText, goalValueText } from './goalwords';
import { Inspection } from './Inspection';
import type { Actions, Hud } from './store';

export function Goals({ hud, actions }: { hud: Hud; actions: Actions }) {
  const v = hud.goals.view;
  if (!v) return null;
  const delivery = v.goals.find(g => g.goal.kind === 'firstDelivery');
  const deadline = v.to !== undefined ? v.to - (delivery && !v.ended ? 1 : 0) : undefined;
  const rows = (top: boolean) =>
    v.goals
      .filter(g => !!g.goal.top === top)
      .map((g, i) => {
        const value = goalValueText(g.goal, g.v);
        const progress = (g.goal.kind === 'capsuleOee' || !!v.inspection) && g.v === undefined ? value : v.ended ? T.campaign.end(value) : T.campaign.now(value);
        return (
          <li key={`${top}-${i}`} className={g.met ? 'ok' : ''} data-test="goal-row" data-goal={g.goal.kind} data-met={g.met ? '1' : '0'}>
            {g.met ? '✓ ' : ''}
            {goalText(g.goal, (hud.scenario ? db?.scenarios[hud.scenario]?.start.date : undefined) ?? hud.start)} — {progress}
            {v.ended ? ` · ${g.met ? T.campaign.met : T.campaign.notMet}` : ''}
            {g.capsule ? (
              <div className="muted small" data-test="capsule-oee" data-machine={g.capsule.machine}>
                <div>{g.capsule.inv !== undefined ? T.assets.inv(g.capsule.inv) : g.capsule.machine}</div>
                <div>{T.kpi.oeeParts(pctText(g.capsule.a, 1), pctText(g.capsule.p, 1), pctText(g.capsule.q, 1))}</div>
                <div>{T.campaign.capsuleOee.times(durText(g.capsule.setup), durText(g.capsule.downtime))}</div>
              </div>
            ) : null}
          </li>
        );
      });
  return (
    <div className="goals panel" role="dialog" aria-labelledby="goals-title" data-test="goals">
      <div className="phead">
        <b id="goals-title">{v.inspection?.official ? T.inspection.visitTitle : v.inspection && !v.ended ? T.inspection.title : v.ended ? T.campaign.result : T.campaign.goals}</b>
        <span className="muted">{v.ended ? v.inspection ? T.campaign.result : delivery?.met ? T.project.delivery.status.done : T.campaign.ended : deadline !== undefined ? T.campaign.left(dateText(momentOf(hud.start, deadline))) : ''}</span>
        <button type="button" className="close" onClick={() => actions.toggleGoals()} title={T.card.closeHint}>
          ✕
        </button>
      </div>
      {v.inspection ? <Inspection view={v.inspection} start={hud.start} actions={actions} /> : null}
      {v.goals.some(g => !g.goal.top) ? <ul>{rows(false)}</ul> : null}
      {v.goals.some(g => g.goal.top) ? (
        <>
          <b>{T.campaign.top}</b>
          <ul>{rows(true)}</ul>
        </>
      ) : null}
      {v.ended ? (
        <div className="row">
          <button type="button" className="take" onClick={() => actions.toggleGoals()} title={T.campaign.playHint} data-test="goals-play">
            {T.campaign.play}
          </button>
          {/* переход кампании (Б9, шаг 4): завод — в следующий сценарий; позже его начала — только с чистого листа */}
          {v.next && v.next.block !== 'tooLate' ? (
            <button type="button" className="take" onClick={() => actions.nextScenario()} title={T.campaign.nextHint} data-test="goals-next">
              {T.campaign.next(named(db?.scenarios[v.next.id]?.name, v.next.id))}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
