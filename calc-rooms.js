// Кабинет мастера — помещения объекта: отметка комнат, выбор работ, разбивка по комнатам.
// Подключается из calc.html; порядок подключения важен.

/* ===================== ПОМЕЩЕНИЯ ОБЪЕКТА ===================== */
// Помещения хранятся в объекте (obj.rooms) и замеряются один раз.
// В калькуляторе помещения выбранного объекта отмечаются галочками;
// работа добавляется ОДНОЙ строкой на все отмеченные помещения, а под
// ней — разбивка по комнатам (item.rooms). Исправили замер помещения —
// работы текущего счёта пересчитываются; сохранённые счета не меняются.

let selectedRoomIds = new Set();
let workPickerOpenIdx = null;

const SURFACES = [
{ key: 'walls', tab: 'walls', label: 'Стены' },
{ key: 'wallsMinus', tab: 'wallsMinus', label: 'Стены − участки' },
{ key: 'parts', tab: 'parts', label: 'Участки стен' },
{ key: 'partStrips', tab: 'partStrips', label: 'Узкие полосы у участков' },
{ key: 'ceiling', tab: 'ceiling', label: 'Потолок' },
{ key: 'ceilingNet', tab: 'ceilingNet', label: 'Потолок − ниши/короба' },
{ key: 'ceilNiche', tab: 'ceilNiche', label: 'Закарнизные ниши' },
{ key: 'ceilBox', tab: 'ceilBox', label: 'Короба, длина' },
{ key: 'ceilFin', tab: 'ceilFin', label: 'Ниши/короба: обработка' },
{ key: 'ceilFinArea', tab: 'ceilFinArea', label: 'Ниши/короба: обработка, м²' },
{ key: 'ceilLight', tab: 'ceilLight', label: 'Подсветка' },
{ key: 'radFin', tab: 'radFin', label: 'Ниши в стенах: обработка' },
{ key: 'radFinArea', tab: 'radFinArea', label: 'Ниши в стенах: обработка, м²' },
{ key: 'slopes', tab: 'slopes', label: 'Откосы' },
{ key: 'narrow', tab: 'narrow', label: 'Узкие' },
{ key: 'corners', tab: 'corners', label: 'Углы' },
{ key: 'cornersOut', tab: 'cornersOut', label: 'Углы наружные' },
{ key: 'cornersIn', tab: 'cornersIn', label: 'Углы внутренние' },
{ key: 'molCornice', tab: 'molCornice', label: 'Карниз' },
{ key: 'molPlinth', tab: 'molPlinth', label: 'Плинтус' },
{ key: 'molCeil', tab: 'molCeil', label: 'Молдинг на потолке' },
{ key: 'molWall', tab: 'molWall', label: 'Молдинг на стенах' },
{ key: 'molWallOut', tab: 'molWallOut', label: 'Молдинг: наружные рамки и линии' },
{ key: 'molWallIn', tab: 'molWallIn', label: 'Молдинг: внутренние рамки' },
{ key: 'tileWalls', tab: 'tileWalls', label: 'Плитка: стены' },
{ key: 'tileFloor', tab: 'tileFloor', label: 'Плитка: пол' },
{ key: 'tileAll', tab: 'tileAll', label: 'Плитка: всего' },
{ key: 'stairSide', tab: 'stairSide', label: 'Лестница: торец' },
{ key: 'stairUnder', tab: 'stairUnder', label: 'Лестница: низ марша' },
{ key: 'stairPlinth', tab: 'stairPlinth', label: 'Лестница: плинтус на ступенях' },
{ key: 'stairTile', tab: 'stairTile', label: 'Лестница: плитка на ступени' },
{ key: 'stairSteps', tab: 'stairSteps', label: 'Лестница: ступени' },
{ key: 'mask', tab: 'mask', label: 'Укрывка: всё вместе' },
{ key: 'maskArea', tab: 'maskArea', label: 'Укрывка: всё вместе, м²' },
{ key: 'maskWindows', tab: 'maskWindows', label: 'Укрывка: окна', sub: true },
{ key: 'maskDoors', tab: 'maskDoors', label: 'Укрывка: двери', sub: true },
{ key: 'maskCovers', tab: 'maskCovers', label: 'Укрывка: мебель', sub: true },
{ key: 'maskFloor', tab: 'maskFloor', label: 'Укрывка: пол', sub: true },
{ key: 'maskCeiling', tab: 'maskCeiling', label: 'Укрывка: потолок', sub: true },
{ key: 'maskWalls', tab: 'maskWalls', label: 'Укрывка: готовые стены', sub: true },
{ key: 'maskShadow', tab: 'maskShadow', label: 'Укрывка: теневые профили', sub: true },
];

function calcObject() {
const sel = document.getElementById('invoiceObjectSelect');
const id = sel && sel.value && sel.value !== '__new__' ? sel.value : '';
return id ? (cloudData.objects || []).find(o => o.id === id) || null : null;
}
function objectRooms(obj) { return obj && Array.isArray(obj.rooms) ? obj.rooms : []; }
function findObjectRoom(objectId, roomId) {
const obj = (cloudData.objects || []).find(o => o.id === objectId);
return obj ? objectRooms(obj).find(r => r.id === roomId) || null : null;
}
function roomName(room) { return (room && room.measure && room.measure.room) || 'Помещение'; }

function roomSurfaces(room) {
const r = computeMeasure(room.measure);
const out = {};
SURFACES.forEach(s => { out[s.key] = { ...measureValueForTab(r, s.tab), label: s.label }; });
return out;
}

// Посчитанные поверхности помещений кладём в данные объекта (room.surfaces),
// чтобы ИИ-агент через API брал объём из замеров. Пересчитываем только
// помещения, у которых замер изменился с прошлого раза.
const roomSurfacesSeen = new Map();
function stampRoomSurfaces() {
(cloudData.objects || []).forEach(obj => (Array.isArray(obj && obj.rooms) ? obj.rooms : []).forEach(room => {
if (!room || !room.measure) return;
const key = JSON.stringify(room.measure);
if (room.surfaces && roomSurfacesSeen.get(room.id) === key) return;
const out = {};
try {
const all = roomSurfaces(room);
Object.keys(all).forEach(k => { if (all[k].value > 0) out[k] = { v: Math.round(all[k].value * 1000) / 1000, u: all[k].unit, l: all[k].label }; });
} catch (e) { /* замер не считается — без поверхностей */ }
room.surfaces = out;
roomSurfacesSeen.set(room.id, key);
}));
}

// Помещения, сохранённые до этой доработки, ещё без поверхностей — при входе
// мастера дописываем их и сохраняем один раз, чтобы агенту не ждать правки замера
function fillMissingRoomSurfaces() {
if (!authToken || isCurrentClient()) return;
const missing = (cloudData.objects || []).some(obj => (Array.isArray(obj && obj.rooms) ? obj.rooms : []).some(r => r && r.measure && !r.surfaces));
if (missing) saveCloudData();
}

function roundQty(v, unit) {
const q = Math.round(v * 1000) / 1000;
return unit === 'пог. м' ? Math.max(1, q) : q;
}

// Сумма поверхности по нескольким помещениям
function sumSurface(rooms, key) {
let value = 0, unit = '';
rooms.forEach(room => {
const s = roomSurfaces(room)[key];
if (s && s.value > 0) { value += roundQty(s.value, s.unit); unit = s.unit; }
});
return { value: Math.round(value * 1000) / 1000, unit };
}

// Как называется поверхность в счёте, PDF и на странице заказчика.
// Должен совпадать с SURFACE_LABELS в view.html.
const SURFACE_INVOICE_LABEL = {
walls: 'Стены',
wallsMinus: 'Стены без участков',
parts: 'Участки стен',
partStrips: 'Узкие полосы у участков',
ceiling: 'Потолок',
ceilingNet: 'Потолок без ниш и коробов',
ceilNiche: 'Закарнизные ниши',
ceilBox: 'Короба',
ceilBoxArea: 'Короба',
ceilFin: 'Ниши и короба: обработка',
ceilFinArea: 'Ниши и короба: обработка',
ceilLight: 'Подсветка',
radFin: 'Ниши в стенах',
radFinArea: 'Ниши в стенах',
slopes: 'Откосы',
narrow: 'Узкие поверхности',
corners: 'Углы',
cornersOut: 'Углы наружные',
cornersIn: 'Углы внутренние',
molCornice: 'Карниз',
molPlinth: 'Плинтус',
molCeil: 'Молдинг на потолке',
molWall: 'Молдинг на стенах',
tileWalls: 'Плитка: стены',
tileFloor: 'Плитка: пол',
tileAll: 'Плитка',
stairSide: 'Торец лестницы',
stairUnder: 'Низ марша',
stairPlinth: 'Плинтус на ступенях',
stairTile: 'Плитка на ступени',
stairSteps: 'Ступени',
mask: 'Укрывка: всё вместе',
maskArea: 'Укрывка: всё вместе, м²',
maskWindows: 'Укрывка: окна',
maskDoors: 'Укрывка: двери',
maskCovers: 'Укрывка: мебель',
maskFloor: 'Укрывка: пол',
maskCeiling: 'Укрывка: потолок',
maskWalls: 'Укрывка: готовые стены',
maskShadow: 'Укрывка: теневые профили',
};
function surfaceInvoiceLabel(item) {
if (!item || !item.surface || item.surface === 'manual') return '';
return SURFACE_INVOICE_LABEL[item.surface] || '';
}

// Разбивка работы по помещениям с указанием, что именно считали:
// «Стены: Гостиная 37,32 · Спальня 30,1 м²», для одного помещения — «Потолок: Кухня».
// Если поверхность неизвестна (старый счёт, ручной ввод) — как раньше, без подписи.
function roomsBreakdownText(item) {
if (!item || !Array.isArray(item.rooms) || !item.rooms.length) return '';
const label = surfaceInvoiceLabel(item);
if (item.rooms.length < 2) return label ? `${label}: ${item.rooms[0].name}` : '';
const list = item.rooms.map(r => `${r.name} ${mFmt(r.qty)}`).join(' · ') + (item.unit ? ' ' + item.unit : '');
return label ? `${label}: ${list}` : list;
}

// Пересобрать строку работы из помещений объекта
function rebuildRoomItem(item, obj) {
if (!item.rooms || !item.surface || item.surface === 'manual') return;
const parts = [];
item.rooms.forEach(r => {
const room = objectRooms(obj).find(x => x.id === r.roomId);
if (!room) return;
const s = roomSurfaces(room)[item.surface];
if (!s || !(s.value > 0)) return;
parts.push({ roomId: room.id, name: roomName(room), qty: roundQty(s.value, item.unit), text: s.text });
});
if (!parts.length) return;
item.rooms = parts;
item.qty = Math.round(parts.reduce((a, p) => a + p.qty, 0) * 1000) / 1000;
item.location = parts.map(p => p.name).join(', ');
item.measure = {
room: item.location,
text: parts.map(p => `${p.name}:\n${p.text}`).join('\n'),
value: item.qty, unit: item.unit
};
}

function syncCartWithRooms() {
const obj = calcObject();
if (!obj) return;
invoiceCart.forEach(item => rebuildRoomItem(item, obj));
}

/* ---------- блок «Помещения» в калькуляторе ---------- */
function setDimLabel(id, text) {
const el = document.getElementById(id);
if (el) el.textContent = text || '';
}

function renderRooms() {
const _o = calcObject();
setDimLabel('dimCalc', _o ? _o.name : '');
const list = document.getElementById('roomsList');
const addBtn = document.getElementById('addRoomBtn');
if (!list) return;
const obj = calcObject();
if (!obj) {
list.innerHTML = '<div class="rooms-hint">Выберите объект выше — помещения хранятся в объекте и замеряются один раз.</div>';
if (addBtn) addBtn.style.display = 'none';
const planBtnHide = document.getElementById('planBtn');
if (planBtnHide) planBtnHide.style.display = 'none';
const aiBtnHide = document.getElementById('aiBtn');
if (aiBtnHide) aiBtnHide.style.display = 'none';
return;
}
if (addBtn) addBtn.style.display = '';
const rooms = objectRooms(obj);
const planBtn = document.getElementById('planBtn');
if (planBtn) planBtn.style.display = rooms.length ? '' : 'none';
const aiBtnEl = document.getElementById('aiBtn');
if (aiBtnEl) aiBtnEl.style.display = '';
// убираем отметки с удалённых помещений
selectedRoomIds = new Set([...selectedRoomIds].filter(id => rooms.some(r => r.id === id)));
if (!rooms.length) {
list.innerHTML = '<div class="rooms-hint">У объекта пока нет помещений. Добавьте их и сделайте замер — дальше отмечайте нужные комнаты и выбирайте работы.</div>';
return;
}
const picked = rooms.filter(r => selectedRoomIds.has(r.id));
const sums = SURFACES.filter(s => s.key !== 'wallsMinus' && s.key !== 'partStrips' && s.key !== 'ceilingNet' && s.key !== 'cornersOut' && s.key !== 'cornersIn' && !s.sub).map(s => ({ s, v: sumSurface(picked, s.key) })).filter(x => x.v.value > 0);
list.innerHTML = `
<div class="room-select-all">
<button type="button" class="chip" onclick="selectAllRooms(true)">Отметить все</button>
${picked.length ? `<button type="button" class="chip" onclick="selectAllRooms(false)">Снять отметки</button>` : ''}
</div>
${rooms.map(room => {
const surf = roomSurfaces(room);
const on = selectedRoomIds.has(room.id);
const pills = SURFACES.filter(s => s.key !== 'wallsMinus' && s.key !== 'partStrips' && s.key !== 'ceilingNet' && s.key !== 'cornersOut' && s.key !== 'cornersIn' && !s.sub && surf[s.key].value > 0).map(s => `${s.label.toLowerCase()} ${mFmt(surf[s.key].value)}`).join(' · ');
return `<div class="room-row${on ? ' on' : ''}">
<label class="room-check">
<input type="checkbox" ${on ? 'checked' : ''} onchange="toggleRoom('${room.id}', this.checked)">
<span><span class="room-name">${escapeHtml(roomName(room))}</span><span class="room-dims">${escapeHtml(pills || 'замер не заполнен')}</span></span>
</label>
<button type="button" class="mp-mini" onclick="openMeasure({ kind: 'room', objectId: '${obj.id}', roomId: '${room.id}' })" aria-label="Замер помещения"><svg class="ic"><use href="#i-ruler"/></svg></button>
</div>`;
}).join('')}
<div class="room-selbar${picked.length ? ' show' : ''}">
<div class="room-selbar-text">Отмечено ${picked.length} ${pluralRu(picked.length, 'помещение', 'помещения', 'помещений')}${sums.length ? '<br><small>' + sums.map(x => `${x.s.label.toLowerCase()} ${mFmt(x.v.value)} ${x.v.unit}`).join(' · ') + '</small>' : ''}</div>
<button type="button" class="room-selbar-btn" onclick="openWorkPicker()" ${picked.length ? '' : 'disabled'}>+ Работа</button>
</div>`;
}

function toggleRoom(id, on) {
if (on) selectedRoomIds.add(id); else selectedRoomIds.delete(id);
renderRooms();
scheduleDraftSave();
}

function selectAllRooms(on) {
const obj = calcObject();
selectedRoomIds = new Set(on ? objectRooms(obj).map(r => r.id) : []);
renderRooms();
scheduleDraftSave();
}

/* ---------- замер помещения: сохранение и закрытие ---------- */
// roomSavedJson — снимок замера на момент последнего сохранения (null — помещение
// ещё не сохранялось). По нему видно, есть ли несохранённые правки. Переменную
// выставляет openMeasure (calc-measure.js); здесь только гарантируем, что она есть.
if (typeof roomSavedJson === 'undefined') window.roomSavedJson = null;

// Снимок того, что сейчас на экране: замер и название помещения
function roomStateJson() {
const nameEl = document.getElementById('mpRoom');
if (!measure) return 'null';
return JSON.stringify({ ...measure, room: (nameEl ? nameEl.value : (measure.room || '')).trim() });
}

// Есть ли в окне замера помещения то, чего ещё нет в сохранённом
function roomIsDirty() {
if (!measure) return false;
if (roomSavedJson === null) {
// помещение новое: сохранять есть что, если введено название или хоть какие-то размеры
const nameEl = document.getElementById('mpRoom');
return !isMeasureEmpty(measure) || !!(nameEl && nameEl.value.trim());
}
return roomStateJson() !== roomSavedJson;
}

// Кнопка «Сохранить» вверху: подсвечена и нажимается, только когда есть что сохранять
function updateRoomSaveBtn() {
const btn = document.getElementById('mpRoomSaveBtn');
if (!btn) return;
const dirty = roomIsDirty();
btn.classList.toggle('dirty', dirty);
btn.disabled = !dirty;
}

// close = true — записать и закрыть окно (кнопка внизу);
// close = false — записать и остаться в замере (кнопка «Сохранить» вверху).
async function saveRoomMeasure(close) {
const name = document.getElementById('mpRoom').value.trim();
if (!name) {
alert('Назовите помещение, например: Гостиная.');
document.getElementById('mpRoom').focus();
return false;
}
const obj = (cloudData.objects || []).find(o => o.id === measureTarget.objectId);
if (!obj) { alert('Объект не найден.'); return false; }
if (typeof rulerConfirmPlanSave === 'function' && !rulerConfirmPlanSave(measure)) return false;
measure.room = name;
measure.objectId = obj.id;
const snapshot = JSON.parse(JSON.stringify(measure));
if (!Array.isArray(obj.rooms)) obj.rooms = [];
let room = measureTarget.roomId ? obj.rooms.find(r => r.id === measureTarget.roomId) : null;
const isNew = !room;
if (room) room.measure = snapshot;
else {
room = { id: 'r_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), measure: snapshot };
obj.rooms.push(room);
}
const roomId = room.id, objectId = obj.id;
const prevSaved = roomSavedJson;
if (close) {
closeMeasure();
} else {
// остаёмся в окне: новое помещение теперь «живёт» под своим номером,
// и следующее нажатие «Сохранить» обновит его, а не создаст ещё одно
measureTarget.roomId = roomId;
measureDirty = false;
roomSavedJson = roomStateJson();
updateRoomSaveBtn();
if (typeof renderMeasureFooter === 'function') renderMeasureFooter(computeMeasure(measure));
}
syncCartWithRooms();
renderInvoice();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
scheduleDraftSave();
const ok = (await saveCloudData()) !== false;
// после сохранения данные пришли с сервера заново — перерисуем
syncCartWithRooms();
renderInvoice();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
if (!ok) {
// не сохранилось в облаке — в окне остаётся отметка «есть несохранённое»
if (!close) { roomSavedJson = prevSaved; updateRoomSaveBtn(); }
return false;
}
showAddToast(close ? (isNew ? `«${name}» добавлено` : 'Замер обновлён') : `«${name}» сохранено`);
return true;
}

async function finishRoomMeasure() { return saveRoomMeasure(true); }
async function quickSaveRoom() { return saveRoomMeasure(false); }

// Крестик в окне замера: если в замере помещения есть несохранённые правки —
// сначала спрашиваем. Обычный замер сам хранит черновик, там спрашивать нечего.
function requestCloseMeasure() {
if (measureTarget && measureTarget.kind === 'room' && roomIsDirty() &&
!confirm('В замере есть несохранённые изменения. Закрыть без сохранения?')) return;
closeMeasure();
}

function addRoom(objectId) {
const obj = objectId ? (cloudData.objects || []).find(o => o.id === objectId) : calcObject();
if (!obj) { alert('Сначала выберите объект.'); return; }
openMeasure({ kind: 'room', objectId: obj.id, roomId: null });
}

function openRoomActions(objectId, roomId) {
const room = findObjectRoom(objectId, roomId);
if (!room) return;
openSheet(roomName(room), [
{ icon: '📏', label: 'Изменить замер', onClick: () => openMeasure({ kind: 'room', objectId, roomId }) },
{ icon: '🏠', label: room.measure && room.measure.floor ? `Этаж: ${roomFloorLabel(room.measure.floor)} — изменить` : 'Указать этаж', onClick: () => setRoomFloor(objectId, roomId) },
{ icon: '📋', label: 'Копировать как новое помещение', onClick: () => duplicateRoom(objectId, roomId) },
...(room.measurePrev ? [{ icon: '↩️', label: 'Вернуть замер как был до ИИ-агента', onClick: () => undoAgentMeasure(objectId, roomId) }] : []),
...(room.moldingPrev ? [{ icon: '↩️', label: 'Вернуть молдинги как были до ИИ-агента', onClick: () => undoAgentMolding(objectId, roomId) }] : []),
null,
{ icon: '🗑️', label: 'Удалить помещение', danger: true, onClick: () => deleteRoom(objectId, roomId) },
]);
}

// Молдинги, выставленные ИИ-агентом через API (PATCH …/rooms/<id>/molding): прежние лежат в room.moldingPrev
async function undoAgentMolding(objectId, roomId) {
const room = findObjectRoom(objectId, roomId);
if (!room || !room.measure || !room.moldingPrev) return;
if (!confirm('Вернуть молдинги, какие были до ИИ-агента? Выставленные им пропадут.')) return;
if (room.moldingPrev.molding) room.measure.molding = room.moldingPrev.molding; else delete room.measure.molding;
// отметка возвращённого — сервер по ней понимает, что это не устаревшая копия (keepAgentMolding в worker.js)
if (room.moldingFrom && room.moldingFrom.at) room.moldingUndo = room.moldingFrom.at;
delete room.moldingPrev; delete room.moldingFrom;
await saveCloudData();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
}

// Замер, поправленный ИИ-агентом через API (PATCH …/rooms/<id>/measure): прежний лежит в room.measurePrev.
// Молдинги остаются текущими — у них свой возврат.
async function undoAgentMeasure(objectId, roomId) {
const room = findObjectRoom(objectId, roomId);
if (!room || !room.measure || !room.measurePrev || !room.measurePrev.measure) return;
if (!confirm('Вернуть замер, какой был до ИИ-агента? Его правки (высоты, стены, проёмы, потолок) пропадут.')) return;
const mol = room.measure.molding;
room.measure = { ...room.measurePrev.measure };
if (mol !== undefined) room.measure.molding = mol; else delete room.measure.molding;
// отметка возвращённого — сервер по ней понимает, что это не устаревшая копия (keepAgentMeasure в worker.js)
if (room.measureFrom && room.measureFrom.at) room.measureUndo = room.measureFrom.at;
delete room.measurePrev; delete room.measureFrom;
if (typeof stampRoomSurfaces === 'function') stampRoomSurfaces();
await saveCloudData();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
}

// Этаж — поле помещения: по нему помещения дома или квартиры делятся на составы по этажам
function roomFloorLabel(f) {
f = String(f || '').trim();
return !f ? '' : /^-?\d+$/.test(f) ? f + ' этаж' : f;
}
async function setRoomFloor(objectId, roomId) {
const room = findObjectRoom(objectId, roomId);
if (!room || !room.measure) return;
const v = prompt('Этаж помещения: номер или название (например 1, 2, Подвал, Мансарда). Пусто — без этажа.', room.measure.floor || '');
if (v === null) return;
const f = v.trim().slice(0, 30);
if (f) room.measure.floor = f; else delete room.measure.floor;
await saveCloudData();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
}

async function duplicateRoom(objectId, roomId) {
const obj = (cloudData.objects || []).find(o => o.id === objectId);
const room = findObjectRoom(objectId, roomId);
if (!obj || !room) return;
const copy = JSON.parse(JSON.stringify(room.measure));
copy.id = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
copy.room = roomName(room) + ' (копия)';
const newRoom = { id: 'r_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), measure: copy };
obj.rooms.push(newRoom);
await saveCloudData();
if (typeof currentObjectId !== 'undefined' && currentObjectId === objectId) renderObjectDetail();
renderInvoice();
openMeasure({ kind: 'room', objectId, roomId: newRoom.id });
}

async function deleteRoom(objectId, roomId) {
const obj = (cloudData.objects || []).find(o => o.id === objectId);
const room = findObjectRoom(objectId, roomId);
if (!obj || !room) return;
if (!confirm(`Удалить помещение «${roomName(room)}» из объекта? Уже сохранённые счета не изменятся.`)) return;
await removeObjectRooms(obj, [roomId]);
}

// Все помещения объекта разом (удобно, когда план распознаётся заново)
async function deleteAllRooms(objectId) {
const obj = (cloudData.objects || []).find(o => o.id === objectId);
const rooms = objectRooms(obj);
if (!obj || !rooms.length) return;
if (!confirm(`Удалить все помещения объекта (${rooms.length} шт.) вместе с замерами и планом квартиры? Отменить нельзя. Уже сохранённые счета не изменятся.`)) return;
await removeObjectRooms(obj, rooms.map(r => r.id));
}

async function removeObjectRooms(obj, roomIds) {
const ids = new Set(roomIds);
obj.rooms = (obj.rooms || []).filter(r => !ids.has(r.id));
ids.forEach(id => selectedRoomIds.delete(id));
// убираем помещения из работ текущего счёта
invoiceCart.forEach(item => {
if (Array.isArray(item.rooms) && item.rooms.some(r => ids.has(r.roomId))) {
item.rooms = item.rooms.filter(r => !ids.has(r.roomId));
if (!item.rooms.length) item._remove = true;
}
});
invoiceCart = invoiceCart.filter(i => !i._remove);
syncCartWithRooms();
await saveCloudData();
renderInvoice();
if (typeof currentObjectId !== 'undefined' && currentObjectId === obj.id) renderObjectDetail();
}

/* ---------- выбор работы для отмеченных помещений ---------- */
function pickedRooms() {
const obj = calcObject();
return objectRooms(obj).filter(r => selectedRoomIds.has(r.id));
}

// Какую поверхность мастер выбирал для этой работы в прошлый раз — на этом телефоне.
function lastSurfaceStoreKey() { return 'lastSurface:' + (currentUser || ''); }
function loadLastSurfaces() {
try { return JSON.parse(localStorage.getItem(lastSurfaceStoreKey()) || '{}') || {}; } catch (e) { return {}; }
}
function rememberSurface(name, key) {
const m = loadLastSurfaces();
m[name] = key;
// держим список небольшим: не больше 300 работ
const names = Object.keys(m);
if (names.length > 300) delete m[names[0]];
try { localStorage.setItem(lastSurfaceStoreKey(), JSON.stringify(m)); } catch (e) { /* пусто */ }
}

function suggestSurface(srv, has) {
const n = String(srv.name || '').toLowerCase();
// укрывка окон, дверей, пола плёнкой и малярным скотчем: пог. м — по периметру примыкания, м² — по площади
if (/укрыв|плёнк|пленк|скотч/.test(n) && (has('mask') || has('maskArea'))) {
if (srv.unit === 'м²') return has('maskArea') ? 'maskArea' : 'mask';
// по виду укрывки в названии: теневые профили, окна, двери, мебель, стены, потолок, пол
const kind = [[/тенев/, 'maskShadow'], [/окн|окон/, 'maskWindows'], [/двер/, 'maskDoors'], [/мебел|шкаф|кухн|гарнитур/, 'maskCovers'], [/стен/, 'maskWalls'], [/потол/, 'maskCeiling'], [/(^|[^а-яё])пол([аеуы]|ом)?([^а-яё]|$)/, 'maskFloor']].find(([re, k]) => re.test(n) && has(k));
return kind ? kind[1] : has('mask') ? 'mask' : 'maskArea';
}
// лестница: плинтус на ступенях, плитка на ступени, торец и низ марша, работа «за ступень»
if (/лестн|ступен|марш/.test(n) && ['stairSide', 'stairUnder', 'stairPlinth', 'stairTile', 'stairSteps'].some(has)) {
if (/плинтус/.test(n) && has('stairPlinth')) return 'stairPlinth';
if (srv.unit === 'шт.' && has('stairSteps')) return 'stairSteps';
if (/плит|кафел|керамогранит|облиц/.test(n) && has('stairTile')) return 'stairTile';
if (/торц|торец|бок/.test(n) && has('stairSide')) return 'stairSide';
if (/низ|обратн|снизу|подшив/.test(n) && has('stairUnder')) return 'stairUnder';
if (srv.unit === 'пог. м' && has('stairPlinth')) return 'stairPlinth';
if (has('stairSide')) return 'stairSide';
}
// лепнина: потолочный плинтус — это карниз; «закарнизная ниша» (под карниз для штор) — не лепнина
if (/(^|[^а-яё])карниз|галтел|потолочн\S* плинтус/.test(n) && !/закарниз|штор|гардин|тюл/.test(n) && has('molCornice')) return 'molCornice';
if (/плинтус/.test(n) && has('molPlinth')) return 'molPlinth';
if (/молдинг/.test(n) && (has('molCeil') || has('molWall'))) return /потол/.test(n) && has('molCeil') ? 'molCeil' : has('molWall') ? 'molWall' : 'molCeil';
if (/угл|уголк/.test(n) && has('corners')) return /наруж/.test(n) && has('cornersOut') ? 'cornersOut' : /внутр/.test(n) && has('cornersIn') ? 'cornersIn' : 'corners';
if (/откос/.test(n) && has('slopes')) return 'slopes';
// плитка: на пол — пол, на стены и фартук — стены, иначе — сколько есть
if (/плит[кч]|кафел|керамогранит|мозаик/.test(n) && (has('tileWalls') || has('tileFloor'))) return /пол/.test(n) && has('tileFloor') ? 'tileFloor' : /стен|фартук/.test(n) && has('tileWalls') ? 'tileWalls' : has('tileAll') && has('tileWalls') && has('tileFloor') ? 'tileAll' : has('tileWalls') ? 'tileWalls' : 'tileFloor';
if (/плитк|кафел|фартук|панел/.test(n) && has('parts')) return 'parts';
if (/подсвет|светодиод|led|лент/.test(n) && has('ceilLight')) return 'ceilLight';
// ниши в стенах (под батарею, под ТВ) — по отмеченным сторонам
if (/ниш/.test(n) && !/закарниз/.test(n) && /батар|радиат|под\s*окн|(^|[^а-яё])тв([^а-яё]|$)|телевиз|в\s*стен|стенов/.test(n) && (has('radFin') || has('radFinArea'))) return srv.unit === 'м²' && has('radFinArea') ? 'radFinArea' : has('radFin') ? 'radFin' : 'radFinArea';
// шпаклёвка, покраска и т. п. ниш и коробов — по отмеченным сторонам; монтаж — по длине
if (/ниш|короб/.test(n) && /шпакл|покра|грунт|обработ|отдел|шлиф/.test(n) && (has('ceilFin') || has('ceilFinArea'))) return srv.unit === 'м²' && has('ceilFinArea') ? 'ceilFinArea' : 'ceilFin';
if (/ниш/.test(n) && has('ceilNiche')) return 'ceilNiche';
if (/короб/.test(n) && has('ceilBox')) return 'ceilBox';
if (/натяж/.test(n) && has('ceilingNet')) return 'ceilingNet';
if (/потол/.test(n) && has('ceiling')) return 'ceiling';
if (/стен|обо[ий]|плитк|кафел/.test(n) && has('walls')) return 'walls';
if (srv.unit === 'пог. м') return has('slopes') ? 'slopes' : (has('narrow') ? 'narrow' : null);
if (has('walls')) return 'walls';
if (has('ceiling')) return 'ceiling';
return null;
}

// Что из отмеченных помещений уже добавлено в счёт этой работой по этой поверхности
function workSurfaceState(srv, surfaceKey, rooms) {
const price = Number(srv.price) || 0;
const item = invoiceCart.find(i => i.name === srv.name && i.surface === surfaceKey && i.price === price && Array.isArray(i.rooms));
if (!item) return { state: 'none', item: null };
const have = rooms.filter(r => item.rooms.some(x => x.roomId === r.id)).length;
return { state: have === rooms.length ? 'all' : (have > 0 ? 'some' : 'none'), item };
}

function openWorkPicker() {
const rooms = pickedRooms();
if (!rooms.length) { alert('Отметьте помещения, в которых делали работу.'); return; }
workPickerOpenIdx = null;
if (typeof wpView !== 'undefined') { wpView.room = 0; wpView.wall = 0; }
document.getElementById('wpTitle').textContent = 'Работа: ' + rooms.map(roomName).join(', ');
document.getElementById('wpSearch').value = '';
document.getElementById('workPicker').classList.add('open');
document.body.classList.add('measure-open');
renderWorkPicker();
}

function closeWorkPicker() {
document.getElementById('workPicker').classList.remove('open');
document.body.classList.remove('measure-open');
renderInvoice();
}

function renderWorkPicker() {
const rooms = pickedRooms();
const body = document.getElementById('wpBody');
if (!rooms.length) { body.innerHTML = ''; return; }
const keepScroll = body.scrollTop;
const lastSurf = loadLastSurfaces();
const sums = {};
SURFACES.forEach(s => { sums[s.key] = sumSurface(rooms, s.key); });
const has = k => sums[k].value > 0;
const q = document.getElementById('wpSearch').value.trim().toLowerCase();
const services = cloudData.services || [];
const inCart = new Set(invoiceCart.filter(i => Array.isArray(i.rooms) && i.rooms.some(r => selectedRoomIds.has(r.roomId))).map(i => i.name));
let html = '', cat = null, catPrinted = false, any = false;
services.forEach((srv, idx) => {
if (srv.isCategory) { cat = srv.name; catPrinted = false; return; }
if (q && !String(srv.name).toLowerCase().includes(q) && !(cat && cat.toLowerCase().includes(q))) return;
any = true;
if (cat && !catPrinted) { html += `<div class="wp-cat">${escapeHtml(cat)}</div>`; catPrinted = true; }
const open = workPickerOpenIdx === idx;
const remembered = lastSurf[srv.name];
const sug = remembered && has(remembered) ? remembered : suggestSurface(srv, has);
// что подсвечено на чертеже: выбранное мастером, иначе — предложенное
if (open && (typeof wpHl === 'undefined' || !wpHl || !has(wpHl))) { wpHl = sug; if (typeof wpJumpToHl === 'function') wpJumpToHl(); }
const wpHlKey = open && typeof wpHl !== 'undefined' ? wpHl : null;
html += `<div class="wp-item${inCart.has(srv.name) ? ' added' : ''}">
<button type="button" class="wp-row" onclick="toggleWorkOptions(${idx})">
<span class="wp-row-name">${escapeHtml(srv.name)}${inCart.has(srv.name) ? ' <span class="wp-badge">✓ в счёте</span>' : ''}</span>
<span class="wp-row-price">${Number(srv.price).toLocaleString('ru-RU')} ₽${srv.unit ? '/' + escapeHtml(srv.unit) : ''}</span>
</button>
${open ? `<div class="wp-opts">
<div id="wpViewBox">${typeof wpViewHtml === 'function' ? wpViewHtml(rooms) : ''}</div>
<div class="wp-opts-title">Что считаем в отмеченных помещениях: <span class="wp-opts-hint">можно несколько, повторное нажатие — убрать</span></div>
<div class="wp-surfaces">
${SURFACES.filter(s => has(s.key)).map(s => {
const st = workSurfaceState(srv, s.key, rooms).state;
const cls = `wp-surface${s.key === sug ? ' suggested' : ''}${st === 'all' ? ' done' : ''}${st === 'some' ? ' partial' : ''}`;
const mark = st === 'all' ? '✓ ' : '';
const extra = st === 'some' ? ' · не все помещения' : '';
return `<button type="button" class="${cls}${s.key === wpHlKey ? ' hl' : ''}" data-surf="${s.key}" onclick="wpHl = '${s.key}'; toggleWorkSurface(${idx}, '${s.key}')" onpointerenter="if (event.pointerType === 'mouse' && typeof wpSetHl === 'function') wpSetHl('${s.key}')">${mark}${s.label}<small>${mFmt(sums[s.key].value)} ${sums[s.key].unit}${extra}</small></button>`;
}).join('')}
</div>
<div class="wp-manual">
<input class="mp-in" id="wpManualQty" type="text" inputmode="decimal" placeholder="своё кол-во">
<select id="wpManualUnit">${DEFAULT_UNITS.map(u => `<option ${u === (srv.unit || 'м²') ? 'selected' : ''}>${escapeHtml(u)}</option>`).join('')}</select>
<button type="button" onclick="addWorkToRooms(${idx}, 'manual')">Добавить</button>
</div>
</div>` : ''}
</div>`;
});
body.innerHTML = `<div class="mp-body-inner">${any ? html : '<div class="mp-empty">Ничего не найдено</div>'}</div>`;
body.scrollTop = keepScroll;
}

function toggleWorkOptions(idx) {
workPickerOpenIdx = workPickerOpenIdx === idx ? null : idx;
if (typeof wpHl !== 'undefined') wpHl = null;
renderWorkPicker();
}

function addWorkToRooms(serviceIdx, surfaceKey) {
const rooms = pickedRooms();
const obj = calcObject();
const srv = (cloudData.services || [])[serviceIdx];
if (!rooms.length || !srv || !obj) return;
const names = rooms.map(roomName).join(', ');
if (surfaceKey === 'manual') {
const qty = evalMeasureExpr(document.getElementById('wpManualQty').value);
const unit = document.getElementById('wpManualUnit').value;
if (!(qty > 0)) { alert('Укажите количество.'); document.getElementById('wpManualQty').focus(); return; }
invoiceCart.push({ name: srv.name, price: Number(srv.price) || 0, qty: roundQty(qty, unit), unit, location: names, surface: 'manual' });
showAddToast(`${srv.name}: ${mFmt(roundQty(qty, unit))} ${unit}`);
document.getElementById('wpManualQty').value = '';
} else {
const item = addSurfaceWork(srv, rooms, obj, surfaceKey);
rememberSurface(srv.name, surfaceKey);
showAddToast(`${srv.name} · ${surfaceInvoiceLabel({ surface: surfaceKey }).toLowerCase()}: ${mFmt(item.qty)} ${item.unit}`);
}
// Список вариантов у работы остаётся открытым — можно сразу добавить
// другую поверхность (потолок, откосы), не выбирая работу заново.
renderInvoice();
renderWorkPicker();
scheduleDraftSave();
}

// Работа по поверхности отмеченных помещений: объём берётся из замеров.
// Та же работа по той же поверхности уже есть — добавляем комнаты в неё.
function addSurfaceWork(srv, rooms, obj, surfaceKey) {
const unit = sumSurface(rooms, surfaceKey).unit || srv.unit || 'м²';
const price = Number(srv.price) || 0;
let item = invoiceCart.find(i => i.name === srv.name && i.surface === surfaceKey && i.price === price && Array.isArray(i.rooms));
if (!item) {
item = { name: srv.name, price, qty: 0, unit, location: '', surface: surfaceKey, rooms: [] };
invoiceCart.push(item);
}
rooms.forEach(room => {
if (!item.rooms.some(r => r.roomId === room.id)) item.rooms.push({ roomId: room.id, name: roomName(room), qty: 0 });
});
rebuildRoomItem(item, obj);
return item;
}

// Нажатие на поверхность: добавлена — убираем, не добавлена или добавлена не везде — добавляем.
function toggleWorkSurface(serviceIdx, surfaceKey) {
const rooms = pickedRooms();
const srv = (cloudData.services || [])[serviceIdx];
if (!rooms.length || !srv) return;
const st = workSurfaceState(srv, surfaceKey, rooms);
if (st.state !== 'all') { addWorkToRooms(serviceIdx, surfaceKey); return; }
const ids = new Set(rooms.map(r => r.id));
st.item.rooms = st.item.rooms.filter(r => !ids.has(r.roomId));
if (!st.item.rooms.length) invoiceCart = invoiceCart.filter(i => i !== st.item);
else rebuildRoomItem(st.item, calcObject());
showAddToast(`${srv.name} · ${surfaceInvoiceLabel({ surface: surfaceKey }).toLowerCase()}: убрано`);
renderInvoice();
renderWorkPicker();
scheduleDraftSave();
}

/* ---------- старый формат (помещения внутри счёта) → в объект ---------- */
// Помещения из черновиков и счетов, собранных до этой версии, переносятся
// в объект, а позиции с одним помещением — в формат с разбивкой.
function migrateLegacyRooms(rooms, items, objectId) {
const obj = objectId ? (cloudData.objects || []).find(o => o.id === objectId) : null;
let changed = false;
if (obj && Array.isArray(rooms) && rooms.length) {
if (!Array.isArray(obj.rooms)) obj.rooms = [];
rooms.forEach(r => {
if (r && r.id && r.measure && !obj.rooms.some(x => x.id === r.id)) { obj.rooms.push({ id: r.id, measure: r.measure }); changed = true; }
});
}
(items || []).forEach(i => {
if (i.roomId && !i.rooms) {
i.rooms = [{ roomId: i.roomId, name: i.location || 'Помещение', qty: i.qty, text: i.measure ? i.measure.text : '' }];
delete i.roomId;
}
});
return changed;
}

/* ---------- помещения на странице объекта ---------- */
/* ---------- объём работ по всему объекту ----------
   Сумма поверхностей всех помещений (как в плашках у помещений): стены и потолок в м², погонные метры —
   периметр, углы, откосы, карниз, плинтус и т. п. Если помещения разнесены по этажам — ещё и по каждому этажу. */
const VOLUME_SKIP = new Set(['wallsMinus', 'partStrips', 'ceilingNet', 'cornersOut', 'cornersIn']);
// «Общий объём» — основной малярный пирог: м² и пог. м вместе. Углы, периметр, карнизы и молдинги, плитка,
// укрывка и лестница сюда не входят; участки стен — уже внутри стен
const VOLUME_PIE = ['walls', 'ceiling', 'slopes', 'narrow', 'ceilFin', 'ceilFinArea', 'radFin', 'radFinArea'];
const VOLUME_PIE_NOTE = 'стены и потолок (м²) + откосы, узкие поверхности, обработка ниш и коробов; без углов, периметра, молдингов';
function objectVolumeTotals(rooms) {
const rows = new Map();
let perim = 0, counted = 0;
const add = (key, label, unit, value) => {
if (!(value > 0)) return;
const k = key + '|' + unit, row = rows.get(k) || { key, label, unit, value: 0, rooms: 0 };
row.value += value; row.rooms++;
rows.set(k, row);
};
rooms.forEach(room => {
if (!room || !room.measure) return;
let surf, r;
try { r = computeMeasure(room.measure); surf = roomSurfaces(room); } catch (e) { return; }
counted++;
if (r.perimeter > 0) perim += r.perimeter;
SURFACES.forEach(s => { if (!VOLUME_SKIP.has(s.key) && !s.sub && surf[s.key]) add(s.key, s.label, surf[s.key].unit, surf[s.key].value); });
});
const order = SURFACES.map(s => s.key);
const list = [...rows.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
if (perim > 0) list.splice(list.findIndex(x => x.key === 'ceiling') + 1, 0, { key: 'perimeter', label: 'Периметр помещений', unit: 'пог. м', value: perim, rooms: counted });
const pie = list.filter(x => VOLUME_PIE.includes(x.key)).reduce((a, x) => a + x.value, 0);
if (pie > 0) list.unshift({ key: 'pie', label: 'Общий объём', unit: 'м² + пог. м', value: pie, rooms: counted });
// молдинг для закупки — сразу в штуках планок (по раскрою, обрезки одного помещения идут в другое)
objectMoldingBuy(rooms).forEach(g => list.push({ key: 'molBuy' + g.mw + '_' + g.plank, label: molBuyName(g) + ' (планки по ' + mFmt(g.plank) + ' м) — купить', unit: 'шт.', value: g.bars.length, rooms: counted }));
return { rows: list, counted };
}
// группы объёма: сверху — малярный пирог (без заголовка), дальше — по подзаголовкам (раскрываются)
const VOLUME_GROUPS = [
{ title: '', test: k => k === 'pie' || VOLUME_PIE.includes(k) },
{ title: 'Лепнина', test: k => /^mol/.test(k) },
{ title: 'Углы и периметр', test: k => k === 'perimeter' || /^corners/.test(k) },
{ title: 'Плитка', test: k => /^tile/.test(k) },
{ title: 'Укрывка', test: k => /^mask/.test(k) },
{ title: 'Лестница', test: k => /^stair/.test(k) },
{ title: 'Прочее', test: () => true },
];
function objectVolumeGroups(rows) {
const used = new Set();
return VOLUME_GROUPS.map(g => ({ title: g.title, rows: rows.filter(r => !used.has(r) && g.test(r.key) && used.add(r)) })).filter(g => g.rows.length);
}
function objectVolumeTableHtml(t) {
const tr = x => `<tr class="${x.key === 'pie' ? 'volume-pie' : x.key === 'walls' || x.key === 'ceiling' ? 'volume-main' : ''}"><td>${escapeHtml(x.label)}</td><td>${mFmt(x.value)}&nbsp;${escapeHtml(x.unit)}</td></tr>`;
return objectVolumeGroups(t.rows).map(g => (g.title
? `<details class="volume-group"><summary>${escapeHtml(g.title)} <span>${g.rows.length}</span></summary><table class="volume-table">${g.rows.map(tr).join('')}</table></details>`
: `<table class="volume-table">${g.rows.map(tr).join('')}</table>`)).join('');
}
// закупка молдинга по всему объекту: обрезки одного помещения идут в другое (calc-molding.js)
function objectMoldingBuy(rooms) {
if (typeof molPieces !== 'function') return [];
const pieces = rooms.filter(r => r && r.measure).flatMap(r => { try { return molPieces(r.measure, roomName(r) + ' · ', r.id + ':'); } catch (e) { return []; } });
return pieces.length ? molCutPlan(pieces) : [];
}
function objectMoldingBuyHtml(rooms) {
const plan = objectMoldingBuy(rooms), master = typeof isCurrentClient === 'function' && !isCurrentClient();
// отметки «закуплено» — у объекта (только у мастера; у замера помещения отметок нет)
const obj = master && typeof currentObjectId !== 'undefined' ? (cloudData.objects || []).find(o => o.id === currentObjectId) : null;
if (!plan.length) return '';
// отдельной кнопкой под объёмом работ: на кнопке — коротко, сколько купить; раскрыто — галочки, отправка, раскрой
const left = plan.map(g => { const st = obj && obj.molBuy && obj.molBuy[molBuyKey(g)]; return { g, n: st ? Math.max(0, g.bars.length - st.n) : g.bars.length }; }).filter(x => x.n > 0);
const short = left.length ? left.map(x => `${x.g.mw ? molCmTxt(x.g.mw) : 'молдинг'} — ${x.n} шт.`).join(', ') : 'всё закуплено';
return `<details class="mol-buy-wrap"${objectMoldingBuyOpen ? ' open' : ''} ontoggle="objectMoldingBuyOpen = this.open"><summary class="mol-buy-btn">🛒 Молдинг для закупки <span>${escapeHtml(short)}</span></summary>${molBuyHtml(plan, master, obj).replace('<b>Для закупки:</b>', '')}</details>`;
}
let objectMoldingBuyOpen = false; // раскрыта ли кнопка — чтобы после отметки «закуплено» не сворачивалась
function objectVolumeHtml(rooms, floorsOf, grouped, floorOfRoom) {
const all = objectVolumeTotals(rooms);
if (!all.rows.length) return '';
const byFloor = grouped ? floorsOf.map(f => ({ f, t: objectVolumeTotals(rooms.filter(r => floorOfRoom(r) === f)) })).filter(x => x.t.rows.length) : [];
return `<div class="volume-box">
<div class="volume-head">Объём работ по всему объекту</div>
<div class="volume-sub">Помещений с замером: ${all.counted} из ${rooms.length}</div>
${objectVolumeTableHtml(all)}
${all.rows.some(x => x.key === 'pie') ? `<div class="volume-sub" style="margin-top:4px;">Общий объём: ${VOLUME_PIE_NOTE}.</div>` : ''}
${byFloor.length > 1 ? `<details class="volume-floors"><summary>По этажам</summary>${byFloor.map(x => `<div class="volume-floor">${escapeHtml(roomFloorLabel(x.f) || 'Без этажа')}</div>${objectVolumeTableHtml(x.t)}`).join('')}</details>` : ''}
</div>
${objectMoldingBuyHtml(rooms)}`;
}

function renderObjectRoomsHtml(obj) {
const rooms = objectRooms(obj);
const canEdit = !isCurrentClient();
const floorsOf = [...new Set(rooms.map(r => String((r.measure && r.measure.floor) || '').trim()))];
const grouped = floorsOf.length > 1 || (floorsOf.length === 1 && floorsOf[0] !== '');
const fnum = f => (/^-?\d+$/.test(f) ? Number(f) : null);
floorsOf.sort((a, b) => (fnum(a) !== null && fnum(b) !== null ? fnum(a) - fnum(b) : a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'ru')));
const ordered = grouped ? floorsOf.flatMap(f => rooms.filter(r => String((r.measure && r.measure.floor) || '').trim() === f)) : rooms;
let lastFloor = null;
const list = rooms.length
? ordered.map(room => {
const fl = String((room.measure && room.measure.floor) || '').trim();
const floorHead = grouped && fl !== lastFloor ? `<div class="room-floor-head">${escapeHtml(roomFloorLabel(fl) || 'Без этажа')} · помещений: ${ordered.filter(r => String((r.measure && r.measure.floor) || '').trim() === fl).length}</div>` : '';
lastFloor = fl;
const surf = roomSurfaces(room);
const pills = SURFACES.filter(s => s.key !== 'wallsMinus' && s.key !== 'partStrips' && s.key !== 'ceilingNet' && s.key !== 'cornersOut' && s.key !== 'cornersIn' && !s.sub && surf[s.key].value > 0).map(s => `<span class="obj-pill">${s.label} ${mFmt(surf[s.key].value)} ${surf[s.key].unit}</span>`).join('')
+ objectMoldingBuy([room]).map(g => `<span class="obj-pill obj-pill-buy">${escapeHtml(molBuyName(g))}: купить ${g.bars.length} шт.</span>`).join('');
return `${floorHead}<div class="room-card">
<div class="room-head">
<div class="room-name">${escapeHtml(roomName(room))}</div>
${canEdit ? `<button type="button" class="hc-btn hc-btn-more" style="flex:0 0 44px; min-height:38px;" onclick="openRoomActions('${obj.id}', '${room.id}')" aria-label="Действия">⋯</button>` : ''}
</div>
<div class="obj-money">${pills || '<span class="obj-pill">замер не заполнен</span>'}</div>
${room.measureFrom ? `<div style="font-size:12px; color:#7a3fb0; margin-top:4px;">Замер поправил ИИ-агент${room.measureFrom.from ? ' «' + escapeHtml(room.measureFrom.from) + '»' : ''} · ${new Date(room.measureFrom.at).toLocaleDateString('ru-RU')}${canEdit && room.measurePrev ? ' — вернуть прежний: «⋯»' : ''}</div>` : ''}
${room.moldingFrom ? `<div style="font-size:12px; color:#7a3fb0; margin-top:4px;">Молдинги выставил ИИ-агент${room.moldingFrom.from ? ' «' + escapeHtml(room.moldingFrom.from) + '»' : ''} · ${new Date(room.moldingFrom.at).toLocaleDateString('ru-RU')}${canEdit ? ' — вернуть прежние: «⋯»' : ''}</div>` : ''}
<details class="measure-note" style="margin:6px 0 0;"><summary>Как мерили</summary><div>${escapeHtml(measureSummaryLines(room.measure).join('\n'))}</div></details>
</div>`;
}).join('')
: '<div style="font-size:13px; color:#8d97a5; margin-bottom:8px;">Помещений пока нет. Замерьте их один раз — дальше в калькуляторе останется только отмечать нужные.</div>';
const floorOfRoom = r => String((r.measure && r.measure.floor) || '').trim();
return `<h2 style="margin-top:18px;">Помещения${rooms.length ? ` (${rooms.length})` : ''}</h2>
${rooms.length ? objectVolumeHtml(rooms, floorsOf, grouped, floorOfRoom) : ''}
${list}
${canEdit ? `<button type="button" class="measure-open-btn" onclick="addRoom('${obj.id}')">+ Помещение</button>` : ''}
${typeof objectHasFlat === 'function' && objectHasFlat(obj) ? `<button type="button" class="btn btn-primary plan-btn" onclick="openFlatPlan('${obj.id}')">План квартиры</button>` : ''}
${canEdit && typeof objectHasFlat === 'function' && !objectHasFlat(obj) ? `<button type="button" class="measure-open-btn" onclick="openFlatPlan('${obj.id}')">План с чертежа без ИИ (бесплатно)</button>` : ''}
${rooms.length ? `<button type="button" class="btn btn-primary plan-btn" onclick="openPlanActions('${obj.id}')">Обмерный план (PDF)</button>` : ''}
${canEdit ? `<button type="button" class="measure-open-btn ai-btn" onclick="startPlanRecognition('${obj.id}')">Распознать план по фото или PDF (платно)</button>` : ''}
${canEdit ? `<button type="button" class="measure-open-btn" onclick="openPlanFile('${obj.id}')">План в файле (.json): сохранить или загрузить</button>` : ''}
${canEdit && rooms.length > 1 ? `<button type="button" class="btn btn-danger plan-btn" onclick="deleteAllRooms('${obj.id}')">Удалить все помещения</button>` : ''}`;
}

/* ---------- поле «Где на объекте»: помещения объекта списком ---------- */
// В поле — обычный текст через запятую: помещения, что именно в них («стены, потолок») и любые свои слова.
// Нажатие на помещение или «часть» добавляет её в поле, повторное — убирает. Новое помещение создаётся
// в выбранном объекте прямо здесь (пустое, без замера — размеры можно добавить позже в «Помещениях»).
// Список не отнимает фокус у поля (на телефоне не закрывается клавиатура); закрывается по нажатию вне поля.
const LOC_PARTS = ['стены', 'потолок', 'пол', 'откосы', 'углы', 'окна', 'двери', 'радиаторы', 'балкон'];
function locTokens(input) { return input.value.split(',').map(s => s.trim()).filter(Boolean); }
function locHas(input, word) { const w = word.toLowerCase(); return locTokens(input).some(t => t.toLowerCase() === w); }
function locToggle(idx, word) {
const input = document.getElementById(`input_loc_${idx}`);
if (!input) return;
const w = word.toLowerCase();
const list = locTokens(input);
const has = list.some(t => t.toLowerCase() === w);
input.value = (has ? list.filter(t => t.toLowerCase() !== w) : [...list, word]).join(', ');
renderLocPop(idx);
}
function locOpen(idx) {
document.querySelectorAll('.loc-pop').forEach(p => { if (p.id !== `loc_pop_${idx}`) p.hidden = true; });
renderLocPop(idx);
}
function renderLocPop(idx) {
const pop = document.getElementById(`loc_pop_${idx}`), input = document.getElementById(`input_loc_${idx}`);
if (!pop || !input) return;
const keepNew = pop.querySelector('.loc-new-input'), draft = keepNew ? keepNew.value : '', hadFocus = keepNew && document.activeElement === keepNew;
const obj = typeof calcObject === 'function' ? calcObject() : null;
const rooms = objectRooms(obj);
const chip = (label, on, call) => `<button type="button" class="loc-chip${on ? ' on' : ''}" onmousedown="event.preventDefault()" onclick="${call}">${escapeHtml(label)}</button>`;
pop.innerHTML = `
<div class="loc-h">${obj ? 'Помещения объекта' : 'Помещения'}</div>
${obj ? `<div class="loc-chips">${rooms.map(r => chip(roomName(r), locHas(input, roomName(r)), `locToggle(${idx}, ${escapeHtml(JSON.stringify(roomName(r)))})`)).join('') || '<span class="loc-empty">Пока нет — добавьте ниже</span>'}</div>
<div class="loc-new"><input type="text" class="loc-new-input" maxlength="60" placeholder="Новое помещение" autocomplete="off" onkeydown="if (event.key === 'Enter') { event.preventDefault(); locAddRoom(${idx}); }"><button type="button" class="loc-add" onmousedown="event.preventDefault()" onclick="locAddRoom(${idx})">+ Добавить</button></div>`
: '<div class="loc-empty">Выберите объект выше — тогда здесь появятся его помещения, и можно добавлять новые.</div>'}
<div class="loc-h">Что именно</div>
<div class="loc-chips">${LOC_PARTS.map(p => chip(p, locHas(input, p), `locToggle(${idx}, ${escapeHtml(JSON.stringify(p))})`)).join('')}</div>
<button type="button" class="loc-done" onmousedown="event.preventDefault()" onclick="locClose(${idx})">Готово</button>`;
pop.hidden = false;
if (draft) { const n = pop.querySelector('.loc-new-input'); if (n) { n.value = draft; if (hadFocus) n.focus(); } }
}
function locClose(idx) { const pop = document.getElementById(`loc_pop_${idx}`); if (pop) pop.hidden = true; }
async function locAddRoom(idx) {
const pop = document.getElementById(`loc_pop_${idx}`), input = document.getElementById(`input_loc_${idx}`);
const nameEl = pop && pop.querySelector('.loc-new-input');
const obj = typeof calcObject === 'function' ? calcObject() : null;
if (!nameEl || !input || !obj) return;
const name = nameEl.value.trim().slice(0, 60);
if (!name) { nameEl.focus(); return; }
// такое помещение уже есть — просто выбираем его, второе с тем же именем не заводим
const same = objectRooms(obj).find(r => roomName(r).toLowerCase() === name.toLowerCase());
if (!same) {
const m = newMeasure(obj.id);
m.room = name;
if (!Array.isArray(obj.rooms)) obj.rooms = [];
obj.rooms.push({ id: 'r_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), measure: m });
try { await saveCloudData(); } catch (e) { /* сохранение повторится при следующей правке */ }
if (typeof renderRooms === 'function') renderRooms();
if (typeof currentObjectId !== 'undefined' && currentObjectId === obj.id) renderObjectDetail();
}
const rn = same ? roomName(same) : name;
if (!locHas(input, rn)) input.value = [...locTokens(input), rn].join(', ');
nameEl.value = '';
renderLocPop(idx);
}
// нажали вне поля и его списка — список закрываем
document.addEventListener('pointerdown', (e) => {
if (e.target.closest && e.target.closest('.loc-box')) return;
document.querySelectorAll('.loc-pop').forEach(p => { p.hidden = true; });
});
