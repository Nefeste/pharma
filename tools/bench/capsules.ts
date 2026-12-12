// Первый договор. От общего снимка до конца сценария, без изменений состояния напрямую.
import { db } from '../../src/content';
import { playerStart } from '../../src/engine/carry';
import { DAY, HOUR, momentOf } from '../../src/engine/core/calendar';
import { fingerprint } from '../../src/engine/core/hash';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryCompletedAt, deliveryDeadline, firstDeliveryOf } from '../../src/engine/first-delivery';
import { goalSpan } from '../../src/engine/goals';
import { openAsk } from '../../src/engine/heads';
import { check } from '../../src/engine/invariants';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command, PlantState } from '../../src/engine/types';

function issue(s: PlantState, cmd: Command) {
  const bad = apply(db, s, cmd).find(n => n.kind === 'refused');
  if (bad) throw new Error(JSON.stringify({ cmd, bad }));
}

function until(s: PlantState, at: number) {
  while (s.t < at) issue(s, { kind: 'advance', seconds: Math.min(DAY, at - s.t) });
}

function prepare(carry: boolean, seed: number) {
  const s = newPlant(db, { scenario: carry ? 'scn.c3' : 'scn.c4', seed });
  if (carry) {
    issue(s, { kind: 'letter', op: 'skipAll' });
    until(s, goalSpan(db, s).to!);
    issue(s, { kind: 'next' });
    until(s, playerStart(db, s));
  }
  issue(s, { kind: 'letter', op: 'skipAll' });
  const c = firstDeliveryOf(s)!;
  const end = deliveryDeadline(c);
  const product = db.skus[c.delivery.sku].product;
  // До кануна решения по досье все отделы работают сами. На посту производства оставляем
  // производство и техслужбу коллегам, а от планирования ждём предложение по договору.
  while (s.t < end) {
    const project = Object.values(s.portfolio?.projects ?? {}).find(p => p.product === product);
    if (project?.dossier && project.dossier.decide <= momentOf(s.start, s.t).day + 1) break;
    until(s, Math.min(end, s.t + DAY));
  }
  issue(s, { kind: 'seat', seats: ['production'] });
  for (const head of ['mes', 'maint'] as const) issue(s, { kind: 'mode', head, mode: 'auto', by: 'player' });
  while (s.t < end && !openAsk(s, 'delivery:' + c.id)) until(s, Math.min(end, s.t + HOUR));
  return s;
}

function totals(s: PlantState, start: number) {
  const c = firstDeliveryOf(s)!;
  const id = c.delivery.order;
  const other = Object.values(s.orders).filter(o => o.id !== id && o.shipment && s.shipments[o.shipment]?.t > start);
  const jobs = Object.values(s.batches).filter(b => b.for?.kind === 'order' && b.for.order === id);
  return { at: s.t, balance: s.cash.balance, other: other.length, jobs: jobs.length,
    shipped: id ? s.orders[id].lines[0].shipped : 0, delivered: deliveryCompletedAt(s, c) };
}

function compare(s: PlantState) {
  const c = firstDeliveryOf(s)!;
  const n = openAsk(s, 'delivery:' + c.id)?.n;
  console.log(JSON.stringify({ contract: c.id, order: c.delivery.order, from: playerStart(db, s),
    due: deliveryDeadline(c), choice: n, point: fingerprint(s), ...totals(s, s.t) }));
  if (n === undefined) return;
  const save = toSave(s);
  for (const branch of ['accept', 'delegate', 'wait']) {
    const p = fromSave(db, save);
    const contract = firstDeliveryOf(p)!;
    if (branch === 'accept') issue(p, { kind: 'accept', n });
    if (branch === 'delegate') issue(p, { kind: 'mode', head: 'plan', mode: 'auto', by: 'player' });
    const end = deliveryDeadline(contract);
    const dates = [0, 1, 7, 30].map(day => s.t + day * DAY).filter(at => at <= end);
    const points = [];
    while (true) {
      if (p.t === dates[0]) {
        points.push(totals(p, s.t));
        dates.shift();
      }
      if (p.t >= end || deliveryCompletedAt(p, contract) !== undefined) break;
      until(p, Math.min(end, p.t + DAY, dates[0] ?? end));
    }
    const errors = check(db, p);
    console.log(JSON.stringify({ branch, points, result: totals(p, s.t), errors }));
    if (errors.length) throw new Error(errors.join(', '));
  }
}

const arg = (key: string) => {
  const i = process.argv.indexOf('--' + key);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const seed = Number(arg('seed') ?? 1);
const carry = process.argv.includes('--carry');
const start = arg('start');
const s = start ? fromSave(db, await Bun.file(start).text()) : prepare(carry, seed);
if (s.scenario !== 'scn.c4') throw new Error('Нужен снимок «Капсул»');
console.log(JSON.stringify({ seed: s.seed, carry: !!s.story.campaign?.from.includes('scn.c3'), start }));
const out = arg('out');
if (out) await Bun.write(out, toSave(s));
compare(s);
