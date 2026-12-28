// PDF прямо на странице счёта (view.html): «Скачать PDF» и «Поделиться».
// PDF могут переслать дальше, поэтому имена из счёта сами в него не попадают: «От кого» и «Кому»
// человек вписывает перед скачиванием, пустые строки не печатаются. Оплаты и ссылка на счёт тоже не печатаются.
// Прораб может добавить свой процент и поменять цены и объёмы — только в PDF. На сервер ничего не уходит,
// правки помнит этот браузер (localStorage, vpdf:<id счёта>).
const VP_LIBS = [
  ['html2canvas', 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'],
  ['jspdf', 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'],
];
const VP_W = 750;                                   // ширина листа на экране, px
const VP_PAD = 36;                                  // поля сверху и снизу каждого листа, px
const VP_PAGE = Math.floor(VP_W * 297 / 210);       // высота листа А4 в тех же px
let vpRec = null, vpReady = null, vpBusy = false;

// библиотеки нужны только для PDF — грузим по нажатию, а не вместе со страницей
function vpLoadLib([name, src]) {
  if (window[name]) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => ok();
    s.onerror = () => { s.remove(); fail(new Error('Не удалось загрузить модуль PDF. Проверьте интернет и повторите.')); };
    document.head.append(s);
  });
}

const vpNum = (n, d = 3) => Number(n || 0).toLocaleString('ru-RU', { maximumFractionDigits: d });
const vpRub = n => vpNum(n, 2) + ' ₽';

const vpR2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
// «96,97» и «1 200» — тоже числа; пусто, минус или буквы — null
function vpParse(v) {
  const t = String(v ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^(\d+\.?\d*|\.\d+)$/.test(t) && Number(t) <= 1e9 ? Number(t) : null;
}

// Строки и итоги для PDF. opt.items — {номер позиции: {qty, price}}, opt.pct — процент прораба,
// opt.show — показать его отдельной строкой (иначе он уже в ценах и в PDF не виден).
function vpCalc(rec, opt) {
  const edits = opt.items || {}, pct = Math.max(0, Number(opt.pct) || 0);
  const inPrice = pct > 0 && !opt.show;
  const rows = [];
  let sub = 0;
  (rec.items || []).forEach((i, idx) => {
    if (i.name === '3D-модель квартиры' && Number(i.price) === 0) return;
    const e = edits[idx] || {}, was = Number(i.qty) || 0;
    const qty = e.qty ?? was, base = e.price ?? (Number(i.price) || 0);
    if (qty === 0 && was !== 0) return;               // объём 0 — работу убрали из PDF
    const price = inPrice ? vpR2(base * (1 + pct / 100)) : base;
    const sum = vpR2(qty * price);
    sub += qty * price;                               // округляем один раз, как в счёте
    let place = roomsLine(i) || i.location || '';
    if (qty !== was && /\d/.test(place)) place = '';   // метры по комнатам уже не сходятся с новым объёмом
    rows.push({ name: i.name, unit: i.unit || '', qty, price, sum, place });
  });
  sub = vpR2(sub);
  const d = rec.discount, val = d ? Number(d.value) || 0 : 0;
  const off = d ? Math.min(sub, vpR2(d.kind === 'pct' ? sub * val / 100 : val)) : 0;
  const extra = pct > 0 && opt.show ? vpR2((sub - off) * pct / 100) : 0;
  return { rows, sub, off, extra, total: vpR2(sub - off + extra) };
}

// Содержимое PDF. data-b — здесь можно закончить лист: строки таблицы не режутся пополам.
function vpDocHtml(rec, opt) {
  const estimate = rec.docType === 'estimate';
  const clean = v => String(v || '').trim();
  const meta = [['Дата', String(rec.date || '').split(',')[0]], ['От кого', opt.from], ['Кому', opt.to], ['Объект', opt.place]]
    .filter(([, v]) => clean(v)).map(([k, v]) => `<p data-b style="margin:0;padding:3px 0;"><b>${k}:</b> ${escapeHtml(clean(v))}</p>`).join('');
  const cell = 'border:1px solid #cfd5dd;padding:8px;';
  const c = vpCalc(rec, opt);
  const rows = c.rows.map(r => `<tr data-b><td style="${cell}">${escapeHtml(r.name)}${r.place ? `<div style="font-size:11px;color:#3a4350;margin-top:2px;">${escapeHtml(r.place)}</div>` : ''}</td>
<td style="${cell}text-align:center;white-space:nowrap;">${vpNum(r.qty)} ${escapeHtml(r.unit)}</td>
<td style="${cell}text-align:right;white-space:nowrap;">${vpRub(r.price)}</td>
<td style="${cell}text-align:right;white-space:nowrap;">${vpRub(r.sum)}</td></tr>`).join('');
  const line = (text, pad) => `<p style="text-align:right;margin:0;padding:${pad}px 0 0;">${text}</p>`;
  const discount = (c.off > 0 || c.extra > 0 ? line(`Сумма работ: ${vpRub(c.sub)}`, 12) : '')
    + (c.off > 0 ? line(`Скидка: −${vpRub(c.off)}`, 4) : '')
    + (c.extra > 0 ? line(`${escapeHtml(clean(opt.label) || 'Услуги прораба')} ${vpNum(opt.pct, 2)}%: ${vpRub(c.extra)}`, 4) : '');
  const note = opt.note && clean(rec.note)
    ? `<div style="margin-top:22px;padding-left:12px;border-left:3px solid #e8a900;font-size:12.5px;line-height:1.45;color:#33404f;">${clean(rec.note).split('\n')
      .map(l => `<div data-b>${escapeHtml(l) || '&nbsp;'}</div>`).join('')}</div>` : '';
  return `<h1 data-b style="margin:0 0 10px;padding:0 0 8px;border-bottom:2px solid #14181f;font-size:24px;color:#14181f;">${estimate ? 'Предварительный расчёт' : 'Счёт'}</h1>
${clean(rec.title) ? `<p data-b style="margin:0;padding:0 0 6px;font-size:16px;font-weight:700;">${escapeHtml(rec.title)}</p>` : ''}
${meta}
<table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:13px;"><thead><tr style="background:#f4f6f8;">
<th style="${cell}text-align:left;">Работа</th><th style="${cell}">Объём</th><th style="${cell}text-align:right;">Цена</th><th style="${cell}text-align:right;">Сумма</th></tr></thead><tbody>${rows}</tbody></table>
<div data-b>${discount}<p style="text-align:right;margin:0;padding:14px 0 4px;font-size:19px;font-weight:700;">${estimate ? 'Итого по расчёту' : 'Итого'}: ${vpRub(c.total)}</p></div>${note}`;
}

// Где кончаются листы: последняя граница строки, которая ещё помещается
function vpPageCuts(bounds, height, page) {
  const cuts = [0];
  while (height - cuts[cuts.length - 1] > page) {
    const from = cuts[cuts.length - 1];
    const fit = bounds.filter(b => b > from + 1 && b <= from + page);
    cuts.push(fit.length ? Math.max(...fit) : from + page);
  }
  cuts.push(height);
  return cuts;
}

function vpFileName(rec) {
  return `${rec.docType === 'estimate' ? 'Raschet' : 'Schet'}_${(String(rec.date || '').split(',')[0].match(/\d+/g) || ['PDF']).join('-')}.pdf`;
}

async function vpBuild(rec, opt) {
  await Promise.all(VP_LIBS.map(vpLoadLib));
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;left:0;top:${window.scrollY || 0}px;z-index:-1;width:${VP_W}px;padding:0 36px;box-sizing:border-box;background:#fff;color:#1d2733;font:14px/1.35 Arial,sans-serif;overflow-wrap:anywhere;`;
  box.innerHTML = vpDocHtml(rec, opt);
  document.body.append(box);
  try {
    const top = box.getBoundingClientRect().top, height = Math.ceil(box.getBoundingClientRect().height);
    const bounds = [...box.querySelectorAll('[data-b]')].map(el => Math.ceil(el.getBoundingClientRect().bottom - top));
    // у телефонов есть предел размера холста — у очень длинного счёта снижаем чёткость
    const scale = Math.min(2, Math.sqrt(16e6 / (VP_W * height)));
    const canvas = await html2canvas(box, { scale, backgroundColor: '#ffffff', logging: false, windowWidth: VP_W });
    const pdf = new window.jspdf.jsPDF('p', 'mm', 'a4'), mm = 210 / VP_W;
    const cuts = vpPageCuts(bounds, height, VP_PAGE - VP_PAD * 2);
    for (let i = 1; i < cuts.length; i++) {
      const y = Math.round(cuts[i - 1] * scale), h = Math.min(canvas.height, Math.round(cuts[i] * scale)) - y;
      if (h <= 0) continue;
      const part = document.createElement('canvas');
      part.width = canvas.width; part.height = h;
      part.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
      if (i > 1) pdf.addPage();
      pdf.addImage(part.toDataURL('image/jpeg', 0.93), 'JPEG', 0, VP_PAD * mm, 210, h / scale * mm);
    }
    return pdf.output('blob');
  } finally { box.remove(); }
}

function vpSave(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function vpButtonsHtml() {
  return `<div class="vp-row"><button type="button" class="vp-btn vp-main" onclick="vpOpen('share')">Поделиться PDF</button><button type="button" class="vp-btn" onclick="vpOpen('save')">Скачать PDF</button></div>`;
}

// Правки прораба на этом телефоне. Если мастер потом изменил позицию, старая правка к ней не применяется.
const vpKey = rec => 'vpdf:' + rec.id;
function vpLoad(rec) {
  let o = null;
  try { o = JSON.parse(localStorage.getItem(vpKey(rec))); } catch (e) { /* нет или испорчено — с чистого листа */ }
  if (!o || typeof o !== 'object') return {};
  const items = {};
  for (const [idx, e] of Object.entries(o.items || {})) {
    const i = (rec.items || [])[idx];
    if (i && e && e.was === vpWas(i)) items[idx] = e;
  }
  return { ...o, items };
}
const vpWas = i => JSON.stringify([i.name, Number(i.qty), Number(i.price)]);
function vpStore(rec, opt) { try { localStorage.setItem(vpKey(rec), JSON.stringify(opt)); } catch (e) { /* память закрыта — просто не запомним */ } }

// Читает окно. bad — поля, где вместо числа что-то другое.
function vpRead(d) {
  const val = id => (d.querySelector(id) || {}).value || '', bad = [], items = {};
  d.querySelectorAll('[data-i]').forEach(f => {
    const i = vpRec.items[f.dataset.i], k = f.dataset.k, n = vpParse(f.value);
    f.classList.toggle('vp-bad', n === null);
    if (n === null) { bad.push(f); return; }
    if (n !== (Number(i[k]) || 0)) (items[f.dataset.i] ||= { was: vpWas(i) })[k] = n;
  });
  const pf = d.querySelector('#vpPct'), pct = pf.value.trim() ? vpParse(pf.value) : 0, pctBad = pct === null || pct > 500;
  pf.classList.toggle('vp-bad', pctBad);
  if (pctBad) bad.push(pf);
  return { bad, opt: { from: val('#vpFrom'), to: val('#vpTo'), place: val('#vpPlace'), note: !!(d.querySelector('#vpNote') || {}).checked,
    pct: pctBad ? 0 : pct, show: d.querySelector('#vpShow').checked, label: val('#vpLabel'), items } };
}

function vpSummary(d) {
  const { bad, opt } = vpRead(d);
  const was = Number(vpRec.total || 0), now = vpCalc(vpRec, opt).total, diff = vpR2(now - was);
  d.querySelector('#vpLabelRow').hidden = !opt.show;
  d.querySelector('#vpSum').innerHTML = bad.length ? 'Проверьте выделенные поля: нужно число, процент до 500.'
    : `В PDF: <b>${vpRub(now)}</b>${diff ? `<br>По счёту мастера: ${vpRub(was)}. Разница: ${diff > 0 ? '+' : '−'}${vpRub(Math.abs(diff))}` : ''}${opt.note && (opt.pct || Object.keys(opt.items).length) ? '<br>Проверьте описание: в нём остались исходные цифры из счёта.' : ''}`;
  if (!bad.length) vpStore(vpRec, opt);
}

function vpOpen(mode) {
  if (!vpRec || document.getElementById('vpDialog')) return;
  vpReady = null;
  const d = document.createElement('dialog');
  d.id = 'vpDialog';
  const o = vpLoad(vpRec), v = s => escapeHtml(s || ''), n = x => String(x ?? 0).replace('.', ',');
  const place = o.place ?? (vpRec.address || vpRec.objectName || '');
  const changed = o.pct > 0 || Object.keys(o.items || {}).length > 0;
  const items = (vpRec.items || []).map((i, idx) => {
    if (i.name === '3D-модель квартиры' && Number(i.price) === 0) return '';
    const e = (o.items || {})[idx] || {};
    return `<fieldset class="vp-item"><legend>${escapeHtml(i.name)}</legend>
<label>Объём, ${escapeHtml(i.unit || 'ед.')}<input data-i="${idx}" data-k="qty" inputmode="decimal" autocomplete="off" value="${n(e.qty ?? i.qty)}"></label>
<label>Цена, ₽<input data-i="${idx}" data-k="price" inputmode="decimal" autocomplete="off" value="${n(e.price ?? i.price)}"></label></fieldset>`;
  }).join('');
  d.innerHTML = `<form method="dialog" class="vp-form"><h2>PDF для заказчика</h2>
<p>Имена из счёта в PDF не попадут. Пустые строки не печатаются.</p>
<label>От кого<input id="vpFrom" autocomplete="off" maxlength="120" placeholder="Можно не заполнять" value="${v(o.from)}"></label>
<label>Кому<input id="vpTo" autocomplete="off" maxlength="120" placeholder="Можно не заполнять" value="${v(o.to)}"></label>
<label>Объект или адрес<input id="vpPlace" autocomplete="off" maxlength="200" value="${escapeHtml(place)}"></label>
${vpRec.note ? `<label class="vp-check"><input id="vpNote" type="checkbox"${o.note ? ' checked' : ''}> Добавить описание из счёта</label>` : ''}
<details class="vp-more"${changed ? ' open' : ''}><summary>Для прораба: процент, цены, объёмы</summary>
<div class="vp-warn"><b>Меняйте на своё усмотрение.</b> Правки попадут только в PDF. Счёт на сайте не изменится: по ссылке останутся исходные цены, объёмы и сумма. Заказчику отправляйте PDF, а не ссылку.</div>
<label>Мой процент, %<input id="vpPct" inputmode="decimal" autocomplete="off" placeholder="0" value="${o.pct ? n(o.pct) : ''}"></label>
<label class="vp-check"><input type="radio" name="vpShow" id="vpHide"${o.show ? '' : ' checked'}> Включить в цены, заказчик процент не увидит</label>
<label class="vp-check"><input type="radio" name="vpShow" id="vpShow"${o.show ? ' checked' : ''}> Показать отдельной строкой</label>
<label id="vpLabelRow">Название строки<input id="vpLabel" autocomplete="off" maxlength="80" value="${escapeHtml(o.label || 'Услуги прораба')}"></label>
<h3>Цены и объёмы</h3><p>Цены без вашего процента, он добавится сам. Объём 0 уберёт работу из PDF.</p>${items}
<button type="button" class="vp-btn" id="vpReset">Вернуть как в счёте</button></details>
<div id="vpSum"></div><div id="vpMsg" role="status"></div>
<div class="vp-row"><button type="button" class="vp-btn vp-main" id="vpGo">${mode === 'share' ? 'Поделиться' : 'Скачать'}</button><button type="button" class="vp-btn" id="vpCancel">Закрыть</button></div></form>`;
  document.body.append(d);
  d.querySelector('form').addEventListener('submit', e => { e.preventDefault(); vpRun(mode); });
  d.querySelector('#vpGo').onclick = () => vpRun(mode);
  d.querySelector('#vpCancel').onclick = () => d.close();
  // поменяли поле — прежний готовый файл уже не подходит
  const changedField = () => { vpReady = null; d.querySelector('#vpMsg').textContent = ''; if (!vpBusy) d.querySelector('#vpGo').textContent = mode === 'share' ? 'Поделиться' : 'Скачать'; vpSummary(d); };
  d.addEventListener('input', changedField);
  d.querySelector('#vpReset').onclick = () => {
    d.querySelectorAll('[data-i]').forEach(f => { f.value = n(vpRec.items[f.dataset.i][f.dataset.k]); });
    d.querySelector('#vpPct').value = '';
    d.querySelector('#vpHide').checked = true;
    changedField();
  };
  d.addEventListener('close', () => d.remove());
  d.showModal();
  vpSummary(d);
}

async function vpRun(mode) {
  const d = document.getElementById('vpDialog');
  if (!d || vpBusy) return;
  const go = d.querySelector('#vpGo'), msg = d.querySelector('#vpMsg');
  const label = mode === 'share' ? 'Поделиться' : 'Скачать';
  const { bad, opt } = vpRead(d);
  if (bad.length) { d.querySelector('.vp-more').open = true; bad[0].focus(); return; }
  if (!vpCalc(vpRec, opt).rows.length) { msg.textContent = 'В PDF не осталось ни одной работы.'; return; }
  vpBusy = true;
  go.disabled = true; go.textContent = 'Готовим PDF…'; msg.textContent = '';
  let next = label;
  try {
    if (!vpReady) {
      const fields = [...d.querySelectorAll('input, #vpReset')];
      fields.forEach(f => { f.disabled = true; });
      try { vpReady = new File([await vpBuild(vpRec, opt)], vpFileName(vpRec), { type: 'application/pdf' }); }
      finally { fields.forEach(f => { f.disabled = false; }); }
    }
    if (!d.open) return;                              // закрыли, пока файл готовился
    if (mode === 'share' && navigator.canShare && navigator.canShare({ files: [vpReady] })) {
      try { await navigator.share({ files: [vpReady] }); d.close(); }
      catch (e) {
        if (e.name === 'AbortError') return;          // человек передумал — окно остаётся
        // подготовка заняла время, и телефон просит нажать ещё раз
        if (e.name === 'NotAllowedError') { next = 'Отправить'; msg.textContent = 'PDF готов. Нажмите «Отправить».'; }
        else throw e;
      }
      return;
    }
    vpSave(vpReady, vpReady.name);
    if (mode === 'share') msg.textContent = 'Этот браузер не умеет отправлять файлы. PDF скачан, отправьте его из загрузок.';
    else d.close();
  } catch (e) {
    console.error('PDF:', e);
    msg.textContent = e.message || 'Не удалось подготовить PDF. Попробуйте ещё раз.';
  } finally {
    vpBusy = false;
    go.disabled = false; go.textContent = next;
  }
}
