// Б2а: автопаузы окна (src/app/pauses.ts; геймдизайн, §2, §29.2). Мир встаёт на включённой автопаузе, если это дело места
// игрока: директор и «место не выбрано» — всё, планёрка — у всех. Отключённые запоминаются в хранилище окна; хранилище
// может не работать. Извещение ведёт на место: отказ — к машине, фура — к фуре.
import { describe, expect, test } from 'bun:test';
import { EVENT_CAP, goOf, keepOff, keptOff, machineThing, mine, PAUSE_KEY, PAUSE_NOTICES, PAUSES, pauseOf, stopKinds } from '../../src/app/pauses';
import type { Keep } from '../../src/app/preset';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import type { Notice } from '../../src/engine/types';
import { stopKey } from '../../src/sim/protocol';

const plant = db.plants[db.scenarios['scn.proto'].plant];

/** Хранилище окна в памяти; `broken` — бросает, как закрытое. */
function memory(broken = false): Keep & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: k => {
      if (broken) throw new Error('denied');
      return data.get(k) ?? null;
    },
    setItem: (k, v) => {
      if (broken) throw new Error('denied');
      data.set(k, v);
    },
  };
}

describe('автопаузы', () => {
  test('у каждого извещения автопаузы — одна автопауза', () => {
    const kinds = PAUSES.flatMap(p => PAUSE_NOTICES[p]);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const p of PAUSES) for (const k of PAUSE_NOTICES[p]) expect(pauseOf(k)).toBe(p);
    expect(pauseOf('shipped')).toBeUndefined();
    expect(pauseOf('lotReleased')).toBeUndefined();
  });

  test('чьё дело: производство — поломка, OOS, материал, планёрка; качество — OOS, отклонение, потеря допуска, планёрка', () => {
    const sorted = (k: readonly string[]) => [...k].sort();
    // срок актива (Б3в): оборудование таблеток, линия и приборы МОК — производства, лаборатория — качества, датчики склада —
    // снабжения и склада
    const eq = ['assetExpired/equipment', 'assetExpired/machine', 'assetExpired/ipc'];
    // сверхурочные года на исходе (Б4а) — пост отдела человека: производство, линия и техслужба — производства, ОКК и
    // ООК — качества, склад — снабжения и склада
    const ot = (...d: string[]) => d.map(x => `overtimeLow/${x}`);
    // заявление об увольнении (Б4в) — тоже пост отдела человека; черновик графика отпусков (Б4г) — каждого поста
    const rs = (...d: string[]) => d.map(x => `resign/${x}`);
    // предложение руководителя (Б5б) — у поста его отдела; до планёрки — ждёт её, пока автопауза планёрки включена;
    // «Некому решить» (Б5в) — у поста отдела руководителя; «Просят решить» (Б5д) — у поста развилки производства или
    // директора; ответ на записку (Б5д) — у поста, с которого она; совещание S&OP (Б6г) — у «Производства» и директора
    expect(sorted(stopKinds([], ['production']))).toEqual(sorted(['letter/mentor', 'failure', 'investigation', 'lotRejected', 'materialLate', 'morning', 'leaveDraft', 'noOne/production', 'proposal/production', 'ask/production', 'memoDone/production', 'sop', ...eq, ...ot('mes', 'line', 'maint'), ...rs('mes', 'line', 'maint')]));
    expect(sorted(stopKinds([], ['quality']))).toEqual(sorted(['letter/mentor', 'deviation', 'investigation', 'lotRejected', 'qualLost', 'morning', 'leaveDraft', 'assetExpired/lab', 'pairSuspended', 'noOne/quality', 'proposal/quality', 'memoDone/quality', ...ot('qc', 'qa'), ...rs('qc', 'qa')]));
    expect(stopKinds([], ['commerce'])).toEqual(['letter/mentor', 'orderRisk', 'leaveDraft', 'memoDone/commerce', 'morning']);
    expect(sorted(stopKinds([], ['supply']))).toEqual(sorted(['letter/mentor', 'materialLate', 'morning', 'leaveDraft', 'truckWait', 'assetExpired/sensor', 'pairSuspended', 'noOne/supply', 'proposal/supply', 'memoDone/supply', ...ot('wms'), ...rs('wms')]));
    // письмо наставника (Б9) — у всех мест
    // директор и «место не выбрано» — всё, кроме предложений до планёрки
    const all = PAUSES.flatMap(p => PAUSE_NOTICES[p]).filter(k => !k.endsWith('/early'));
    expect(stopKinds([], ['director'])).toEqual(all);
    expect(stopKinds([], undefined)).toEqual(all);
    expect(mine('truckWait', ['production', 'quality'])).toBe(false);
    expect(mine('morning', ['quality'])).toBe(true);
  });

  test('отключённая автопауза не ставит мир на паузу', () => {
    // автопауза планёрки выключена — предложение до планёрки ставит мир на паузу в свой час (Б5б)
    expect(stopKinds(['morning', 'oos'], ['quality'])).toEqual(['letter/mentor', 'deviation', 'qualLost', 'overtimeLow/qc', 'overtimeLow/qa', 'resign/qc', 'resign/qa', 'assetExpired/lab', 'pairSuspended', 'leaveDraft', 'noOne/quality', 'proposal/quality', 'proposal/quality/early', 'memoDone/quality']);
    expect(stopKinds(['proposal'], ['quality'])).not.toContain('proposal/quality');
    expect(stopKinds([...PAUSES], ['director'])).toEqual([]);
  });

  test('ключ предложения (Б5б): пост отдела; до 08:00 — «до планёрки»; щелчок — журнал на записи', () => {
    const n = (t: number): Notice => ({ kind: 'proposal', n: 7, head: 'plan', seat: 'production', t });
    expect(stopKey(n(7 * 3600))).toBe('proposal/production/early');
    expect(stopKey(n(8 * 3600))).toBe('proposal/production');
    expect(stopKey(n(86400 + 9 * 3600))).toBe('proposal/production');
    expect(pauseOf('proposal/quality/early')).toBe('proposal');
    expect(goOf(plant, n(0))).toEqual({ journal: 7 });
  });

  test('«Некому решить» (Б5в): ключ — пост отдела руководителя; щелчок — вкладка «Люди»; заместитель — к нему', () => {
    const n: Notice = { kind: 'noOne', head: 'qa', seat: 'quality' };
    expect(stopKey(n)).toBe('noOne/quality');
    expect(pauseOf('noOne/quality')).toBe('noOne');
    expect(stopKinds([], ['production'])).not.toContain('noOne/quality');
    expect(stopKinds(['noOne'], ['quality'])).not.toContain('noOne/quality');
    expect(goOf(plant, n)).toEqual({ panel: 'ref', tab: 'people' });
    expect(goOf(plant, { kind: 'deputy', head: 'qa', person: 'E7', role: 'role.qa', tab: 1007 })).toEqual({ thing: { kind: 'person', n: 7 } });
    expect(goOf(plant, { kind: 'deputy', head: 'qa' })).toEqual({ panel: 'ref', tab: 'people' });
  });

  test('совещание S&OP (Б6г): открытое ставит мир на паузу у «Производства», утверждённое коллегой — нет; щелчок — окно', () => {
    const open: Notice = { kind: 'sop', m: 24332, open: true };
    const done: Notice = { kind: 'sop', m: 24332, open: false };
    expect(stopKey(open)).toBe('sop');
    expect(stopKey(done)).toBe('sop/approved');
    expect(pauseOf('sop')).toBe('sop');
    expect(pauseOf('sop/approved')).toBeUndefined();
    expect(stopKinds([], ['production'])).toContain('sop');
    expect(stopKinds([], ['quality'])).not.toContain('sop');
    expect(stopKinds(['sop'], ['production'])).not.toContain('sop');
    expect(goOf(plant, open)).toEqual({ panel: 'sop' });
    expect(goOf(plant, done)).toEqual({ panel: 'sop' });
  });

  test('«Просят решить» и ответ на записку (Б5д): ключ — пост, кого спросили или с которого записка; щелчок — журнал', () => {
    const ask: Notice = { kind: 'ask', n: 12, fork: 'visit', head: 'maint', seat: 'production' };
    expect(stopKey(ask)).toBe('ask/production');
    expect(stopKey({ ...ask, seat: 'director' })).toBe('ask/director');
    expect(pauseOf('ask/production')).toBe('ask');
    expect(stopKinds([], ['production', 'director'])).toContain('ask/director');
    expect(stopKinds([], ['production'])).not.toContain('ask/director');
    expect(stopKinds(['ask'], ['production'])).not.toContain('ask/production');
    expect(goOf(plant, ask)).toEqual({ journal: 12 });
    const done: Notice = { kind: 'memoDone', n: 9, head: 'maint', seat: 'quality', ok: 1, of: 1 };
    expect(stopKey(done)).toBe('memoDone/quality');
    expect(pauseOf('memoDone/quality')).toBe('memoDone');
    expect(stopKinds([], ['production'])).not.toContain('memoDone/quality');
    expect(stopKinds(['memoDone'], ['quality'])).not.toContain('memoDone/quality');
    expect(goOf(plant, done)).toEqual({ journal: 9 });
    expect(goOf(plant, { kind: 'memo', n: 9, head: 'maint' })).toEqual({ journal: 9 });
  });

  test('отключённые помнит хранилище окна; чужое, битое и закрытое — ничего не отключено', () => {
    const k = memory();
    expect(keptOff(k)).toEqual([]);
    keepOff(k, ['morning', 'deviation']);
    // порядок — меню, а не щелчков
    expect(k.data.get(PAUSE_KEY)).toBe('["deviation","morning"]');
    expect(keptOff(k)).toEqual(['deviation', 'morning']);
    k.data.set(PAUSE_KEY, '{"morning":true}');
    expect(keptOff(k)).toEqual([]);
    k.data.set(PAUSE_KEY, '["morning","nope"]');
    expect(keptOff(k)).toEqual(['morning']);
    k.data.set(PAUSE_KEY, 'не json');
    expect(keptOff(k)).toEqual([]);
    expect(keptOff(memory(true))).toEqual([]);
    expect(keptOff(undefined)).toEqual([]);
    expect(() => keepOff(memory(true), ['morning'])).not.toThrow();
  });

  test('«До события» без события встаёт через 30 суток', () => {
    expect(EVENT_CAP).toBe(30 * DAY);
  });
});

describe('извещение ведёт на место', () => {
  test('отказ — к машине линии или оборудованию по имени в плане', () => {
    const line = plant.lines[0];
    const last = line.machines.length - 1;
    expect(goOf(plant, { kind: 'failure', machine: line.machines[last].id, part: 'x' })).toEqual({ thing: { kind: 'machine', line: 0, k: last } });
    const eq = plant.equipment.length - 1;
    expect(machineThing(plant, plant.equipment[eq].id)).toEqual({ kind: 'equipment', i: eq });
    expect(goOf(plant, { kind: 'failure', machine: 'нет такой', part: 'x' })).toBeUndefined();
  });

  test('фура — к фуре; материал — к расписанию; заказ — к планёрке; партия — к лаборатории; расследование — к доске', () => {
    expect(goOf(plant, { kind: 'truckWait', truck: 'T7', po: 'P1', supplier: 'sup.api' })).toEqual({ thing: { kind: 'truck', n: 7, customer: false } });
    expect(goOf(plant, { kind: 'materialLate', batch: 'B9', code: '', short: [] })).toEqual({ panel: 'gantt' });
    expect(goOf(plant, { kind: 'orderRisk', order: 'O1', customer: 'cus.national', due: 0, missing: 1, pending: 0, short: ['sku.paracetamol500.n20'] })).toEqual({ panel: 'morning' });
    expect(goOf(plant, { kind: 'lotRejected', lot: 'L1', deviation: 'D1' })).toEqual({ panel: 'lab' });
    expect(goOf(plant, { kind: 'investigation', id: 'I1', batch: 'B2', lot: 'L1', method: 'test.dissolution', code: 'PA002' })).toEqual({ inv: 'I1' });
    expect(goOf(plant, { kind: 'qualLost', person: 'E9', role: 'role.operator', tab: 1009, doc: 'SOP-0015' })).toEqual({ thing: { kind: 'person', n: 9 } });
    expect(goOf(plant, { kind: 'morning', day: 1 })).toEqual({ panel: 'morning' });
    expect(goOf(plant, { kind: 'truck', truck: 'T7', po: 'P1' })).toEqual({ thing: { kind: 'truck', n: 7, customer: false } });
    expect(goOf(plant, { kind: 'letter', id: 'let.c1.truck', from: 'mentor' })).toEqual({ panel: 'letters', letter: 'let.c1.truck' });
  });
});
