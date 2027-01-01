// 3D-модель (calc-3d.js): проёмы на стене — так же, как в «Рулетке».
// Запуск из корня репозитория: node --test
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { loadCalc } = require('./load.js');

function setup() {
  const c = loadCalc(['calc-measure.js', 'calc-ruler.js', 'calc-molding.js', 'calc-3d.js']);
  return code => JSON.parse(vm.runInContext('JSON.stringify(' + code + ')', c));
}
const r = v => Math.round(v * 1000) / 1000;
const round = parts => parts.map(p => ({ ...p, a0: r(p.a0), a1: r(p.a1), y0: r(p.y0), y1: r(p.y1) }));

test('дверь: без отступа — по центру стены, отступ «от угла Б», выражение в ширине; высота по умолчанию 2 м', () => {
  const run = setup();
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "door", w: "0,9", off: "" }, 4, 2.7)')), [{ a0: 1.55, a1: 2.45, y0: 0, y1: 2, kind: 'door' }]);
  assert.deepStrictEqual(round(run('v3OpeningParts({ type: "door", w: "0,8+0,1", h: "2,1", off: "0,5", from: "end" }, 4, 2.7)')), [{ a0: 2.6, a1: 3.5, y0: 0, y1: 2.1, kind: 'door' }]);
});

test('проход без двери сохраняет отверстие, но не создаёт створку', () => {
  const run = setup();
  const parts = run('v3OpeningParts({ type: "door", pass: true, w: "1,2", h: "2,6", off: "0,7" }, 2.2, 3.2)');
  assert.deepStrictEqual(round(parts), [{ a0: 0.7, a1: 1.9, y0: 0, y1: 2.6, kind: 'pass' }]);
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

test('потолок: ниши и короба с вкладки «Потолок» — полосами вдоль стен, со сдвигом комнаты на плане', () => {
  const run = setup();
  const room = '{ plan: { x: 10, y: 5 }, measure: { walls: ["4", "3", "4", "3"], ceilEls: [' +
    '{ type: "niche", walls: [0], w: "0,25", h: "0,12", light: true },' +
    '{ type: "box", walls: [2], w: "0,3", h: "0,2", off: "0,5", span: "1,5" },' +
    '{ type: "box", walls: [1], w: "0,3", h: "" }] } }';
  const st = run('v3CeilStrips(' + room + ')');
  assert.strictEqual(st.length, 2);   // короб без высоты не рисуется
  const [n, b] = st;
  assert.strictEqual(n.type, 'niche'); assert.strictEqual(n.light, true); assert.strictEqual(r(n.h), 0.12);
  // наружный край ниши — стена 0 от (10,5) до (14,5); внутренний — на 0,25 внутрь комнаты
  assert.deepStrictEqual(n.poly.slice(0, 2).map(p => p.map(r)), [[10, 5], [14, 5]]);
  assert.ok(n.poly.slice(2).every(p => r(Math.abs(p[1] - 5)) === 0.25));
  assert.strictEqual(b.type, 'box'); assert.strictEqual(b.cutA, true); assert.strictEqual(b.cutB, true);
  assert.strictEqual(r(Math.hypot(b.poly[1][0] - b.poly[0][0], b.poly[1][1] - b.poly[0][1])), 1.5);
  assert.deepStrictEqual(run('v3CeilStrips({ plan: { x: 0, y: 0 }, measure: { walls: ["4", "3", "4", "3"] } })'), []);
});

test('потолок: короб с no3d в 3D не рисуется (его заменяет уровень из ceil3d), в расчёте остаётся', () => {
  const run = setup();
  const st = run('v3CeilStrips({ plan: { x: 0, y: 0 }, measure: { walls: ["4", "3", "4", "3"], ceilEls: [' +
    '{ type: "box", walls: [0], w: "0,4", h: "0,2", no3d: true }, { type: "box", walls: [2], w: "0,3", h: "0,2" }] } })');
  assert.strictEqual(st.length, 1);
  assert.strictEqual(st[0].wall, 2);
});

test('уровни потолка (ceil3d): поле выше, зоны ниже и углубление — со сдвигом комнаты на плане; без ceil3d — нет', () => {
  const run = setup();
  const lv = run('v3Levels({ plan: { x: 10, y: 5 }, measure: { ceil3d: { up: "0,2", low: [[[0, 0], [2, 0], [2, 1]]], recess: [{ rect: [1, 1, 3, 2], r: "0,3", h: "0,07" }] } } })');
  assert.strictEqual(r(lv.up), 0.2);
  assert.strictEqual(lv.cornice, true);
  assert.deepStrictEqual(lv.low, [[[10, 5], [12, 5], [12, 6]]]);
  assert.strictEqual(r(lv.recess[0].h), 0.07);
  const xs = lv.recess[0].pts.map(p => p[0]), ys = lv.recess[0].pts.map(p => p[1]);
  assert.deepStrictEqual([r(Math.min(...xs)), r(Math.max(...xs)), r(Math.min(...ys)), r(Math.max(...ys))], [11, 13, 6, 7]);
  assert.deepStrictEqual(lv.arches, []);
  const ar = run('v3Levels({ plan: { x: 1, y: 2 }, measure: { ceil3d: { up: "0,2", arches: [{ a: [1, 0], b: [1, 2], t: "0,44", top: "2,6", r: "0,5" }, { a: [0, 0], b: [0, 0.1] }] } } })').arches;
  assert.strictEqual(ar.length, 1);   // проём короче 0,3 м — не арка
  assert.deepStrictEqual([ar[0].a, ar[0].b], [[2, 2], [2, 4]]);
  assert.deepStrictEqual([r(ar[0].t), r(ar[0].top), r(ar[0].r)], [0.44, 2.6, 0.5]);
  assert.strictEqual(run('v3Levels({ plan: { x: 0, y: 0 }, measure: { walls: ["4"] } })'), null);
});

test('радиус и обрамление применяются к проходу, а прямоугольный портал остаётся открытым', () => {
  const run = setup();
  const arc = run('v3OpeningParts({type:"door",pass:true,w:"1,4",h:"2,6",off:"0,65",archRadius:"0,8",archTrimMm:60},2.7,3.37)');
  assert.deepStrictEqual(round(arc), [{a0:0.65,a1:2.05,y0:0,y1:2.6,kind:'pass',radius:0.7,trim:0.06}]);
  const portal = run('v3OpeningParts({type:"door",pass:true,w:"1,2",h:"2,6",archTrimMm:60},2.2,3.2)');
  assert.strictEqual(portal[0].radius, undefined);
  assert.strictEqual(portal[0].kind, 'pass');
});

test('плинтус и нижний молдинг прерываются у мебели и открытого прохода', () => {
  const run = setup();
  const parts = run('v3WallTrimParts({height:"3",walls:["4","3","4","3"],shape:"rect", openings:[{type:"door",pass:true,wall:0,off:"1,5",w:"1",h:"2,1"}],covers:[{wall:0,off:"0",w:"0,7",h:"2"}],molding:{plinth:{on:true,walls:[0]},wall:[{type:"line",walls:[0],y:"0,9"}]}},0,4)');
  assert.deepStrictEqual(parts.map(p=>[r(p.x0),r(p.x1),p.depth]),[[0.7,1.5,0.015],[2.5,4,0.015],[0.7,1.5,0.01],[2.5,4,0.01]]);
});

test('потолочный кессон сохраняет глубину и размеры внутреннего карниза', () => {
  const run = setup();
  const model = run('v3Levels({plan:{x:1,y:2},measure:{ceil3d:{down:"0,2",recess:[{rect:[0.3,0.2,2,0.8],h:"0,15",cornice:true,corniceMm:{height:80,width:80}},{rect:[0,0,0,2]}]}}})');
  assert.strictEqual(model.down,0.2);
  assert.strictEqual(model.recess.length,1);
  assert.deepStrictEqual(model.recess[0],{pts:[[1.3,2.2],[3,2.2],[3,2.8],[1.3,2.8]],h:0.15,cornice:true,profile:{height:80,width:80}});
});

test('граница цвета берёт высоту молдинга только на его стенах', () => {
  const run = setup();
  const room = '{height:"3",walls:["4","3","4","3"],shape:"rect",molding:{wall:[{type:"line",walls:[0],y:"0,4"}]},finish3d:{wall:{kind:"decor",color:"#dfc8b3"},lower:{kind:"decor",color:"#ae9380"}}}';
  assert.deepStrictEqual(run('v3WallFinish('+room+',0)'),{
    wall:{kind:'decor',color:'#dfc8b3'},lower:{kind:'decor',color:'#ae9380'},split:0.4,
  });
  assert.deepStrictEqual(run('v3WallFinish('+room+',1)'),{
    wall:{kind:'decor',color:'#dfc8b3'},lower:null,split:0,
  });
});

test('ссылка сметы строит общую модель только из явно приложенных комнат', () => {
  const c = loadCalc(['calc-measure.js','calc-ruler.js','calc-flat.js','calc-3d-textures.js','calc-3d.js']);
  const measure = {room:'Холл',shape:'rect',walls:['4','3','4','3'],height:'3',sharePlan3d:{x:1,y:2}};
  c.record = {title:'Расчёт',items:[],rooms:[{id:'one',measure},{id:'other',measure}]};
  const run = () => JSON.parse(vm.runInContext('JSON.stringify(v3InvoiceModel(record))',c));
  assert.equal(run(),null);
  c.record.items=[{name:'3D-модель квартиры',price:0,rooms:[{roomId:'one'}]}];
  const model=run();
  assert.equal(model.rooms.length,1);
  assert.deepStrictEqual(model.items[0].pts,[[1,2],[5,2],[5,5],[1,5]]);
  c.record.items[0].price=1;
  assert.equal(run(),null);
  c.record.id='invoice-one';
  c.snapshot={id:'invoice-two',rooms:[{id:'one',measure}]};
  assert.equal(vm.runInContext('v3InvoiceModel(record,snapshot)',c),null);
  c.snapshot.id='invoice-one';
  assert.equal(vm.runInContext('v3InvoiceModel(record,snapshot).items.length',c),1);
});

test('напольные текстуры бесшовны по осям и различают материалы проекта', () => {
  const c=loadCalc(['calc-3d-textures.js']);
  const run=code=>JSON.parse(vm.runInContext('JSON.stringify('+code+')',c));
  assert.deepStrictEqual(run('V3Texture.sample("checker",0.125,0.125)'),run('V3Texture.sample("checker",1.125,1.125)'));
  assert.notDeepStrictEqual(run('V3Texture.sample("checker",0.125,0.125)'),run('V3Texture.sample("checker",0.375,0.125)'));
  assert.notDeepStrictEqual(run('V3Texture.sample("darkMarble",0.3,0.7)'),run('V3Texture.sample("paleMarble",0.3,0.7)'));
});

test('фигурная перегородка имеет собственные координаты, без задней стены ниши', () => {
  const run=setup();
  const result=run('v3GklScreens({plan:{x:6.845,y:0},measure:{wall3dScreens:[{a:[0.935,0.518],b:[0.935,2.118],x:0.08,width:1.44,bottom:0.83,shoulder:2.43,neck:1.02,top:2.77,radius:0.21,depth:0.14}]}},3.375)');
  assert.equal(result.length,1);
  assert.deepStrictEqual(result[0].a.map(r),[7.78,0.518]);
  assert.deepStrictEqual(result[0].b.map(r),[7.78,2.118]);
  assert.equal(r(result[0].length),1.6);
  assert.equal(result[0].depth,0.14);
  assert.deepStrictEqual(result[0].points[0],[0.08,0.83]);
});

test('ленты в 3D: точки на стене — на лицевой грани, угол — с обеих стен, на потолке посреди комнаты — как есть', () => {
  const c = loadCalc(['calc-measure.js', 'calc-ruler.js', 'calc-flat.js', 'calc-3d.js']);
  c.R = { plan: { x: 10, y: 5 }, measure: { tapes3d: [
    { n: 1, done: true, name: 'Угол', p: [[0, 0, 0], [0, 0, 3]] },
    { n: 2, p: [[1, 0, 3], [2, 0, 3]] },
    { n: 3, p: [[1, 1, 3], [2, 1, 3]] },
    { n: 4, p: [[1, 'x', 3], [2, 1, 3]] }, { n: 5, arch: 0 }, null] } };
  const t = JSON.parse(vm.runInContext('JSON.stringify(((b) => v3Tapes(R, b, b, null))([[10, 5], [14, 5], [14, 8], [10, 8]]))', c));
  assert.deepStrictEqual(t.map(e => [e.n, e.done, e.pts[0].map(r)]), [[1, true, [10.06, 5.06, 0]], [2, false, [11, 5.06, 3]], [3, false, [11, 6, 3]]]);
});

test('окно exact3d — до самого угла, а не 90% стены', () => {
  const run = setup();
  const w = 'type: "window", w: "2,89", h: "2,33", sill: "0,91", off: "0"';
  assert.strictEqual(r(run(`v3OpeningParts({ ${w} }, 2.89, 3.35)`)[0].a1), 2.601);
  assert.deepStrictEqual(round(run(`v3OpeningParts({ ${w}, exact3d: true }, 2.89, 3.35)`)), [{ a0: 0, a1: 2.89, y0: 0.91, y1: 3.24, kind: 'window' }]);
});

test('скруглённый угол: стены укорочены на радиус, номера те же, дуга касается обеих', () => {
  const run = setup();
  const code = list => `(x => ({ cuts: x.cuts, poly: x.poly }))(v3RoundCorners([[0, 0], [4, 0], [4, 3], [0, 3]], ${list}))`;
  const res = run(code('[{ wall: 2, r: 0.2 }, { wall: 9, r: 1 }, null]'));
  assert.deepStrictEqual(res.cuts.map(c => c.map(r)), [[0, 0.2], [0.2, 0], [0, 0], [0, 0]]);
  assert.strictEqual(res.poly.length, 3 + 13);
  assert.deepStrictEqual([res.poly[1].map(r), res.poly[13].map(r)], [[3.8, 0], [4, 0.2]]);
  assert.ok(res.poly.slice(1, 14).every(p => r(Math.hypot(p[0] - 3.8, p[1] - 0.2)) === 0.2));
  assert.strictEqual(run(code('undefined')).poly.length, 4);
});

test('раскраска посчитанного: дверь и окно вырезаются из стены, площадь сходится', () => {
  const run = setup();
  const res = run('v3PaintRects(0, 5, 0, 3, [{ a0: 1, a1: 2, y0: 0, y1: 2 }, { a0: 3, a1: 4, y0: 1, y1: 2.5 }])');
  assert.strictEqual(r(res.reduce((s, [a, b, c, d]) => s + (b - a) * (d - c), 0)), 15 - 2 - 1.5);
  assert.ok(res.every(([a, b, c, d]) => b > a && d > c));
  assert.deepStrictEqual(run('v3PaintRects(0.1, 2, 0, 3, [])'), [[0.1, 2, 0, 3]]);
});

test('ниши углом «Г»: вторая без общей части, стенка не перегораживает соседнюю', () => {
  const run = setup();
  const area = list => r(list.reduce((s, p) => s + (p[2][0] - p[0][0]) * (p[2][1] - p[0][1]), 0));
  const a = '[[4, 0], [4.2, 0], [4.2, 3], [4, 3]]', b = '[[3, 2.8], [4.2, 2.8], [4.2, 3], [3, 3]]';
  assert.strictEqual(area(run(`v3PolyMinusNiches(${b}, [${a}])`)), 0.2);
  assert.strictEqual(run(`v3PolyMinusNiches(${b}, [])`).length, 1);
  // не по осям — без изменений
  assert.strictEqual(run(`v3PolyMinusNiches([[0, 0], [1, 1], [0, 2], [-1, 1]], [${a}])`).length, 1);
  assert.deepStrictEqual(run(`v3SegOutside([4, 0], [4, 3], [${b}])`).map(q => q.map(p => p.map(r))), [[[4, 0], [4, 2.8]]]);
  assert.deepStrictEqual(run('v3SegOutside([0, 0], [1, 0], [])'), [[[0, 0], [1, 0]]]);
});

test('теневой зазор у углубления: потолок шире борта на толщину листа, без gap — как раньше', () => {
  const run = setup();
  const lv = e => run(`v3Levels({ plan: { x: 1, y: 0 }, measure: { ceil3d: { recess: [${e}] } } }).recess[0]`);
  const a = lv('{ rect: [0, 0, 5, 3], r: 0.5, h: 0.05, gap: 0.01 }');
  const span = (p, i) => [Math.min(...p.map(q => q[i])), Math.max(...p.map(q => q[i]))].map(v => Math.round(v * 1e4) / 1e4);
  assert.strictEqual(a.gap.h, 0.01);
  assert.deepStrictEqual([span(a.pts, 0), span(a.gap.pts, 0), span(a.gap.pts, 1)], [[1, 6], [0.9875, 6.0125], [-0.0125, 3.0125]]);
  assert.strictEqual(lv('{ rect: [0, 0, 5, 3], h: 0.05 }').gap, undefined);
});

test('трек на потолке: точки сдвинуты на место комнаты, неверные записи пропускаются', () => {
  const run = setup();
  const tr = list => run(`v3Tracks({ plan: { x: 1, y: 2 }, measure: { tracks3d: ${list} } })`);
  assert.deepStrictEqual(tr('[{ p: [[2, 5], [5, 5], [5, 4]] }]'), [{ p: [[3, 7], [6, 7], [6, 6]], w: 0.03, flush: false }]);
  assert.strictEqual(tr('[{ p: [[2, 5], [5, 5]], flush: true }]')[0].flush, true);
  assert.deepStrictEqual(tr('[null, {}, { p: [[1, 1]] }, { p: [[1, "a"], [2, 2]] }]'), []);
  assert.deepStrictEqual(tr('undefined'), []);
});

test('светильники и вытяжки: место комнаты, размер по умолчанию, неверные записи пропускаются', () => {
  const run = setup();
  const fx = list => run(`v3Fixtures({ plan: { x: 1, y: 2 }, measure: { fixtures3d: ${list} } })`);
  assert.deepStrictEqual(fx('[{ t: "spot", x: 0.5, y: 1, z: 3.05 }, { t: "vent", x: -0.5, y: 0, z: 3.25, d: 0.2 }]'),
    [{ vent: false, x: 1.5, y: 3, z: 3.05, d: 0.12 }, { vent: true, x: 0.5, y: 2, z: 3.25, d: 0.2 }]);
  assert.deepStrictEqual(fx('[null, { t: "lamp", x: 1, y: 1, z: 3 }, { t: "spot", x: 1, z: 3 }, { t: "spot", x: 1, y: 1 }]'), []);
});
