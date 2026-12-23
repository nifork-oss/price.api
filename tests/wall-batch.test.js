const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadCalc}=require('./load');
function setup() {
  const c=loadCalc(['calc-measure.js','calc-ruler.js','calc-laser.js','calc-wall-batch.js','calc-plan.js','calc-flat.js']);
  const els=new Map(),storage=new Map();
  c.document.getElementById=id=>{
    if(!els.has(id)) els.set(id,{classList:{add(){},remove(){},toggle(){},contains(){return true;}},style:{},setAttribute(){}});
    return els.get(id);
  };
  c.localStorage.getItem=k=>storage.get(k)||null;
  c.localStorage.setItem=(k,v)=>storage.set(k,v);
  const run=s=>vm.runInContext(s,c),json=s=>JSON.parse(run('JSON.stringify('+s+')'));
  run(`let currentUser='test'; measure=Object.assign(newMeasure(),{height:'2,7'});
    renderMeasure=()=>{}; renderRulerSketch=()=>{}; renderRulerPad=()=>{};
    laserDev={kind:'fnirsi',device:{}}; laserConnected=true;`);
  const shape=turns=>{
    run('rulerBatchOpen()');turns.forEach(t=>run(`rulerBatchAddTurn(${t})`));run('rulerBatchFinishShape()');
  };
  const measureAll=lengths=>{run('rulerBatchStart()');lengths.forEach(m=>run(`laserReceive(${m},'fnirsi')`));};
  return {c,run,json,shape,measureAll};
}
test('прямоугольник: схема замкнута до замеров, последовательность и 3D вход',()=>{
  const {run,json,shape,measureAll}=setup();
  shape([90,90,90]);
  assert.deepEqual(json('measure.walls'),['','','','']);
  assert.ok(run('rulerBatchScheme(rlBatch.turns).closed'));
  measureAll([4,3,4,3]);
  assert.deepEqual(json('measure.walls'),['4','3','4','3']);
  assert.equal(run('rulerBatchNext()'),-1);
  assert.equal(run('rlBatch.running'),false);
  assert.ok(run('rulerGeometry(measure).closed'));
  assert.ok(run('Math.abs(plFloorArea(plRoomPolygon(measure))-12)<1e-8'));
  assert.equal(json('flatItem("x","x",measure,{x:0,y:0}).pts').length,4);
  run("laserReceive(9,'fnirsi')");
  assert.deepEqual(json('measure.walls'),['4','3','4','3']);
});
test('произвольные повороты 37/143°, вход 3D, перезагрузка черновика',()=>{
  const {run,json,shape,measureAll}=setup();
  shape([37,143,37]);
  measureAll([4,2,4,2]);
  assert.ok(run('rulerGeometry(measure).closed'));
  assert.ok(run('Math.abs(rulerGeometry(measure).segs[1].heading-37)<1e-8'));
  assert.ok(run('Math.abs(plFloorArea(plRoomPolygon(measure))-8*Math.sin(37*Math.PI/180))<1e-8'));
  const pts=json('flatRoomPoints(measure,{x:1,y:2}).pts');
  run('rulerBatchReset(); measure=null; loadMeasureDraft()');
  assert.deepEqual(json('flatRoomPoints(measure,{x:1,y:2}).pts'),pts);
});
test('незамкнутая схема не меняет данные; отмена и возврат поворота',()=>{
  const {run,json}=setup();
  run('rulerBatchOpen(); rulerBatchAddTurn(0); rulerBatchAddTurn(37); rulerBatchFinishShape()');
  assert.deepEqual(json('measure.walls'),['']);
  assert.equal(run('rlBatch.phase'),'shape');
  run('rulerBatchTurnHistory(false); rulerBatchTurnHistory(true)');
  assert.deepEqual(json('rlBatch.turns'),[0,37]);
});
test('ошибка размера: разрыв показан, длины не исправлены; перемер, undo/redo',()=>{
  const {run,json,shape,measureAll}=setup();
  shape([90,90,90]);measureAll([4,3,4.4,3]);
  assert.ok(run('Math.abs(rulerGeometry(measure).gap-.4)<1e-8'));
  assert.match(run('rulerBatchHtml()'),/Расхождение: 400 мм/);
  assert.deepEqual(json('measure.walls'),['4','3','4,4','3']);
  run("rulerBatchStart(2); laserReceive(4,'fnirsi')");
  assert.ok(run('rulerGeometry(measure).closed'));
  run('rulerUndoLast()');
  assert.deepEqual(json('measure.walls'),['4','3','4,4','3']);
  assert.equal(run('rlBatch.running'),false);
  run('rulerRedoLast()');
  assert.ok(run('rulerGeometry(measure).closed'));
});
test('обрыв связи, повтор события, старый обработчик и равные отдельные замеры', async()=>{
  const {c,run,json,shape}=setup();
  shape([90,90,90]);run('rulerBatchStart()');
  const handlers=new Set();
  c.__ch={addEventListener:(k,fn)=>handlers.add(fn),removeEventListener:(k,fn)=>handlers.delete(fn),startNotifications:async()=>{}};
  c.__dev={gatt:{connect:async()=>({getPrimaryService:async()=>({getCharacteristic:async()=>c.__ch})})}};
  run("laserDev={kind:'fnirsi',device:__dev,name:'IR40'}");
  await run('laserOpen()');assert.equal(handlers.size,1);
  const packet=mm=>{const b=new Uint8Array([0,21,2,1,20,0,0,0,0,2,5,20,0,0,0,0,2,6,20,0,0,0,0]);new DataView(b.buffer).setUint32(12,mm,false);return {target:{value:new DataView(b.buffer)}}};
  const ev=packet(3000);c.__ev=ev;
  run('laserHandleNotification(laserDev,laserEpoch,__ev,laserParseFnirsi,1000)');
  run('laserHandleNotification(laserDev,laserEpoch,__ev,laserParseFnirsi,1001)');
  c.__ev=packet(3000);
  run('laserHandleNotification(laserDev,laserEpoch,__ev,laserParseFnirsi,1100)');
  assert.deepEqual(json('measure.walls'),['3','','','']);
  const old=[...handlers][0];
  run('laserOnDrop()');assert.equal(handlers.size,0);
  old(packet(6000));assert.equal(run('rlBatch.idx'),1);
  await run('laserOpen()');assert.equal(handlers.size,1);
  old(packet(6000));assert.equal(run('rlBatch.idx'),1);
  c.__ev=packet(3000);
  run('laserHandleNotification(laserDev,laserEpoch,__ev,laserParseFnirsi,2000)');
  assert.deepEqual(json('measure.walls'),['3','3','','']);
  assert.equal(run('rlBatch.idx'),2);
  run("laserReceive(9,'leica'); rulerBatchPause(); laserReceive(9,'fnirsi')");
  assert.deepEqual(json('measure.walls'),['3','3','','']);
  run("rulerBatchStart(); laserReceive(3,'fnirsi'); laserReceive(3,'fnirsi')");
  assert.ok(run('rulerGeometry(measure).closed'));
});
test('частичный обмер можно открыть повторно и продолжить с первого пустого поля',()=>{
  const {run,json,shape}=setup();
  shape([90,90,90]);run("rulerBatchStart(); laserReceive(4,'fnirsi'); rulerBatchExit(); rulerBatchOpen(); rulerBatchStart()");
  assert.equal(run('rlBatch.idx'),1);
  assert.deepEqual(json('measure.walls'),['4','','','']);
  run('rulerBatchExit()'); assert.equal(run('rlBatch'),null);
});
