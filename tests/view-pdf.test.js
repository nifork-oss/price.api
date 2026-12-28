// PDF со страницы счёта (view-pdf.js): что попадает в файл и где кончаются листы.
const test = require('node:test');
const assert = require('node:assert');
const { loadCalc } = require('./load.js');

function setup() {
  const c = loadCalc(['view-pdf.js']);
  c.roomsLine = () => '';
  c.escapeHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return c;
}
const rec = {
  id: 'inv_1', docType: 'invoice', date: '28.12.2026, 13:27:17', client: 'Арсен прораб', objectName: 'Тогоева', address: 'Дом 1',
  title: 'Потолки', note: 'Первая строка\nВторая строка', total: 150, payments: [{ amount: 77, date: '01.01.2027' }],
  items: [{ name: 'База', qty: 2, unit: 'м²', price: 75, location: 'Зал' }],
};

test('имена из счёта, оплаты и описание сами в PDF не попадают', () => {
  const html = setup().vpDocHtml(rec, { from: '', to: ' ', place: 'Дом 1', note: false });
  for (const hidden of ['Арсен', 'Заказчик', 'От кого', 'Кому', 'Первая строка', '77', 'inv_1']) assert.ok(!html.includes(hidden), hidden);
  for (const shown of ['Дом 1', 'База', 'Зал', 'Потолки', 'Итого: 150 ₽']) assert.ok(html.includes(shown), shown);
});

test('вписанные «От кого», «Кому» и описание печатаются, разметка экранируется', () => {
  const html = setup().vpDocHtml(rec, { from: 'ООО <b>', to: 'Иван', place: '', note: true });
  assert.ok(html.includes('От кого:</b> ООО &lt;b>') && html.includes('Кому:</b> Иван'));
  assert.ok(html.includes('Первая строка</div>') && html.includes('Вторая строка</div>'));
  assert.ok(!html.includes('Объект:'));
});

test('имя файла — без заказчика', () => {
  assert.strictEqual(setup().vpFileName(rec), 'Schet_28-12-2026.pdf');
});

test('листы кончаются на границе строки; слишком высокая строка режется по листу', () => {
  const cuts = (...a) => JSON.parse(JSON.stringify(setup().vpPageCuts(...a)));
  assert.deepStrictEqual(cuts([40, 90, 130, 180], 200, 100), [0, 90, 180, 200]);
  assert.deepStrictEqual(cuts([50], 80, 100), [0, 80]);
  assert.deepStrictEqual(cuts([250], 260, 100), [0, 100, 200, 260]);
});

const plain = v => JSON.parse(JSON.stringify(v));
const two = { ...rec, total: 1150, items: [
  { name: 'База', qty: 2, unit: 'м²', price: 75, location: 'Зал 1,5; кухня 0,5' }, { name: 'Ленты', qty: 4, unit: 'пог. м', price: 250, location: 'Углы' }] };

test('процент в ценах: в PDF его не видно, строки сходятся с итогом', () => {
  const c = setup(), r = plain(c.vpCalc(two, { pct: 10 }));
  assert.deepStrictEqual(r.rows.map(x => [x.price, x.sum]), [[82.5, 165], [275, 1100]]);
  assert.strictEqual(r.total, 1265);
  assert.strictEqual(r.extra, 0);
  const html = c.vpDocHtml(two, { pct: 10, label: 'Услуги прораба' });
  assert.ok(!html.includes('прораба') && !html.includes('10%') && !html.includes('Сумма работ'));
});

test('процент отдельной строкой: цены прежние', () => {
  const c = setup(), r = plain(c.vpCalc(two, { pct: 10, show: true }));
  assert.deepStrictEqual([r.rows[0].price, r.sub, r.extra, r.total], [75, 1150, 115, 1265]);
  assert.ok(c.vpDocHtml(two, { pct: 10, show: true, label: 'Организация' }).includes('Организация 10%: 115 ₽'));
});

test('свои цены и объёмы: 0 убирает работу, разбивка по комнатам не спорит с новым объёмом, счёт не меняется', () => {
  const c = setup(), before = JSON.stringify(two);
  const r = plain(c.vpCalc(two, { items: { 0: { qty: 3, price: 100 } } }));
  assert.deepStrictEqual([r.rows[0].sum, r.rows[0].place, r.rows[1].place, r.total], [300, '', 'Углы', 1300]);
  assert.deepStrictEqual(plain(c.vpCalc(two, { items: { 1: { qty: 0 } } })).rows.map(x => x.name), ['База']);
  assert.strictEqual(JSON.stringify(two), before);
});

test('без правок итог как в счёте, скидка учитывается', () => {
  const c = setup();
  assert.strictEqual(c.vpCalc(two, {}).total, 1150);
  assert.strictEqual(c.vpCalc({ ...two, discount: { kind: 'pct', value: 10 } }, {}).total, 1035);
  assert.strictEqual(c.vpCalc({ ...two, discount: { kind: 'rub', value: 150 } }, {}).total, 1000);
});

test('числа с запятой и пробелом понятны, остальное — ошибка', () => {
  const c = setup();
  assert.deepStrictEqual(['96,97', '1 200', '0', '', '-5', 'пять'].map(x => c.vpParse(x)), [96.97, 1200, 0, null, null, null]);
});
