const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadCalc } = require('./load');
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, `${a} != ${b}`);
function setup() {
  const c = loadCalc(['calc-measure.js','calc-ruler.js','calc-plan.js','calc-flat.js','calc-3d.js','calc-laser.js']);
  const els = new Map(), storage = new Map();
  c.document.getElementById = id => {
    if (!els.has(id)) els.set(id, { classList:{add(){},remove(){},toggle(){},contains(){return true;}}, style:{}, setAttribute(){}, disabled:false });
    return els.get(id);
  };
  c.localStorage.getItem = key => storage.get(key) || null;
  c.localStorage.setItem = (key,v) => storage.set(key,v);
  const run = s => vm.runInContext(s,c);
  run(`let currentUser = 'test'; measure = Object.assign(newMeasure(), {shape:'free', height:'2.7', turns:[], angles:[]});
    renderMeasure = function(){}; renderRulerSketch = function(){}; renderRulerPad = function(){};`);
  const json = s => JSON.parse(run('JSON.stringify('+s+')'));
  const enter = (idx, deg, len) => {
    run(`rulerEdit('wall', ${idx});`);
    if (idx) run(`rulerDraftDirection(${deg});`);
    run(`rulerBuf = '${len}'; rulerApply(); rulerNext();`);
  };
  return {run,json,enter};
}
test('прямоугольник: все направления выбраны вручную, предпросмотр не сохраняется', () => {
  const {run,json,enter} = setup();
  enter(0,0,4);
  assert.equal(run('rlWallDraft.deg'),null);
  run("rulerBuf = '3'; rulerApply(); rulerNext()");
  assert.deepEqual(json('measure.walls'),['4']);
  run('rulerDraftDirection(90)');
  near(run('rulerGeometry(rulerDraftMeasure()).segs[1].y2'),3);
  assert.deepEqual(json('measure.walls'),['4']);
  run('rulerNext()');
  enter(2,90,4); enter(3,90,3);
  assert.equal(run('rulerGeometry(measure).closed'), true);
  near(run('plFloorArea(plRoomPolygon(measure))'),12);
});
test('косые стены: 37° и −73°, правка существующей стены, отмена предпросмотра', () => {
  const {run,json,enter} = setup();
  enter(0,0,4); enter(1,37,2); enter(2,-73,3);
  near(run('rulerGeometry(measure).segs[1].heading'),37);
  near(run('rulerGeometry(measure).segs[2].heading'),-36);
  const before = json('rulerGeometry(measure).segs');
  run("rulerEdit('wall', 1); rulerDraftAngleInput('37,125');");
  near(run('rulerGeometry(rulerDraftMeasure()).segs[1].heading'),37.125);
  assert.deepEqual(json('rulerGeometry(measure).segs'),before);
  run('rulerClose()');
  assert.deepEqual(json('rulerGeometry(measure).segs'),before);
  run("rulerEdit('wall', 1); rulerDraftAngleInput('-12,5'); rulerNext()");
  near(run('rulerGeometry(measure).segs[1].heading'),-12.5);
  near(run('rulerGeometry(measure).segs[2].heading'),-85.5);
});
test('история: несколько отмен и возвратов, новая ветка, сброс при смене комнаты', () => {
  const {run,json,enter} = setup();
  enter(0,0,4); enter(1,37,2); enter(2,-73,3);
  const end = json('rulerGeometry(measure).segs');
  run('rulerUndoLast(); rulerUndoLast()');
  assert.deepEqual(json('measure.walls'),['4']);
  run('rulerRedoLast(); rulerRedoLast()');
  assert.deepEqual(json('rulerGeometry(measure).segs'),end);
  run('rulerUndoLast()');
  enter(2,0,1.5);
  near(run('rulerGeometry(measure).segs[2].heading'),37);
  assert.equal(run('rulerRedo.length'),0);
  run('rulerResetHistory()');
  assert.equal(run('rulerUndo.length + rulerRedo.length'),0);
});
test('замкнутый непрямоугольный контур: сохранение и повторное открытие; 2D и вход 3D совпадают', () => {
  const {run,json,enter} = setup();
  enter(0,0,4); enter(1,37,2); enter(2,143,4); enter(3,37,2);
  assert.equal(run('rulerGeometry(measure).closed'),true);
  const before = json('rulerGeometry(measure).segs');
  run('saveMeasureDraft(); measure = null; loadMeasureDraft()');
  assert.deepEqual(json('rulerGeometry(measure).segs'),before);
  const points = json('flatRoomPoints(measure,{x:2,y:3}).pts');
  run("flatItems = () => [flatItem('test','test',measure,{x:2,y:3})]");
  assert.deepEqual(json('flatItems().filter(it => it.closed && it.pts.length >= 3)[0].pts'),points);
  const plan = json('plRoomPolygon(measure).segs');
  assert.deepEqual(plan,before);
  near(run('plFloorArea(plRoomPolygon(measure))'),8*Math.sin(37*Math.PI/180));
});
test('дальномер заполняет только длину до подтверждения', () => {
  const {run,json,enter} = setup();
  enter(0,0,4);
  run('laserReceive(3.21)');
  assert.deepEqual(json('measure.walls'),['4']);
  near(run('mNum(rlWallDraft.len)'),3.21);
  assert.equal(run('rlWallDraft.deg'),null);
  run('rulerDraftDirection(-90); rulerNext()');
  near(run('mNum(measure.walls[1])'),3.21);
  near(run('rulerGeometry(measure).segs[1].heading'),-90);
});
