import { T } from '../i18n';
import type { Actions, Hud } from './store';
import { SymbolIcon } from './Symbol';

export function Departments({ s, actions: a }: { s: Hud; actions: Actions }) {
  const seats = s.top?.seats ?? [];
  const mine = seats.map(id => T.seats.names[id]).join(', ');
  const g = s.goals.view;
  const goals = g?.goals.filter(x => !x.goal.top) ?? [];
  const inspection = g?.inspection;
  const letters = s.letters.view;
  const narrow = s.stock.open || s.cash.open || s.lab.open || s.now.open || s.journal.open || s.goals.open;
  // Цвет и отметка у команды меняются с постом. Места кнопок одинаковы для всех постов.
  const items = [
    ['seats', mine || T.seats.button, T.seats.hint, a.openSeats],
    ['morning', T.morning.button, T.morning.hint, () => s.morning.open ? a.closeMorning(false) : a.openMorning(), 'director'],
    ['now', T.now.button, T.now.hint, a.toggleNow],
    ['letters', T.letters.button, T.letters.hint, a.toggleLetters],
    ['goals', inspection?.official ? T.inspection.visitTitle : inspection ? T.inspection.button : T.campaign.button,
      inspection?.official ? T.inspection.visitTitle : inspection ? T.inspection.title : T.campaign.hint, a.toggleGoals],
    ['stock', T.stock.button, T.stock.hint, a.toggleStock, 'supply'],
    ['gantt', T.gantt.button, T.gantt.hint, a.toggleGantt, 'production'],
    ['lab', T.lab.button, T.lab.hint, a.toggleLab, 'quality'],
    ['inv', T.inv.button, T.inv.hint, a.toggleInv],
    ['sop', T.sop.button, T.sop.hint, a.toggleSop, 'commerce'],
    ['portfolio', T.project.button, T.project.hint, a.togglePortfolio],
    ['policies', T.policies.button, T.policies.hint, a.togglePolicies],
    ['kpi', T.kpi.button, T.kpi.hint, a.toggleKpi],
    ['journal', T.journal.button, T.journal.hint, a.toggleJournal],
    ['chronicle', T.chronicle.button, T.chronicle.hint, a.toggleChronicle],
    ['ref', T.ref.button, T.ref.hint, a.toggleRef],
  ] as const;
  return (
    <nav className={narrow ? 'departments compact' : 'departments'} data-test="nav" aria-label={T.top.departments}>
      {items.map(([id, name, hint, click, seat]) => {
        if ((id === 'letters' && !letters) || (id === 'goals' && !g?.goals.length && !inspection)) return null;
        const count = id === 'letters' ? letters?.unread : id === 'inv' ? s.top?.inv :
          id === 'goals' && !inspection ? T.campaign.count(goals.filter(x => x.met).length, goals.length) : undefined;
        const queue = id === 'lab' && s.top ? T.lab.queue + ' · ' + s.top.queue : undefined;
        const label = queue ? name + ' · ' + queue : count ? name + ' · ' + count : name;
        return (
          <button key={id} type="button" data-test={id === 'stock' ? id : id + '-open'} data-id={id}
            aria-label={label} aria-pressed={s[id].open} title={label + ' · ' + hint}
            className={s[id].open ? 'on' : seat && seats.includes(seat) ? 'primary-post' : ''} onClick={click}>
            <SymbolIcon name={id} /><span className="dept-name">{name}{queue && <span className="dept-queue" data-test="lab-count">{queue}</span>}</span>
            {count ? <span className="dept-count">{count}</span> : null}
            {narrow && <span aria-hidden="true" className="dept-tip">{label}</span>}
          </button>
        );
      })}
    </nav>
  );
}
