// PDF прямо на странице счёта (view.html): «Скачать PDF» и «Поделиться».
// PDF могут переслать дальше, поэтому имена из счёта сами в него не попадают: «От кого» и «Кому»
// человек вписывает перед скачиванием, пустые строки не печатаются. Оплаты и ссылка на счёт тоже не печатаются.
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

// Содержимое PDF. data-b — здесь можно закончить лист: строки таблицы не режутся пополам.
function vpDocHtml(rec, opt) {
  const estimate = rec.docType === 'estimate';
  const clean = v => String(v || '').trim();
  const meta = [['Дата', String(rec.date || '').split(',')[0]], ['От кого', opt.from], ['Кому', opt.to], ['Объект', opt.place]]
    .filter(([, v]) => clean(v)).map(([k, v]) => `<p data-b style="margin:0;padding:3px 0;"><b>${k}:</b> ${escapeHtml(clean(v))}</p>`).join('');
  const cell = 'border:1px solid #cfd5dd;padding:8px;';
  let sub = 0;
  const rows = (rec.items || []).filter(i => !(i.name === '3D-модель квартиры' && Number(i.price) === 0)).map(i => {
    const sum = (Number(i.qty) || 0) * (Number(i.price) || 0);
    sub += sum;
    const place = roomsLine(i) || i.location || '';
    return `<tr data-b><td style="${cell}">${escapeHtml(i.name)}${place ? `<div style="font-size:11px;color:#3a4350;margin-top:2px;">${escapeHtml(place)}</div>` : ''}</td>
<td style="${cell}text-align:center;white-space:nowrap;">${vpNum(i.qty)} ${escapeHtml(i.unit || '')}</td>
<td style="${cell}text-align:right;white-space:nowrap;">${vpRub(i.price)}</td>
<td style="${cell}text-align:right;white-space:nowrap;">${vpRub(sum)}</td></tr>`;
  }).join('');
  const total = Number(rec.total || 0), off = Math.round((sub - total) * 100) / 100;
  const discount = rec.discount && off > 0
    ? `<p data-b style="text-align:right;margin:0;padding:12px 0 0;">Сумма без скидки: ${vpRub(sub)}</p><p data-b style="text-align:right;margin:0;padding:4px 0 0;">Скидка: −${vpRub(off)}</p>` : '';
  const note = opt.note && clean(rec.note)
    ? `<div style="margin-top:22px;padding-left:12px;border-left:3px solid #e8a900;font-size:12.5px;line-height:1.45;color:#33404f;">${clean(rec.note).split('\n')
      .map(l => `<div data-b>${escapeHtml(l) || '&nbsp;'}</div>`).join('')}</div>` : '';
  return `<h1 data-b style="margin:0 0 10px;padding:0 0 8px;border-bottom:2px solid #14181f;font-size:24px;color:#14181f;">${estimate ? 'Предварительный расчёт' : 'Счёт'}</h1>
${clean(rec.title) ? `<p data-b style="margin:0;padding:0 0 6px;font-size:16px;font-weight:700;">${escapeHtml(rec.title)}</p>` : ''}
${meta}
<table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:13px;"><thead><tr style="background:#f4f6f8;">
<th style="${cell}text-align:left;">Работа</th><th style="${cell}">Объём</th><th style="${cell}text-align:right;">Цена</th><th style="${cell}text-align:right;">Сумма</th></tr></thead><tbody>${rows}</tbody></table>
${discount}<p data-b style="text-align:right;margin:0;padding:14px 0 4px;font-size:19px;font-weight:700;">${estimate ? 'Итого по расчёту' : 'Итого'}: ${vpRub(total)}</p>${note}`;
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

function vpOpen(mode) {
  if (!vpRec || document.getElementById('vpDialog')) return;
  vpReady = null;
  const d = document.createElement('dialog');
  d.id = 'vpDialog';
  const place = vpRec.address || vpRec.objectName || '';
  d.innerHTML = `<form method="dialog" class="vp-form"><h2>Что указать в PDF</h2>
<p>Имена из счёта в PDF не попадут. Пустые строки не печатаются.</p>
<label>От кого<input id="vpFrom" autocomplete="off" maxlength="120" placeholder="Можно не заполнять"></label>
<label>Кому<input id="vpTo" autocomplete="off" maxlength="120" placeholder="Можно не заполнять"></label>
<label>Объект или адрес<input id="vpPlace" autocomplete="off" maxlength="200" value="${escapeHtml(place)}"></label>
${vpRec.note ? '<label class="vp-check"><input id="vpNote" type="checkbox"> Добавить описание из счёта</label>' : ''}
<div id="vpMsg" role="status"></div>
<div class="vp-row"><button type="button" class="vp-btn vp-main" id="vpGo">${mode === 'share' ? 'Поделиться' : 'Скачать'}</button><button type="button" class="vp-btn" id="vpCancel">Отмена</button></div></form>`;
  document.body.append(d);
  d.querySelector('form').addEventListener('submit', e => { e.preventDefault(); vpRun(mode); });
  d.querySelector('#vpGo').onclick = () => vpRun(mode);
  d.querySelector('#vpCancel').onclick = () => d.close();
  // поменяли поле — прежний готовый файл уже не подходит
  d.addEventListener('input', () => { vpReady = null; if (!vpBusy) d.querySelector('#vpGo').textContent = mode === 'share' ? 'Поделиться' : 'Скачать'; });
  d.addEventListener('close', () => d.remove());
  d.showModal();
}

async function vpRun(mode) {
  const d = document.getElementById('vpDialog');
  if (!d || vpBusy) return;
  const go = d.querySelector('#vpGo'), msg = d.querySelector('#vpMsg'), val = id => (d.querySelector(id) || {}).value || '';
  const label = mode === 'share' ? 'Поделиться' : 'Скачать';
  vpBusy = true;
  go.disabled = true; go.textContent = 'Готовим PDF…'; msg.textContent = '';
  let next = label;
  try {
    if (!vpReady) {
      const opt = { from: val('#vpFrom'), to: val('#vpTo'), place: val('#vpPlace'), note: !!(d.querySelector('#vpNote') || {}).checked };
      const fields = [...d.querySelectorAll('input')];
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
