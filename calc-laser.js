// Кабинет мастера — дальномер: замер по Bluetooth (Bosch GLM, Leica DISTO, другие) или в режиме клавиатуры сразу в «Рулетку».
// Замер вписывается в открытое поле (стена, высота, проём…) и, если включено, чертёж сам переходит к следующей стене.
// Из замеров комнат дальше, как обычно, строятся план квартиры или дома и обмерный план в PDF.

const LASER_PROFILES = {
  bosch: {
    name: 'Bosch GLM',
    service: '02a6c0d0-0451-4000-b000-fb3210111989',
    char: '02a6c0d1-0451-4000-b000-fb3210111989',
    filters: [{ namePrefix: 'Bosch' }, { namePrefix: 'GLM' }, { services: ['02a6c0d0-0451-4000-b000-fb3210111989'] }],
  },
  leica: {
    name: 'Leica DISTO',
    service: '3ab10100-f831-4395-b29d-570977d5bf94',
    char: '3ab10101-f831-4395-b29d-570977d5bf94',
    filters: [{ namePrefix: 'DISTO' }, { services: ['3ab10100-f831-4395-b29d-570977d5bf94'] }],
  },
  // протокол — по открытому проекту MultiMote/fnirsi-ir40-webtool
  fnirsi: {
    name: 'FNIRSI IR40',
    service: '0000ee01-0000-1000-8000-00805f9b34fb',
    char: '0000ee02-0000-1000-8000-00805f9b34fb',
    filters: [{ namePrefix: 'FNIRSI' }, { namePrefix: 'fnirsi' }, { namePrefix: 'Fnirsi' }, { namePrefix: 'IR40' }, { services: ['0000ee01-0000-1000-8000-00805f9b34fb'] }],
  },
};
// Службы, через которые недорогие дальномеры обычно шлют замер (UART-мосты и т. п.)
const LASER_GENERIC_SERVICES = [
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '0000ffb0-0000-1000-8000-00805f9b34fb',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffd0-0000-1000-8000-00805f9b34fb',
];

let laserDev = null;       // { device, kind, name }
let laserConnected = false;
let laserLast = null;      // последний замер, м
let laserKbBuf = '', laserKbAt = 0;
let laserEpoch = 0, laserListeners = [], laserLastPacket = null;
const laserSeenEvents = new WeakSet();
function laserClearListeners() {
  laserEpoch++;
  laserListeners.forEach(({ch,handler}) => ch.removeEventListener('characteristicvaluechanged',handler));
  laserListeners = [];
}
// IR40 не передаёт уникальный номер замера. Защита от двойной подписки,
// повторной доставки того же объекта события и коротких повторов пакета.
// Два отдельных равных замера после короткого интервала допустимы.
function laserHandleNotification(d, epoch, ev, parser, now = Date.now()) {
  if (d !== laserDev || epoch !== laserEpoch || !laserConnected || laserSeenEvents.has(ev)) return;
  laserSeenEvents.add(ev);
  const v=ev.target.value;
  const bytes=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
  const m=parser(bytes);
  if (!(m>0)) return;
  if (d.kind==='fnirsi') {
    const key=Array.from(bytes).join(',');
    const duplicate=laserLastPacket && laserLastPacket.device===d.device && laserLastPacket.key===key && now-laserLastPacket.at<500;
    laserLastPacket={device:d.device,key,at:now};
    if (duplicate) return;
  }
  laserReceive(m,d.kind);
}
function laserSubscribe(ch,d,epoch,parser) {
  const handler=ev=>laserHandleNotification(d,epoch,ev,parser);
  ch.addEventListener('characteristicvaluechanged',handler);
  laserListeners.push({ch,handler});
  return ch.startNotifications();
}

function laserAutoNext() {
  try { return localStorage.getItem('laserAutoNext') !== '0'; } catch (e) { return true; }
}
function laserSetAutoNext(on) {
  try { localStorage.setItem('laserAutoNext', on ? '1' : '0'); } catch (e) { /* пусто */ }
  showAddToast(on ? 'После замера — сразу к следующей стене' : 'После замера остаёмся в поле');
}
function laserFmt(m) { return String(Math.round(m * 1000) / 1000).replace('.', ','); }

// Текст с дальномера («3.215», «3,215 m», «3215mm», «321.5 cm», «10.5ft») → метры или NaN
function laserParseText(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const m = t.match(/(-?\d+(?:[.,]\d+)?)\s*(mm|мм|cm|см|ft|in|m|м)?(?![a-zа-я])/i);
  if (!m) return NaN;
  let v = parseFloat(m[1].replace(',', '.'));
  const u = m[2] || '';
  if (u === 'mm' || u === 'мм') v /= 1000;
  else if (u === 'cm' || u === 'см') v /= 100;
  else if (u === 'ft') v *= 0.3048;
  else if (u === 'in') v *= 0.0254;
  else if (!u && !/[.,]/.test(m[1]) && v >= 100) v /= 1000; // целое без единиц — миллиметры
  return v > 0 && v < 500 ? v : NaN;
}

// Bosch GLM: ответ C0 55 10 06 …, расстояние — float32 (LE) с 7-го байта, в метрах
function laserParseBosch(bytes) {
  if (bytes.length >= 11 && bytes[0] === 0xC0 && bytes[1] === 0x55 && bytes[2] === 0x10 && bytes[3] === 0x06) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(7, true);
    return v > 0 && v < 500 ? v : NaN;
  }
  return NaN;
}
// Leica DISTO: характеристика «расстояние» — float32 (LE) в метрах
function laserParseLeica(bytes) {
  if (bytes.length < 4) return NaN;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true);
  return v > 0 && v < 500 ? v : NaN;
}
// FNIRSI IR40: пакет «00 LL», дальше поля «02 <тег> 14 <4 байта, big-endian>».
// Тег 01 — режим (0 — обычный замер длины), тег 05 — результат в мм. Площадь и объём не берём.
function laserParseFnirsi(bytes) {
  if (bytes.length < 9 || bytes[0] !== 0x00) return NaN;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const f = {};
  for (let i = 2; i + 7 <= bytes.length; i += 7) {
    if (bytes[i] !== 0x02 || bytes[i + 2] !== 0x14) return NaN;
    f[bytes[i + 1]] = dv.getUint32(i + 3, false);
  }
  if (f[1] !== 0 || f[5] === undefined) return NaN;
  const v = f[5] / 1000;
  return v > 0 && v < 500 ? v : NaN;
}
// Неизвестный дальномер: сначала как текст, иначе — float32 в метрах
function laserParseGeneric(bytes) {
  const printable = bytes.length && [...bytes].every(b => b === 0 || b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127));
  const asText = printable ? laserParseText(String.fromCharCode(...bytes.filter(b => b))) : NaN;
  if (asText > 0) return asText;
  if (bytes.length === 4) return laserParseLeica(bytes);
  return NaN;
}

// Замер пришёл — в открытое поле «Рулетки»
function laserReceive(m, source) {
  if (!(m > 0)) return;
  m = Math.round(m * 1000) / 1000;
  laserLast = m;
  if (typeof navigator !== 'undefined' && navigator.vibrate) { try { navigator.vibrate(30); } catch (e) { /* пусто */ } }
  if (typeof rulerBatchReceive === 'function' && rulerBatchReceive(m,source)) return;
  const t = typeof rulerTarget !== 'undefined' ? rulerTarget : null;
  if (!t || t.kind === 'angle') {
    showAddToast(`Дальномер: ${laserFmt(m)} м — нажмите стену или размер, куда вписать`);
    laserRenderBtn();
    return;
  }
  if (typeof rlWallDraft === 'undefined' || !rlWallDraft) rulerSnapshot();
  rulerBuf = laserFmt(m);
  rulerFresh = true;
  rulerApply();
  const val = document.getElementById('rlPadValue');
  if (val) { val.classList.remove('rl-laser-flash'); void val.offsetWidth; val.classList.add('rl-laser-flash'); }
  if ((typeof rlWallDraft === 'undefined' || !rlWallDraft) && laserAutoNext() && (t.kind === 'wall' || t.kind === 'height' || t.kind === 'op' || t.kind === 'chk' || t.kind === 'wallH')) rulerNext();
}

// Вписать последний замер в поле, открытое уже после него
function laserInsertLast() {
  if (laserLast) laserReceive(laserLast);
}

async function laserConnect(kind) {
  if (!navigator.bluetooth) {
    openSheet('Bluetooth недоступен в этом браузере', [
      { label: 'Откройте сайт в Chrome на Android или компьютере', icon: '', onClick: () => {} },
      { label: 'На iPhone — приложение-браузер Bluefy или режим клавиатуры', icon: '', onClick: () => {} },
      { label: 'Как работает режим клавиатуры', icon: '', onClick: laserKbHelp },
    ]);
    return;
  }
  const p = LASER_PROFILES[kind];
  const optional = [...LASER_GENERIC_SERVICES, ...Object.values(LASER_PROFILES).map(x => x.service)];
  let device;
  try {
    device = await navigator.bluetooth.requestDevice(p ? { filters: p.filters, optionalServices: optional } : { acceptAllDevices: true, optionalServices: optional });
  } catch (e) {
    if (e && e.name !== 'NotFoundError') showAddToast('Не удалось выбрать дальномер: ' + (e.message || e));
    return;
  }
  laserDisconnect(true);
  laserDev = { device, kind, name: device.name || (p ? p.name : 'Дальномер') };
  device.addEventListener('gattserverdisconnected', laserOnDrop);
  await laserOpen();
}

async function laserOpen() {
  const d = laserDev; if (!d) return;
  laserConnected = false;
  laserClearListeners();
  const epoch = laserEpoch;
  const current = () => laserDev === d && laserEpoch === epoch;
  laserRenderBtn();
  showAddToast('Подключаю ' + d.name + '…');
  try {
    const server = await d.device.gatt.connect();
    if (!current()) return;
    let n = 0;
    if (LASER_PROFILES[d.kind]) {
      const p = LASER_PROFILES[d.kind];
      const svc = await server.getPrimaryService(p.service);
      const ch = await svc.getCharacteristic(p.char);
      if (!current()) return;
      await laserSubscribe(ch,d,epoch,d.kind === 'bosch' ? laserParseBosch : d.kind === 'fnirsi' ? laserParseFnirsi : laserParseLeica);
      if (!current()) return;
      // Bosch: включить автоотправку замеров
      if (d.kind === 'bosch') await ch.writeValue(new Uint8Array([0xC0, 0x55, 0x02, 0x01, 0x00, 0x1A]));
      n = 1;
    } else {
      // неизвестная модель — слушаем все характеристики, которые умеют присылать данные
      const services = await server.getPrimaryServices();
      for (const svc of services) {
        let chars = [];
        try { chars = await svc.getCharacteristics(); } catch (e) { continue; }
        for (const ch of chars) {
          if (!ch.properties.notify && !ch.properties.indicate) continue;
          try {
            if (!current()) return;
            await laserSubscribe(ch,d,epoch,laserParseGeneric);
            if (!current()) return;
            n++;
          } catch (e) { /* эту характеристику пропускаем */ }
        }
      }
    }
    if (!current()) return;
    if (!n) throw new Error('дальномер не присылает замеры по Bluetooth');
    laserConnected = true;
    showAddToast(d.name + ' подключён — нажмите кнопку замера на дальномере');
  } catch (e) {
    if (!current()) return;
    laserClearListeners();
    laserConnected = false;
    showAddToast('Не подключился: ' + (e.message || e));
  }
  laserRenderBtn();
}

function laserOnDrop() {
  if (!laserDev) return;
  laserClearListeners();
  laserConnected = false;
  laserRenderBtn();
  showAddToast('Дальномер отключился — нажмите «📏», чтобы подключить снова');
}

function laserDisconnect(silent) {
  laserClearListeners();
  const d = laserDev;
  laserDev = null;
  laserConnected = false;
  if (d) {
    d.device.removeEventListener('gattserverdisconnected', laserOnDrop);
    try { if (d.device.gatt.connected) d.device.gatt.disconnect(); } catch (e) { /* пусто */ }
  }
  laserRenderBtn();
  if (!silent && d) showAddToast('Дальномер отключён');
}

function laserKbHelp() {
  openSheet('Режим клавиатуры', [
    { label: 'Соедините дальномер с телефоном в настройках Bluetooth (как клавиатуру)', icon: '', onClick: () => {} },
    { label: 'Включите на дальномере режим «клавиатура» / HID — см. инструкцию к нему', icon: '', onClick: () => {} },
    { label: 'Откройте «Рулетку», нажмите стену — и делайте замер: число впишется само', icon: '', onClick: () => {} },
  ]);
}

function laserMenu() {
  const d = laserDev;
  const items = [];
  if (d) {
    items.push(laserConnected
      ? { label: `Подключён: ${d.name}`, icon: '', onClick: () => {} }
      : { label: `Подключить снова: ${d.name}`, icon: '🔗', onClick: laserOpen });
  }
  if (laserLast && typeof rulerTarget !== 'undefined' && rulerTarget) items.push({ label: `Вписать последний замер: ${laserFmt(laserLast)} м`, icon: '➕', onClick: laserInsertLast });
  items.push({ label: 'Bosch GLM (50C, 100C, 120C, 165C…)', icon: '📏', onClick: () => laserConnect('bosch') });
  items.push({ label: 'FNIRSI IR40', icon: '📏', onClick: () => laserConnect('fnirsi') });
  items.push({ label: 'Leica DISTO (D1, D2, D5, D110, X3, X4…)', icon: '📏', onClick: () => laserConnect('leica') });
  items.push({ label: 'Другой дальномер по Bluetooth (пробно)', icon: '📏', onClick: () => laserConnect('other') });
  items.push({ label: 'Дальномер в режиме клавиатуры', icon: '', onClick: laserKbHelp });
  items.push(null);
  const auto = laserAutoNext();
  items.push({ label: auto ? 'После замера — сразу к следующей стене: вкл.' : 'После замера — сразу к следующей стене: выкл.', icon: '', onClick: () => laserSetAutoNext(!auto) });
  if (d) items.push({ label: 'Отключить дальномер', icon: '🗑️', danger: true, onClick: () => laserDisconnect() });
  openSheet('Дальномер', items);
}

function laserRenderBtn() {
  if (typeof rulerBatchConnectionUpdate === 'function') rulerBatchConnectionUpdate();
  const b = typeof document !== 'undefined' && document.getElementById('rlLaserBtn');
  if (!b) return;
  b.classList.toggle('on', laserConnected);
  b.classList.toggle('lost', !!laserDev && !laserConnected);
  b.setAttribute('aria-label', laserConnected ? 'Дальномер подключён' : 'Подключить дальномер');
}

// Режим клавиатуры: дальномер «печатает» число и Enter. Ловим ввод, пока открыта «Рулетка»
// и курсор не стоит в обычном поле ввода. Цифры с обычной клавиатуры работают так же.
if (typeof document !== 'undefined') document.addEventListener('keydown', (e) => {
  if (typeof rulerTarget === 'undefined' || !rulerTarget || e.ctrlKey || e.metaKey || e.altKey) return;
  const el = e.target;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
  const now = Date.now();
  if (now - laserKbAt > 1500) laserKbBuf = '';
  laserKbAt = now;
  if (e.key === 'Enter' || e.key === 'Tab') {
    if (!laserKbBuf) return;
    e.preventDefault();
    const v = laserParseText(laserKbBuf);
    laserKbBuf = '';
    if (v > 0) laserReceive(v);
    return;
  }
  if (e.key === 'Backspace') { laserKbBuf = laserKbBuf.slice(0, -1); return; }
  if (e.key.length === 1 && /[0-9.,a-zа-я ]/i.test(e.key)) { laserKbBuf += e.key; e.preventDefault(); }
});
