// Смена качества без нового среза завода. Число треугольников за один проход, без теней.
import { expect, test } from 'bun:test';
import { Vector3, type InstancedMesh, Matrix4 } from 'three';
import { Loads, type PalletView } from '../../src/render/loads';
import { DETAIL } from '../../src/render/detail';

const cases: PalletView = { x: 1, y: 2, z: 3, load: 'cases', tag: 'released', turn: 1, fill: 40 };
const meshes = (loads: Loads) => loads.group.children as InstancedMesh[];
const triangles = (loads: Loads) => meshes(loads).reduce((n, m) => n + m.count * m.geometry.index!.count / 3, 0);

test('общий план на низком качестве — 700 полных паллет бенча, возврат без нового среза', () => {
  const loads = new Loads(700);
  loads.set(Array.from({ length: 700 }, (_, x) => ({ ...cases, x })));
  const full = triangles(loads);
  expect(full).toBe(700 * (12 + 40 * 12 + 4));
  loads.setDetail(true, DETAIL.site);
  expect(triangles(loads)).toBe(700 * (12 + 12 + 4));
  loads.setDetail(true, DETAIL.site - 0.5);
  expect(triangles(loads)).toBe(700 * 28);
  loads.setDetail(true, 8);
  expect(triangles(loads)).toBe(full);
  loads.setDetail(true, 28);
  loads.setDetail(false, 28);
  expect(triangles(loads)).toBe(full);
});

test('неполный слой повёрнутой паллеты остаётся на месте, габариты и ярлыки прежние', () => {
  const loads = new Loads(1);
  const row = { ...cases, fill: 19 };
  loads.set([row]);
  const boxes = meshes(loads).find(m => m.count === row.fill)!;
  const tags = meshes(loads).find(m => m.count === 2)!;
  const matrix = (k: number) => {
    const m = new Matrix4();
    boxes.getMatrixAt(k, m);
    return m.elements;
  };
  const bounds = () => {
    boxes.computeBoundingBox();
    return boxes.boundingBox!.getSize(new Vector3()).toArray();
  };
  const size = bounds();
  const top = [16, 17, 18].map(matrix);
  const colors = tags.instanceColor!.array.slice();
  loads.setDetail(true, 28);
  expect(boxes.count).toBe(4);
  expect([1, 2, 3].map(matrix)).toEqual(top);
  bounds().forEach((n, i) => expect(n).toBeCloseTo(size[i], 5));
  expect(tags.instanceColor!.array).toEqual(colors);
  loads.set([{ ...row, fill: 0 }]);
  expect(boxes.count).toBe(0);
  expect(tags.count).toBe(2);
});

test('сетка мешков, бочек и рулонов легче и вблизи, число экземпляров прежнее', () => {
  const loads = new Loads(3);
  loads.set([{ ...cases, load: 'bags' }, { ...cases, load: 'drums' }, { ...cases, load: 'rolls' }]);
  const full = triangles(loads);
  const counts = meshes(loads).map(m => m.count);
  loads.setDetail(true, 6);
  expect(triangles(loads)).toBeLessThan(full / 2);
  expect(meshes(loads).map(m => m.count)).toEqual(counts);
  loads.setDetail(false, 6);
  expect(triangles(loads)).toBe(full);
});
