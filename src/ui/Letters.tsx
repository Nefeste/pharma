// Письма сценария (Б9; геймдизайн, §17, §26.3): панель — письма новыми сверху, открытое письмо с текстом, «Показать»,
// «Пропустить» и «Пропустить обучение». Текст — шаблон `src/i18n/` по идентификатору письма; что подставить — записи
// завода из потока (src/sim/letters.ts), словами здесь.
import { useLayoutEffect, useRef, useState } from 'react';
import { SymbolIcon } from './Symbol';
import { momentOf } from '../engine/core/calendar';
import { clock, dateText, named, qtyText, T, whenText } from '../i18n';
import type { LetterWords } from '../i18n/ru';
import type { LetterFacts, LetterGo, LetterRow } from '../sim/letters';
import { db } from './db';
import type { Actions, Hud } from './store';

const key = (id: string) => id.replace(/^let\./, '');

/** Название материала внутри фразы — со строчной, если это не сокращение. */
const inPhrase = (x: string) => (x.length > 1 && x[1] === x[1].toLowerCase() ? x[0].toLowerCase() + x.slice(1) : x);

/** Записи завода — словами для шаблона письма. */
function words(hud: Hud, f: LetterFacts, finished: boolean): LetterWords {
  const mat = f.material ? db?.materials[f.material] : undefined;
  return {
    supplier: f.supplier ? T.letters.quoted(named(db?.suppliers[f.supplier]?.name, f.supplier)) : '',
    material: f.material ? inPhrase(named(mat?.name, f.material)) : '',
    qty: f.qty !== undefined && mat ? qtyText(f.qty, mat.unit, 0) : '',
    lot: f.lot ? T.lotCode(...f.lot) : '',
    batch: f.batch ?? (f.order !== undefined ? T.letters.order(f.order) : ''),
    product: f.product ? named(db?.products[f.product]?.name, f.product) : '',
    customer: f.customer ? T.letters.quoted(named(db?.customers[f.customer]?.name, f.customer)) : '',
    due: f.due !== undefined ? dateText(momentOf(hud.start, f.due)) : '',
    dev: f.dev ?? '',
    finished,
    eta: f.eta !== undefined ? clock(momentOf(hud.start, f.eta).sec) : '',
    here: f.here === true,
  };
}

const state = (r: LetterRow) => (r.end ? (r.end.how === 'skip' ? T.letters.skipped : T.letters.done) : T.letters.open);

function destination(go: LetterGo) {
  if ('dossier' in go) return T.dossier.button;
  if ('panel' in go) return { morning: T.morning.button, lab: T.lab.button, goals: T.campaign.button, portfolio: T.project.button }[go.panel];
  return go.thing.kind === 'truck' ? T.letters.truck : go.thing.kind === 'order' ? T.letters.orderCard : T.letters.deviation;
}

type Filter = 'all' | 'pending' | 'unread';

export function Letters({ hud, actions }: { hud: Hud; actions: Actions }) {
  const v = hud.letters.view;
  const at = v?.rows.find(r => r.id === hud.letters.at) ?? v?.rows[0];
  const [filter, setFilter] = useState<Filter>('all');
  const [opened, setOpened] = useState<{ id: string; go: LetterGo }>();
  const go = opened?.id === at?.id ? opened?.go : undefined;
  const active = go && ('dossier' in go ? hud.dossier.open : 'thing' in go ? hud.selected === go.thing : hud[go.panel].open);
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const show = useRef<HTMLButtonElement>(null);

  // Переключение письма и возврат из связанного окна — разные причины сменить фокус.
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [at?.id]);
  useLayoutEffect(() => {
    if (opened && !active) {
      if (go) (show.current ?? heading.current)?.focus({ preventScroll: true });
      setOpened(undefined);
    }
  }, [opened, active, go]);
  if (!v) return null;

  const w = T.letters;
  const body = at && w.body[key(at.id)];
  const facts = at && words(hud, at.facts, !!at.end);
  const others = v.rows.filter(r => r !== at);
  const list = others.filter(r => filter === 'pending' ? !r.end : filter === 'unread' ? r.read === undefined : true);
  const waiting = at?.facts.eta !== undefined && !at.facts.here && !at.end;
  // Оставляем письмо смонтированным, чтобы Esc вернул раскрытую запись и её прокрутку.
  const atSample = hud.lab.open && hud.selected?.kind === 'unit' && hud.cardFocus?.section === 'title';
  const covered = (hud.journal.open && !!hud.journal.delivery) || atSample || active && go && ('thing' in go || 'dossier' in go || go.panel === 'portfolio' || go.panel === 'morning');
  return (
    <div className="letters panel" role="dialog" aria-labelledby="letters-title" data-test="letters" ref={panel} hidden={covered}>
      <div className="phead">
        <SymbolIcon name="letters" /><b id="letters-title">{w.title}</b>
        {v.mentor > 0 && <span className="muted">{w.mentorLeft(v.mentor)}</span>}
        <button type="button" className="close" onClick={actions.toggleLetters} title={T.card.closeHint}>✕</button>
      </div>
      {at && facts ? (
        <article className="letter" data-test="letter" data-letter={at.id}>
          <div className="sender" data-test="letter-row" data-letter={at.id} data-state={at.end?.how ?? 'open'}>
            <b>{w.from[at.from] ?? at.from}</b>
            <span>{whenText(hud.start, at.at)}</span>
            <span className="mail-state">{state(at)}</span>
          </div>
          <h2 ref={heading} tabIndex={-1}>{w.subject[key(at.id)] ?? at.id}</h2>
          {(facts.qty || facts.lot || facts.batch || facts.due || facts.dev) && (
            <div className="letter-facts" data-test="letter-facts">
              <span>{[facts.lot || facts.batch || facts.dev, facts.material || facts.product || facts.customer, facts.qty].filter(Boolean).join(' · ')}</span>
              {at.facts.eta !== undefined && facts.supplier && <span>{facts.supplier}</span>}
              {at.facts.eta !== undefined && !at.end && <b>{waiting ? w.arrival + ' · ' + facts.eta : w.here}</b>}
              {facts.due && <b>{facts.due}</b>}
            </div>
          )}
          <p>{body?.(facts)}</p>
          <div className="lacts">
            {at.go && (
              <button type="button" className="take on" ref={show} data-test="letter-show" onClick={e => {
                const to = at.go!;
                setOpened({ id: at.id, go: to });
                if ('thing' in to) actions.follow(to.thing, e.currentTarget);
                else actions.showLetter(to);
              }}>
                <SymbolIcon name={'thing' in at.go ? 'pin' : 'now'} />{w.show} · {destination(at.go)}
              </button>
            )}
            {waiting && !at.go && !hud.speed && !hud.ff &&
              <button type="button" className="take on" data-test="letter-start" onClick={() => actions.setSpeed(1)}>
                <SymbolIcon name="now" />{w.start} ×1
              </button>}
            {at.skip && <button type="button" onClick={() => actions.skipLetter(at.id)} title={w.skipHint} data-test="letter-skip">{w.skip}</button>}
          </div>
        </article>
      ) : <p className="muted">{w.none}</p>}
      {others.length > 0 && (
        <section className="mail-log" data-test="letter-log">
          <div className="filters">
            <b>{w.archive}</b>
            {(['all', 'pending', 'unread'] as const).map(f =>
              <button type="button" key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f}
                data-test="letter-filter" data-filter={f} onClick={() => setFilter(f)}>{w[f]}</button>)}
          </div>
          {list.length === 0 && <span className="muted">{w.filtered}</span>}
          <ul className="lrows">
            {list.map(r => (
              <li key={r.id}>
                <button type="button" className={r.read === undefined ? 'lrow new' : 'lrow'} onClick={() => actions.readLetter(r.id)}
                  data-test="letter-row" data-letter={r.id} data-state={r.end?.how ?? 'open'}>
                  <span>{w.subject[key(r.id)] ?? r.id}</span>
                  <span className="muted">{w.from[r.from] ?? r.from} · {whenText(hud.start, r.at)} · {state(r)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {v.mentor > 0 && <button type="button" className="link end-tutorial" onClick={actions.skipTutorial} title={w.skipAllHint} data-test="letter-skip-all">{w.skipAll}</button>}
    </div>
  );
}
