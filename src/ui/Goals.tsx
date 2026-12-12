// Цели сценария (Б9; геймдизайн, §15.1): цель, что видно сейчас, выполнена ли; в конце срока — итог и «Играть дальше».
// Числа — записи завода из потока (src/sim/goals.ts); итог не оценивает игрока (§26.1).
import type { GoalProgress } from '../engine/goals';
import { SymbolIcon } from './Symbol';
import { db } from './db';
import { momentOf } from '../engine/core/calendar';
import { dateText, durText, named, pctText, T } from '../i18n';
import { goalText, goalValueText } from './goalwords';
import { Inspection } from './Inspection';
import type { Actions, Hud } from './store';

// Условия «не больше», нулевой порог и ещё не измеренные величины нельзя рисовать как долю пути.
function Gauge({ row, label }: { row: GoalProgress; label: string }) {
  const { goal, v } = row;
  if (v === undefined || goal.v <= 0 || !['released', 'otif', 'firstDelivery', 'capsuleOee', 'noRepeat'].includes(goal.kind)) return null;
  return <progress className="goal-gauge" aria-label={label} max={goal.v} value={Math.min(v, goal.v)} />;
}

export function Goals({ hud, actions }: { hud: Hud; actions: Actions }) {
  const v = hud.goals.view;
  if (!v) return null;
  const delivery = v.goals.find(g => g.goal.kind === 'firstDelivery');
  const deadline = v.to !== undefined ? v.to - (delivery && !v.ended ? 1 : 0) : undefined;
  const scenario = hud.scenario ? db?.scenarios[hud.scenario] : undefined;
  const rows = (top: boolean) => {
    const group = v.goals.filter(g => !!g.goal.top === top);
    if (!group.length) return null;
    return (
      <section className="goal-group" data-test={top ? 'goals-extra' : 'goals-main'}>
        <div className="goal-caption">
          <b>{top ? T.campaign.top : T.campaign.primary}</b>
          <span>{T.campaign.count(group.filter(g => g.met).length, group.length)}</span>
        </div>
        <ul>{group.map((g, i) => {
          const title = goalText(g.goal, scenario?.start.date ?? hud.start);
          const value = goalValueText(g.goal, g.v);
          const progress = (g.goal.kind === 'capsuleOee' || !!v.inspection) && g.v === undefined ? value : v.ended ? T.campaign.end(value) : T.campaign.now(value);
          return (
            <li key={`${top}-${i}`} className={g.met ? 'ok' : ''} data-test="goal-row" data-goal={g.goal.kind} data-met={g.met ? '1' : '0'}>
              <div className="goal-reading">
                <span>{title} — <b>{progress}</b></span>
                <span className="goal-state">
                  {g.met ? '✓ ' : ''}
                  {v.ended ? (g.met ? T.campaign.met : T.campaign.notMet) : g.met ? T.campaign.achieved : T.campaign.ongoing}
                </span>
              </div>
              <Gauge row={g} label={title} />
              {g.capsule ? (
                <div className="muted small" data-test="capsule-oee" data-machine={g.capsule.machine}>
                  <div>{g.capsule.inv !== undefined ? T.assets.inv(g.capsule.inv) : g.capsule.machine}</div>
                  <div>{T.kpi.oeeParts(pctText(g.capsule.a, 1), pctText(g.capsule.p, 1), pctText(g.capsule.q, 1))}</div>
                  <div>{T.campaign.capsuleOee.times(durText(g.capsule.setup), durText(g.capsule.downtime))}</div>
                </div>
              ) : null}
            </li>
          );
        })}</ul>
      </section>
    );
  };
  return (
    <div className="goals panel" role="dialog" aria-labelledby="goals-title" data-test="goals">
      <div className="phead">
        <SymbolIcon name="goals" /><b id="goals-title">{v.inspection?.official ? T.inspection.visitTitle : v.inspection && !v.ended ? T.inspection.title : v.ended ? T.campaign.result : T.campaign.goals}</b>
        <button type="button" className="close" onClick={() => actions.toggleGoals()} title={T.card.closeHint}>
          ✕
        </button>
      </div>
      <div className="goal-deadline">
        {scenario && <strong>{named(scenario.name, scenario.id)}</strong>}
        <span className="muted">{v.ended ? v.inspection ? T.campaign.result : delivery?.met ? T.project.delivery.status.done : T.campaign.ended : deadline !== undefined ? T.campaign.left(dateText(momentOf(hud.start, deadline))) : ''}</span>
      </div>
      {v.inspection ? <Inspection view={v.inspection} start={hud.start} actions={actions} /> : null}
      {rows(false)}
      {rows(true)}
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
