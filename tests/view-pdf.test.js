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
