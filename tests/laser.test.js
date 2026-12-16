// Дальномер (calc-laser.js): разбор замеров с Bluetooth и из режима клавиатуры, запись в поле «Рулетки».
// Запуск из корня репозитория: node --test
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { loadCalc } = require('./load.js');

function setup() {
  const c = loadCalc(['calc-laser.js']);
  return { c, run: code => JSON.parse(vm.runInContext('JSON.stringify(' + code + ')', c)) };
}
const f32 = (v, pre = []) => { const b = new Uint8Array(pre.length + 4); b.set(pre); new DataView(b.buffer).setFloat32(pre.length, v, true); return [...b]; };

test('текст с дальномера: метры, миллиметры, сантиметры, футы; мусор — нет', () => {
  const { run } = setup();
  const r = run('["3.215", "3,215 m", "3215mm", "321.5 cm", " 2,5м ", "3215", "10ft", "", "abc", "0"].map(laserParseText)');
  assert.deepStrictEqual(r.slice(0, 6).map(v => Math.round(v * 1000) / 1000), [3.215, 3.215, 3.215, 3.215, 2.5, 3.215]);
  assert.strictEqual(Math.round(r[6] * 1000) / 1000, 3.048);
  assert.deepStrictEqual(r.slice(7), [null, null, null]); // NaN в JSON — null
});

test('Bosch GLM: ответ C0 55 10 06, расстояние float32 с 7-го байта; чужие пакеты — нет', () => {
  const { c, run } = setup();
  c.__b = new Uint8Array(f32(4.321, [0xC0, 0x55, 0x10, 0x06, 0, 0, 0]));
  assert.strictEqual(Math.round(run('laserParseBosch(__b)') * 1000), 4321);
  c.__b = new Uint8Array(f32(4.321, [0xC0, 0x55, 0x02, 0x01, 0, 0, 0]));
  assert.strictEqual(run('laserParseBosch(__b)'), null);
});

test('Leica DISTO и неизвестный дальномер: float32 или текст', () => {
  const { c, run } = setup();
  c.__b = new Uint8Array(f32(2.75));
  assert.strictEqual(Math.round(run('laserParseLeica(__b)') * 1000), 2750);
  assert.strictEqual(Math.round(run('laserParseGeneric(__b)') * 1000), 2750);
  c.__b = new Uint8Array([...'D=1.234m\r\n'].map(ch => ch.charCodeAt(0)));
  assert.strictEqual(run('laserParseGeneric(__b)'), 1.234);
});

test('замер — в открытое поле «Рулетки» и к следующей стене; без поля — подсказка', () => {
  const { c, run } = setup();
  vm.runInContext(`var rulerTarget = { kind: 'wall', idx: 0 }, rulerBuf = '', rulerFresh = false, __log = [];
    function rulerSnapshot() { __log.push('snap'); }
    function rulerApply() { __log.push('apply:' + rulerBuf); }
    function rulerNext() { __log.push('next'); }`, c);
  vm.runInContext('laserReceive(3.2149)', c);
  assert.deepStrictEqual(run('__log'), ['snap', 'apply:3,215', 'next']);
  vm.runInContext('rulerTarget = null; laserReceive(1.5)', c);
  assert.match(c.__toasts.pop(), /1,5 м/);
  assert.strictEqual(run('laserLast'), 1.5);
});

test('FNIRSI IR40: длина из поля 05 (мм), площадь и служебные пакеты — нет', () => {
  const { c, run } = setup();
  const hex = h => new Uint8Array(h.split(' ').map(x => parseInt(x, 16)));
  c.__b = hex('00 15 02 01 14 00 00 00 00 02 05 14 00 00 15 E6 02 06 14 00 00 00 00');
  assert.strictEqual(run('laserParseFnirsi(__b)'), 5.606);
  c.__b = hex('00 15 02 01 14 00 00 00 00 02 05 14 00 00 00 79 02 06 14 00 00 00 00');
  assert.strictEqual(run('laserParseFnirsi(__b)'), 0.121);
  c.__b = hex('00 23 02 01 14 00 00 00 03 02 02 14 00 00 00 D9 02 03 14 00 00 00 FB 02 05 14 00 00 00 36 02 06 14 00 00 00 00');
  assert.strictEqual(run('laserParseFnirsi(__b)'), null);
  c.__b = hex('00 0E 02 06 14 00 00 00 00 02 0A 14 00 00 00 01');
  assert.strictEqual(run('laserParseFnirsi(__b)'), null);
});
