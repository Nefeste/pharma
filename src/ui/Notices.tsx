// События одного среза сохраняют порядок, даже если верхняя полоса показала только одну автопаузу.
import { useEffect, useRef, useState } from 'react';
import type { Go } from '../app/pauses';
import { T, whenText } from '../i18n';
import type { Actions, Hud } from './store';
import { SymbolIcon } from './Symbol';

function where(go: Go) {
  if ('thing' in go) return go.thing.kind === 'truck' ? T.letters.truck : T.top.openCard;
  if ('inv' in go) return T.inv.button;
  if ('journal' in go) return T.journal.button;
  return {
    shift: T.shiftDesk.tab, morning: T.top.latestMeeting, letters: T.letters.button, gantt: T.gantt.button,
    lab: T.lab.button, ref: T.ref.button, policies: T.policies.button,
    portfolio: T.project.button, sop: T.sop.button,
  }[go.panel];
}

type Filter = 'all' | 'stops' | 'links';

export function NoticeList({ s, actions }: { s: Hud; actions: Actions }) {
  const list = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const close = () => {
    if (!list.current) return;
    list.current.open = false;
    list.current.querySelector('summary')?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const el = list.current;
      if (el && !el.contains(e.target as Node)) el.open = false;
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  const w = T.top;
  const all = s.notices;
  const groups = { all, stops: all.filter(n => n.stop), links: all.filter(n => n.go || n.signal) };
  const tabs: [Filter, string][] = [['all', T.letters.all], ['stops', w.stops], ['links', w.links]];
  return (
    <details className="notice-list" ref={list} onToggle={e => {
      setOpen(e.currentTarget.open);
      if (!e.currentTarget.open) setFilter('all');
    }} onKeyDown={e => {
      if (e.key === 'Escape' && list.current?.open) {
        e.stopPropagation();
        close();
      }
    }}>
      <summary title={w.recent} aria-label={w.recent} data-test="recent-open">
        <SymbolIcon name="event" />{all.length}
      </summary>
      {open && <div className="panel recent-panel" data-test="recent" role="dialog" aria-labelledby="recent-title">
        <div className="phead">
          <SymbolIcon name="event" /><b id="recent-title">{w.recent}</b>
          <button type="button" className="close" title={T.card.closeHint} onClick={close}>✕</button>
        </div>
        <div className="filters shift-filters">
          {tabs.map(([id, label]) => <button type="button" key={id} className={filter === id ? 'on' : ''}
            data-notices={id} aria-pressed={filter === id} onClick={() => {
              setFilter(id);
              if (body.current) body.current.scrollTop = 0;
            }}>{label} · {groups[id].length}</button>)}
        </div>
        <div className="recent-body" ref={body}>
          {!groups[filter].length && <div className="muted empty">{all.length ? w.noMatches : w.noNotices}</div>}
          {groups[filter].map(n => {
            const go = n.go;
            const machine = go && 'thing' in go && go.thing.kind === 'machine' ? go.thing : undefined;
            return (
              <div key={n.id} className={n.stop ? 'news-row stopped' : 'news-row'} data-test="notice-row" data-stop={!!n.stop}>
                <div className="news-meta">
                  <span>{whenText(s.start, n.t)}</span>
                  {n.stop && <b>❚❚ {w.stopped}</b>}
                  {s.sound.captions && n.sound && <span>{T.sound.caption(T.sound.names[n.sound] ?? n.sound)}</span>}
                </div>
                {go ? <button className="news-link" data-test="notice-link" type="button" onClick={() => {
                  close();
                  actions.go(go);
                }}>
                  <span>{n.text}</span>
                  <span className="news-target">{where(go)} →</span>
                </button> : <span>{n.text}</span>}
                {machine && <button type="button" className="news-compare" data-test="notice-shift"
                  onClick={() => { close(); actions.showShift(machine.line); }}>{T.shiftDesk.tab}</button>}
                {n.signal && <button type="button" className="news-compare" data-test="notice-recovery" data-kind={n.signal.event.kind}
                  onClick={() => { close(); actions.recoverNotice(n.id); }}>{T.recovery.compare}</button>}
              </div>
            );
          })}
        </div>
      </div>}
    </details>
  );
}
