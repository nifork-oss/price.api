// 3D-модель (calc-3d.js): проёмы на стене — так же, как в «Рулетке».
// Запуск из корня репозитория: node --test
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { loadCalc } = require('./load.js');

function setup() {
  const c = loadCalc(['calc-measure.js', 'calc-ruler.js', 'calc-3d.js']);
  return code => JSON.parse(vm.runInContext('JSON.stringify(' + code + ')', c));
}
const r = v => Math.round(v * 1000) / 1000;
const round = parts => parts.map(p => ({ ...p, a0: r(p.a0), a1: r(p.a1), y0: r(p.y0), y1: r(p.y1) }));

test('дверь: без отступа — по центру стены, отступ «от угла Б», выражение в ширине; высота по умолчанию 2 м', () => {
  const run = setup();
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "door", w: "0,9", off: "" }, 4, 2.7)')), [{ a0: 1.55, a1: 2.45, y0: 0, y1: 2, kind: 'door' }]);
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "door", w: "0,8+0,1", h: "2,1", off: "0,5", from: "end" }, 4, 2.7)')), [{ a0: 2.6, a1: 3.5, y0: 0, y1: 2.1, kind: 'door' }]);
});

test('окно: подоконник задан или 0,8 м; не выше стены', () => {
  const run = setup();
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "window", w: "1,2", h: "1,4", sill: "0,9", off: "0,3" }, 3, 2.7)')), [{ a0: 0.3, a1: 1.5, y0: 0.9, y1: 2.3, kind: 'window' }]);
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "window", w: "1", h: "2", off: "1" }, 3, 2.5)')), [{ a0: 1, a1: 2, y0: 0.5, y1: 2.5, kind: 'window' }]);
});

test('балконный блок: дверь и окно рядом, дверь — у выбранного угла', () => {
  const run = setup();
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "balcony", w: "1,5", dw: "0,8", h: "1,4", dh: "2,1", off: "0,5" }, 4, 2.7)')),
    [{ a0: 0.5, a1: 1.3, y0: 0, y1: 2.1, kind: 'door' }, { a0: 1.3, a1: 2.8, y0: 0.7, y1: 2.1, kind: 'window' }]);
  const end = round(run('v3OpeningParts({ type: "balcony", w: "1,5", dw: "0,8", h: "1,4", dh: "2,1", off: "0,5", side: "end" }, 4, 2.7)'));
  assert.deepStrictEqual(end.map(p => p.kind), ['door', 'window']);
  assert.ok(end[0].a0 > end[1].a0, 'дверь справа от окна');
});

test('проём без ширины — ничего', () => {
  const run = setup();
  assert.deepStrictEqual(run('v3OpeningParts({ type: "door", w: "" }, 4, 2.7)'), []);
});
