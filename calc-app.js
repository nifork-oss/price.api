// Кабинет мастера — основное: вход, калькулятор, счета, объекты, история, PDF счёта.
// Подключается из calc.html; порядок подключения важен.

// Сервер: на moysite.duckdns.org — через nginx этого же VPS (/price-api/ →
// price-api.nifork.workers.dev, у части провайдеров workers.dev заблокирован),
// на остальных адресах (github.io) — напрямую
const WORKER_URL = location.hostname === "moysite.duckdns.org"
? location.origin + "/price-api"
: "https://price-api.nifork.workers.dev";
const DEFAULT_UNITS = ['м²', 'пог. м', 'шт.', 'компл.', 'час', 'усл.'];
(function initCustomItemUnitSelect() {
const sel = document.getElementById('customItemUnit');
if (sel) sel.innerHTML = DEFAULT_UNITS.map(u => `<option value="${u}">${u}</option>`).join('');
})();
let cloudData = { services: [], users: [], history: [], objects: [] };
let currentUser = null;
let currentUserRole = null;
let currentUserMode = 'employee';
let currentUserHasTriedCompanyMode = false;
// Доступные режимы: 'company' — только своя компания, 'both' — выбор, 'staff' — только сотрудник
let currentUserAccess = 'both';
let authToken = null;
let invoiceCart = [];
// Скидка на весь счёт: { kind: 'pct' | 'rub', value } — процент или рубли; null — без скидки
let invoiceDiscount = null;
let invoiceAttachments = [];
let currentObjectId = null;
// Версия данных с сервера — отправляется при сохранении, чтобы не затереть
// изменения, которые кто-то сделал после того, как мы загрузили данные.
let cloudRev = null;
// То, что последний раз пришло с сервера (id → запись в виде JSON). При
// сохранении сравниваем с текущим и отправляем только изменения.
let cloudBase = null;
let cloudBaseRaw = null; // то же, что cloudBase, строкой — для копии на устройстве
let offlineSyncing = false;
let cloudLoaded = false; // данные с сервера получены; до этого сохранять нельзя — запись затёрла бы чужие
let editingRecordId = null;
let editingReturnContext = null;
let selectedRegisterRole = 'master';
let selectedLoginMode = 'employee';
let selectedDocType = 'invoice';
let objectHistorySubTab = 'invoice';

function escapeHtml(str) {
return String(str ?? '')
.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
.replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

window.addEventListener('DOMContentLoaded', async () => {
authToken = localStorage.getItem('authToken');
const savedUser = localStorage.getItem('currentUser');
currentUserRole = localStorage.getItem('currentUserRole');
currentUserMode = localStorage.getItem('currentUserMode') || 'employee';
currentUserHasTriedCompanyMode = localStorage.getItem('currentUserHasTriedCompanyMode') === 'true';
currentUserAccess = localStorage.getItem('currentUserAccess') || 'both';
if (authToken && savedUser) {
currentUser = savedUser;
await loadCloudData();
if (cloudData && Array.isArray(cloudData.objects)) {
showAppScreen();
setTimeout(() => { if (typeof fillMissingRoomSurfaces === 'function') fillMissingRoomSurfaces(); }, 1500);
} else {
handleLogout();
}
}
document.getElementById('clientName').addEventListener('input', updateInvoiceInfo);
document.getElementById('objectAddress').addEventListener('input', updateInvoiceInfo);
document.getElementById('invoiceNote').addEventListener('input', updateInvoiceInfo);

// Если прайс-лист поменяли в другой вкладке (например, через "Редактировать
// свой прайс-лист", раньше открывался отдельной вкладкой) — эта вкладка сама этого
// не узнает, пока страницу не перезагрузить. Обновляем список услуг при
// возврате на эту вкладку, чтобы кнопки "Добавить в счёт" не ссылались на
// уже неактуальные позиции.
document.addEventListener('visibilitychange', async () => {
if (document.visibilityState === 'visible' && authToken && currentUser) {
// тихое обновление: то, что мастер вводил (фокус, цифры, «Где», раскрытая категория), не сбрасываем
await refreshOnReturn();
}
});
});

// Вернулись в кабинет: берём свежие данные и, если счета или объекты изменились в другом месте
// (другой телефон, коннектор), перерисовываем экран — иначе в истории остаются старые суммы.
async function refreshOnReturn() {
const shown = () => JSON.stringify([cloudData && cloudData.history, cloudData && cloudData.objects]);
const before = shown();
await loadCloudData({ keepForm: true });
if (shown() === before) return;
// в карточке объекта что-то печатают — не сбиваем, обновим при следующем возврате
const el = document.activeElement;
const typing = el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.closest('#objectDetailView');
const y = window.scrollY;
if (typing) { if (!isCurrentClient()) renderHistory(); return; }
refreshViewsAfterReload();
window.scrollTo(0, y);
}

// Перерисовывает открытые вкладки после повторной загрузки данных.
function refreshViewsAfterReload() {
try {
if (!isCurrentClient()) {
populateObjectSelect();
renderHistory();
}
if (document.getElementById('objectsTab').style.display === 'block') {
if (currentObjectId) renderObjectDetail(); else renderObjects();
}
if (document.getElementById('usersTab').style.display === 'block') renderUsersList();
} catch (e) {
console.error('Не удалось обновить экран:', e);
}
}

// Снимок того, что мастер ввёл в карточках услуг: фокус, значения полей, раскрытая категория, прокрутка.
// Поля привязаны к услуге по названию, а не по номеру — если прайс поменялся, значения встанут на свои места.
const SVC_FIELD = /^(input_qty|select_unit|input_price|input_loc)_(\d+)$/;
function snapshotServiceForms() {
const box = document.getElementById('servicesList');
if (!box) return null;
const services = (cloudData && cloudData.services) || [];
const snap = { y: window.scrollY, fields: [], openCats: [], focus: null };
box.querySelectorAll('input[id], select[id]').forEach(el => {
const m = SVC_FIELD.exec(el.id);
const srv = m && services[Number(m[2])];
if (!srv) return;
const def = m[1] === 'input_qty' ? '1' : m[1] === 'input_price' ? String(srv.price) : m[1] === 'select_unit' ? (el.options[0] ? el.options[0].value : '') : '';
const f = { name: srv.name, kind: m[1], value: el.value, measure: el.dataset ? el.dataset.measure : undefined };
if (el.value !== def || f.measure) snap.fields.push(f);
if (el === document.activeElement) snap.focus = { name: srv.name, kind: m[1], start: el.selectionStart, end: el.selectionEnd };
});
box.querySelectorAll('.accordion-category.open .accordion-header > div:first-child > span').forEach(sp => { snap.openCats.push(sp.textContent); });
return snap;
}
function restoreServiceForms(snap) {
const box = document.getElementById('servicesList');
if (!snap || !box) return;
const services = (cloudData && cloudData.services) || [];
const idxOf = (name) => services.findIndex(x => !x.isCategory && x.name === name);
const elOf = (name, kind) => { const i = idxOf(name); return i < 0 ? null : document.getElementById(`${kind}_${i}`); };
box.querySelectorAll('.accordion-category').forEach(c => {
const t = c.querySelector('.accordion-header > div:first-child > span');
if (t && snap.openCats.includes(t.textContent)) c.classList.add('open');
});
snap.fields.forEach(f => {
const el = elOf(f.name, f.kind);
if (!el) return;
if (f.kind === 'select_unit' && ![...el.options].some(o => o.value === f.value)) return;
el.value = f.value;
if (f.measure) el.dataset.measure = f.measure;
});
window.scrollTo(0, snap.y);
if (snap.focus) {
const el = elOf(snap.focus.name, snap.focus.kind);
if (el) {
el.focus({ preventScroll: true });
try { if (snap.focus.start != null) el.setSelectionRange(snap.focus.start, snap.focus.end); } catch (e) { /* у числового поля выделения нет */ }
}
}
}

// opts.keepForm — тихое обновление при возврате на вкладку: ничего не мигает, а введённое не теряется
async function loadCloudData(opts = {}) {
if (!authToken) return;
const quiet = !!opts.keepForm;
const snap = quiet ? snapshotServiceForms() : null;
const prevServices = quiet ? JSON.stringify((cloudData && cloudData.services) || null) : null;
const loader = quiet ? null : document.getElementById('loader');
const maxAttempts = 3;
try {
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
try {
if (loader) {
loader.style.display = 'block';
loader.textContent = attempt === 1 ? 'Загрузка данных...' : `Облако не отвечает, пробую ещё раз (${attempt}/${maxAttempts})...`;
}
const res = await authFetch(`${WORKER_URL}/appdata`, {
headers: { "Authorization": "Bearer " + authToken }
});
if (res.ok) {
const result = await res.json();
cloudData = result.data;
cloudRev = typeof result.rev === 'number' ? result.rev : null;
cloudLoaded = true;
if (!Array.isArray(cloudData.objects)) cloudData.objects = [];
rememberCloudBase();
cloudData.self = result.self || { login: currentUser, email: '', companyName: '' };
paidPendingBadge();
if (result.role) {
currentUserRole = result.role;
localStorage.setItem('currentUserRole', currentUserRole);
}
if (result.mode) {
currentUserMode = result.mode;
localStorage.setItem('currentUserMode', currentUserMode);
}
if (typeof result.hasTriedCompanyMode === 'boolean') {
currentUserHasTriedCompanyMode = result.hasTriedCompanyMode;
localStorage.setItem('currentUserHasTriedCompanyMode', String(currentUserHasTriedCompanyMode));
}
if (result.access) setUserAccess(result.access);
afterCloudLoaded();
return;
}
if (res.status === 401) {
authToken = null;
localStorage.removeItem('authToken');
localStorage.removeItem('currentUser');
return;
}
// Другие коды (перегрузка, лимиты облака и т.п.) — есть смысл повторить.
if (attempt === maxAttempts) { useOfflineCopy(); return; }
} catch (e) {
console.error(`Ошибка загрузки (попытка ${attempt}/${maxAttempts}):`, e);
if (attempt === maxAttempts) { useOfflineCopy(); return; }
}
await new Promise(r => setTimeout(r, 600 * attempt));
}
} finally {
if (loader) loader.style.display = 'none';
// прайс не изменился — экран не трогаем, иначе пропадёт фокус и введённое
if (!quiet || prevServices !== JSON.stringify((cloudData && cloudData.services) || null)) {
renderServices();
if (quiet) restoreServiceForms(snap);
}
}
}

function indexById(list) {
if (!Array.isArray(list)) return new Map();
const map = new Map();
for (const item of list) {
if (!item || typeof item !== 'object' || item.id == null) return null; // без id — только целиком
map.set(String(item.id), JSON.stringify(item));
}
return map;
}

const WHOLE_FIELDS = ['services', 'users', 'pirogHistory'];

function makeBase(src) {
return src ? {
objects: indexById(src.objects),
history: indexById(src.history),
whole: Object.fromEntries(WHOLE_FIELDS.map(k => [k, JSON.stringify(src[k] ?? null)])),
} : null;
}

function rememberCloudBase() {
cloudBase = makeBase(cloudData);
cloudBaseRaw = cloudData ? JSON.stringify(offlinePick(cloudData)) : null;
}

/* ---------- работа без связи ----------
Копия данных лежит на устройстве (своя для каждого логина и режима): data —
как сейчас на экране, base — как было на сервере при последней связи.
Нет связи — изменения сохраняются в копию; связь появилась — страница берёт
свежие данные с сервера, накладывает на них изменения (data против base) и
отправляет их как обычное сохранение по записям. */

function offlinePick(d) {
const out = {};
for (const k of ['objects', 'history', ...WHOLE_FIELDS]) out[k] = d ? d[k] : undefined;
return out;
}

function offlineKey() {
return 'calcOffline:' + (currentUser || '') + ':' + (currentUserMode || 'employee');
}

function readOfflineCopy() {
try { return JSON.parse(localStorage.getItem(offlineKey()) || 'null'); } catch (e) { return null; }
}

function writeOfflineCopy(dirty) {
if (!currentUser || !cloudData) return true;
try {
localStorage.setItem(offlineKey(), JSON.stringify({ v: 1, at: Date.now(), rev: cloudRev, dirty: !!dirty, base: cloudBaseRaw, data: offlinePick(cloudData) }));
updateOfflineBadge();
return true;
} catch (e) {
console.warn('Копия на устройстве не записалась:', e);
return false;
}
}

function hasUnsentChanges() {
const c = readOfflineCopy();
return !!(c && c.dirty);
}

function updateOfflineBadge() {
let el = document.getElementById('offlineBadge');
const dirty = hasUnsentChanges();
const offline = cloudLoaded === 'offline';
if (!dirty && !offline) { if (el) el.remove(); return; }
if (!el) {
el = document.createElement('button');
el.type = 'button';
el.id = 'offlineBadge';
el.style.cssText = 'position:fixed; left:50%; transform:translateX(-50%); bottom:calc(14px + env(safe-area-inset-bottom)); z-index:9998; background:#14181f; color:#fff; border:none; border-radius:999px; padding:8px 14px; font-size:12px; font-weight:600; box-shadow:0 4px 14px rgba(0,0,0,.25); max-width:calc(100% - 32px);';
el.onclick = () => syncOffline(true);
document.body.appendChild(el);
}
el.textContent = dirty
? '⏳ Изменения на устройстве, ещё не отправлены — отправлю при связи'
: '📴 Нет связи — показаны данные с устройства';
}

// Загрузка с сервера не удалась — берём копию с устройства, если она есть.
function useOfflineCopy() {
const c = readOfflineCopy();
if (!c || !c.data || !c.base) return;
const self = (cloudData && cloudData.self) || { login: currentUser, email: '', companyName: '' };
cloudData = { ...c.data, self };
if (!Array.isArray(cloudData.objects)) cloudData.objects = [];
if (!Array.isArray(cloudData.history)) cloudData.history = [];
cloudRev = typeof c.rev === 'number' ? c.rev : null;
cloudBaseRaw = c.base;
try { cloudBase = makeBase(JSON.parse(c.base)); } catch (e) { cloudBase = null; }
cloudLoaded = 'offline';
setTimeout(updateOfflineBadge, 0);
}

function applyLocalOps(list, d, prepend) {
let out = Array.isArray(list) ? list.slice() : [];
if (d.delete.length) { const del = new Set(d.delete); out = out.filter(x => !(x && x.id != null && del.has(String(x.id)))); }
const pos = new Map(out.map((x, i) => [x && x.id != null ? String(x.id) : null, i]));
const fresh = [];
for (const item of d.upsert) {
const i = pos.get(String(item.id));
if (i !== undefined) out[i] = item; else fresh.push(item);
}
return prepend ? [...fresh, ...out] : [...out, ...fresh];
}

// Данные с сервера только что загрузились: если на устройстве остались
// неотправленные изменения — накладываем их и отправляем.
function afterCloudLoaded() {
const c = readOfflineCopy();
if (!c || !c.dirty || !c.data || !c.base) { writeOfflineCopy(false); return; }
let base;
try { base = makeBase(JSON.parse(c.base)); } catch (e) { base = null; }
if (!base) { writeOfflineCopy(false); return; }
let changed = false;
for (const name of ['objects', 'history']) {
const d = diffAgainst(c.data[name], base[name]);
if (d === null) { if (JSON.stringify(c.data[name]) !== JSON.stringify(cloudData[name])) { cloudData[name] = c.data[name]; changed = true; } continue; }
if (d.upsert.length || d.delete.length) { cloudData[name] = applyLocalOps(cloudData[name], d, true); changed = true; }
}
for (const k of WHOLE_FIELDS) {
if (JSON.stringify(c.data[k] ?? null) !== base.whole[k]) { cloudData[k] = c.data[k]; changed = true; }
}
if (!changed) { writeOfflineCopy(false); return; }
// Отправляем уже после того, как экран отрисуется с загруженными данными.
setTimeout(async () => {
refreshViewsAfterReload();
const ok = await saveCloudData();
if (ok && !hasUnsentChanges()) showAddToast('Изменения, сделанные без связи, отправлены');
}, 0);
}

async function syncOffline(manual) {
if (offlineSyncing || !authToken || !currentUser) return;
if (!manual && navigator.onLine === false) return;
offlineSyncing = true;
try {
if (cloudLoaded === 'offline') {
await loadCloudData({ keepForm: true });
if (cloudLoaded === true) refreshViewsAfterReload();
} else if (cloudLoaded === true && hasUnsentChanges()) {
await saveCloudData();
}
} finally {
offlineSyncing = false;
updateOfflineBadge();
}
}

window.addEventListener('online', () => syncOffline(false));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncOffline(false); });
setInterval(() => { if (cloudLoaded === 'offline' || hasUnsentChanges()) syncOffline(false); }, 30000);

// Изменения по сравнению с тем, что пришло с сервера: { upsert, delete }.
// null — если сравнить нельзя (нет базы или у записи нет id): тогда список уходит целиком.
function diffList(name) {
return diffAgainst(cloudData[name], cloudBase && cloudBase[name]);
}

function diffAgainst(listIn, base) {
const list = Array.isArray(listIn) ? listIn : [];
if (!base) return null;
const upsert = [];
const seen = new Set();
for (const item of list) {
if (!item || typeof item !== 'object' || item.id == null) return null;
const id = String(item.id);
seen.add(id);
if (base.get(id) !== JSON.stringify(item)) upsert.push(item);
}
const del = [...base.keys()].filter(id => !seen.has(id));
return { upsert, delete: del };
}

function buildSaveBody() {
const body = { ...cloudData, self: undefined, baseRev: cloudRev ?? undefined };
const ops = {};
const now = Date.now();
for (const name of ['objects', 'history']) {
const d = diffList(name);
if (!d) continue;
// Время изменения ставим тем записям, что реально меняются, — по нему
// сортируются объекты («Дата изменения»).
for (const item of d.upsert) item.updatedAt = now;
ops[name] = d;
delete body[name];
}
if (Object.keys(ops).length) body.ops = ops;
// Прайс, мастера и расчёты пирога уходят, только если их меняли, — иначе
// каждое сохранение «трогало» бы их и мешало другим страницам.
if (cloudBase && cloudBase.whole) {
for (const k of Object.keys(cloudBase.whole)) {
if (JSON.stringify(cloudData[k] ?? null) === cloudBase.whole[k]) delete body[k];
}
}
return body;
}

// Нет связи: изменения остаются на устройстве и уйдут, когда связь появится.
function saveOffline() {
hideSyncStatus(0);
if (!writeOfflineCopy(true)) {
alert('Нет связи, а сохранить на устройстве не удалось (мало места). Изменения не сохранены.');
return false;
}
showAddToast('Нет связи — сохранено на устройстве, отправлю позже');
return true;
}

async function saveCloudData() {
if (cloudLoaded === 'offline') {
if (typeof stampRoomSurfaces === 'function') stampRoomSurfaces();
return saveOffline();
}
if (!cloudLoaded) {
// Данные при входе не загрузились — у страницы пустой список. Сохранение
// перезаписало бы общие объекты и счета, поэтому сначала грузим заново.
await loadCloudData();
if (!cloudLoaded) {
alert('Не удалось загрузить данные из облака, ничего не сохранено. Проверьте связь и обновите страницу.');
return false;
}
alert('Данные были загружены заново. Повторите последнее действие.');
refreshViewsAfterReload();
return false;
}
// Сохранение не ждёт бесконечно: 20 с на попытку, две попытки, дальше —
// на устройство (уйдёт само, когда связь наладится). Повтор безопасен:
// изменения по записям применяются по id, двойная отправка ничего не портит.
const maxAttempts = 2;
const SAVE_TIMEOUT_MS = 20000;
if (typeof stampRoomSurfaces === 'function') stampRoomSurfaces();
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
const label = attempt === 1 ? 'Сохраняю в облако…' : 'Связь плохая, пробую ещё раз…';
showSyncStatus(label);
const ctrl = new AbortController();
const slowTimer = setTimeout(() => showSyncStatus(label.replace('…', '') + ' — связь медленная, жду…'), 6000);
const abortTimer = setTimeout(() => ctrl.abort(), SAVE_TIMEOUT_MS);
try {
const res = await fetch(`${WORKER_URL}/appdata`, {
method: "PUT",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
body: JSON.stringify(buildSaveBody()),
signal: ctrl.signal
}).finally(() => { clearTimeout(slowTimer); clearTimeout(abortTimer); });
let result = null;
try { result = await res.json(); } catch (parseErr) { /* ответ мог быть пустым */ }
if (res.status === 409) {
// Кто-то другой успел сохранить изменения — наши данные устарели.
// Не перезаписываем его работу: загружаем свежие данные и просим
// повторить последнее действие.
hideSyncStatus(0);
const savedSelf = cloudData.self;
await loadCloudData();
if (!cloudData.self) cloudData.self = savedSelf;
refreshViewsAfterReload();
alert((result && result.error) || 'Данные изменились на другом устройстве. Загружены свежие данные — повторите последнее действие.');
return false;
}
if (res.ok) {
const keepSelf = cloudData.self;
cloudData = result ? result.data : cloudData;
if (cloudData && !cloudData.self) cloudData.self = keepSelf;
if (result && result.data) rememberCloudBase();
if (result && typeof result.rev === 'number') cloudRev = result.rev;
writeOfflineCopy(false);
showSyncStatus('Сохранено');
hideSyncStatus();
return true;
}
if (res.status === 401) {
hideSyncStatus(0);
alert("Сессия истекла, войдите снова.");
handleLogout();
return false;
}
if (attempt === maxAttempts) {
// Сервер недоступен (5xx, перегрузка) — как без связи: храним на устройстве.
if (res.status >= 500 || res.status === 429) return saveOffline();
hideSyncStatus(0);
alert('Не удалось сохранить данные' + (result && result.error ? (': ' + result.error) : (' (ошибка ' + res.status + ')')) + '. Попробуйте ещё раз — изменения могли не сохраниться в облаке.');
return false;
}
} catch (e) {
console.error(`Ошибка сохранения (попытка ${attempt}/${maxAttempts}):`, e);
if (attempt === maxAttempts) return saveOffline();
}
await new Promise(r => setTimeout(r, 600 * attempt));
}
return false;
}

function switchAuthMode(mode) {
document.getElementById('loginFormSection').style.display = mode === 'login' ? 'block' : 'none';
document.getElementById('registerFormSection').style.display = mode === 'register' ? 'block' : 'none';
document.getElementById('recoveryFormSection').style.display = mode === 'recovery' ? 'block' : 'none';
document.getElementById('authError').style.display = 'none';
document.getElementById('regError').style.display = 'none';
if (mode === 'register') setRegisterRole('master');
if (mode === 'login') setLoginMode('employee');
}

// Вход и регистрация не висят бесконечно, если сеть режет сервер:
// через 15 секунд запрос обрывается с понятной подсказкой.
const AUTH_TIMEOUT_MS = 15000;
const AUTH_TIMEOUT_TEXT = 'Сервер не ответил за 15 секунд. Похоже, сеть блокирует сайт — включите или выключите VPN, смените Wi-Fi/мобильный интернет и попробуйте ещё раз.';

function authFetch(url, options) {
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), AUTH_TIMEOUT_MS);
return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function authNetworkError(e) {
return e && e.name === 'AbortError' ? AUTH_TIMEOUT_TEXT : 'Нет связи с сервером. Проверьте интернет (или попробуйте с VPN/без VPN) и нажмите ещё раз.';
}

// Пока идёт запрос — кнопка неактивна и показывает «Вход…»
async function withBusyButton(btn, busyText, work) {
if (!btn) return work();
if (btn.disabled) return;
const text = btn.textContent;
btn.disabled = true;
btn.textContent = busyText;
try { return await work(); } finally { btn.disabled = false; btn.textContent = text; }
}

async function handleLogin(btn) {
return withBusyButton(btn, 'Вход…', loginRequest);
}

async function loginRequest() {
const inputVal = document.getElementById('loginInput').value.trim();
const p = document.getElementById('passInput').value.trim();
const errDiv = document.getElementById('authError');
try {
const res = await authFetch(`${WORKER_URL}/login`, {
method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify({ login: inputVal, password: p })
});
const result = await res.json();
if (!res.ok) {
errDiv.textContent = result.error || 'Неверный логин/email или пароль';
errDiv.style.display = 'block';
return;
}
authToken = result.token;
currentUser = result.login;
currentUserRole = result.role;
currentUserMode = result.mode || 'employee';
localStorage.setItem('authToken', authToken);
localStorage.setItem('currentUser', currentUser);
localStorage.setItem('currentUserRole', currentUserRole);
localStorage.setItem('currentUserMode', currentUserMode);
currentUserHasTriedCompanyMode = !!result.hasTriedCompanyMode;
localStorage.setItem('currentUserHasTriedCompanyMode', String(currentUserHasTriedCompanyMode));
setUserAccess(result.access || 'both');
if (result.role === 'admin') {
localStorage.setItem('isAdminAuthorized', 'true');
} else {
localStorage.removeItem('isAdminAuthorized');
}
errDiv.style.display = 'none';
await loadCloudData();
showAppScreen();
} catch (e) {
errDiv.textContent = authNetworkError(e);
errDiv.style.display = 'block';
}
}

// Выбор «Сотрудник / Своя компания» на экране входа убран: режим задаёт
// доступ аккаунта, а у кого есть выбор — переключается в меню.
function setLoginMode(mode) {
selectedLoginMode = mode;
}

function setDocType(type) {
selectedDocType = type;
if (typeof scheduleDraftSave === 'function') scheduleDraftSave();
document.getElementById('docTypeInvoiceBtn').classList.toggle('active', type === 'invoice');
document.getElementById('docTypeEstimateBtn').classList.toggle('active', type === 'estimate');
document.getElementById('invoicePreviewHeading').textContent = type === 'estimate' ? 'Предпросмотр расчёта' : 'Предпросмотр счета';
updateCalcBarTotal();
}

function setRegisterRole(role) {
selectedRegisterRole = role;
document.getElementById('regRoleMasterBtn').classList.toggle('active', role === 'master');
document.getElementById('regRoleClientBtn').classList.toggle('active', role === 'client');
}

async function handleRegister(btn) {
return withBusyButton(btn, 'Регистрирую…', registerRequest);
}

async function registerRequest() {
const l = document.getElementById('regLoginInput').value.trim();
const email = document.getElementById('regEmailInput').value.trim();
const p = document.getElementById('regPassInput').value.trim();
const errDiv = document.getElementById('regError');
errDiv.style.display = 'none';
if (!l || !email || !p) {
errDiv.textContent = 'Заполните все поля!';
errDiv.style.display = 'block';
return;
}
try {
const res = await authFetch(`${WORKER_URL}/register`, {
method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify({ login: l, email, password: p, role: selectedRegisterRole })
});
const result = await res.json();
if (!res.ok) {
errDiv.textContent = result.error || 'Ошибка регистрации';
errDiv.style.display = 'block';
return;
}
authToken = result.token;
currentUser = result.login;
currentUserRole = result.role;
currentUserMode = result.mode || 'employee';
localStorage.setItem('authToken', authToken);
localStorage.setItem('currentUser', currentUser);
localStorage.setItem('currentUserRole', currentUserRole);
localStorage.setItem('currentUserMode', currentUserMode);
setUserAccess(result.access || 'company');
localStorage.removeItem('isAdminAuthorized');
await loadCloudData();
showAppScreen();
} catch (e) {
errDiv.textContent = authNetworkError(e);
errDiv.style.display = 'block';
}
}

function isCurrentAdmin() {
return currentUser === 'admin' || currentUserRole === 'admin';
}

function isCurrentClient() {
return currentUserRole === 'client';
}

function isCompanyMode() {
return currentUserMode === 'company';
}

function showAppScreen() {
document.getElementById('authScreen').style.display = 'none';
document.getElementById('appScreen').style.display = 'block';
document.getElementById('userBadge').textContent = currentUser + (isCompanyMode() ? ' · своя компания' : '');
document.getElementById('companyModePromo').style.display =
(!isCurrentClient() && !isCompanyMode() && !currentUserHasTriedCompanyMode && currentUserAccess === 'both') ? 'block' : 'none';
document.getElementById('tabUsersBtn').style.display = (isCurrentAdmin() && !isCompanyMode()) ? 'block' : 'none';
document.getElementById('tabStatsBtn').style.display = (isCurrentAdmin() && !isCompanyMode()) ? 'block' : 'none';
paidPendingBadge();
document.getElementById('editPriceListLink').style.display = isCompanyMode() ? 'inline-flex' : 'none';
updateModeSwitch();
document.getElementById('tabCalcBtn').style.display = isCurrentClient() ? 'none' : 'block';
document.getElementById('tabHistoryBtn').style.display = isCurrentClient() ? 'none' : 'block';
if (document.getElementById('tabTimerBtn')) document.getElementById('tabTimerBtn').style.display = isCurrentClient() ? 'none' : 'block';
document.getElementById('tabProfileBtn').style.display = isCurrentClient() ? 'none' : 'block';
updateNavigation();
if (isCurrentClient()) {
switchTab('objects');
} else {
populateObjectSelect();
renderHistory();
offerDraftRestore();
}
}

function setUserAccess(access) {
currentUserAccess = access;
try { localStorage.setItem('currentUserAccess', access); } catch (e) {}
}

function updateModeSwitch() {
const box = document.getElementById('userModeSwitch');
if (!box) return;
// Выбор режима — только у тех, кого админ добавил в команду (и у самого админа)
box.style.display = (!isCurrentClient() && currentUserAccess === 'both') ? 'block' : 'none';
document.getElementById('menuModeEmployeeBtn').classList.toggle('active', !isCompanyMode());
document.getElementById('menuModeCompanyBtn').classList.toggle('active', isCompanyMode());
}

// Переключение «Сотрудник» ⇄ «Своя компания» без выхода: сервер выдаёт новый
// токен с другим режимом, а страница перезагружается уже с данными этого режима.
async function switchUserMode(mode) {
if (isCurrentClient() || !authToken) return;
if (mode === currentUserMode) { toggleUserMenu(false); return; }
const btns = [document.getElementById('menuModeEmployeeBtn'), document.getElementById('menuModeCompanyBtn')];
btns.forEach(b => b.disabled = true);
try {
const res = await fetch(`${WORKER_URL}/switch-mode`, {
method: 'POST',
headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken },
body: JSON.stringify({ mode })
});
const result = await res.json().catch(() => ({}));
if (!res.ok) {
if (res.status === 401) { alert('Вход истёк — войдите заново.'); handleLogout(); return; }
alert(result.error || 'Не удалось переключить режим, попробуйте ещё раз.');
return;
}
saveDraftNow();
localStorage.setItem('authToken', result.token);
localStorage.setItem('currentUser', result.login);
localStorage.setItem('currentUserRole', result.role);
localStorage.setItem('currentUserMode', result.mode || 'employee');
localStorage.setItem('currentUserHasTriedCompanyMode', String(!!result.hasTriedCompanyMode));
location.reload();
} catch (e) {
alert('Ошибка сети, попробуйте ещё раз.');
} finally {
btns.forEach(b => b.disabled = false);
}
}

function handleLogout(ask) {
const unsent = hasUnsentChanges();
if (ask && unsent && !confirm('Есть изменения, которые ещё не отправлены (не было связи). Они останутся на этом устройстве и уйдут, когда вы снова войдёте здесь. Выйти?')) return;
// Копию данных на устройстве без неотправленного удаляем — чтобы после
// выхода на чужом телефоне не оставалось объектов и счетов.
if (!unsent) { try { localStorage.removeItem(offlineKey()); } catch (e) {} }
cloudLoaded = false;
currentUser = null;
currentUserRole = null;
currentUserMode = 'employee';
currentUserHasTriedCompanyMode = false;
authToken = null;
localStorage.removeItem('currentUser');
localStorage.removeItem('authToken');
localStorage.removeItem('isAdminAuthorized');
localStorage.removeItem('currentUserRole');
localStorage.removeItem('currentUserMode');
localStorage.removeItem('currentUserHasTriedCompanyMode');
document.getElementById('authScreen').style.display = 'block';
document.getElementById('appScreen').style.display = 'none';
document.body.classList.remove('has-bottom-nav', 'calc-active');
saveDraftNow();
draftReady = false;
hideDraftOffer();
const bottomNav = document.getElementById('bottomNav');
if (bottomNav) bottomNav.style.display = 'none';
switchAuthMode('login');
}

// Меню пользователя (Профиль, Мастера, Статистика, Выйти)
function toggleUserMenu(force) {
const menu = document.getElementById('userMenu');
const btn = document.getElementById('userMenuBtn');
if (!menu || !btn) return;
const open = typeof force === 'boolean' ? force : !menu.classList.contains('open');
menu.classList.toggle('open', open);
btn.setAttribute('aria-expanded', String(open));
}

document.addEventListener('click', (e) => {
if (!e.target.closest('.user-menu-wrap')) toggleUserMenu(false);
});
document.addEventListener('keydown', (e) => {
if (e.key === 'Escape') toggleUserMenu(false);
});

// Пока в поле ввода стоит курсор (открыта клавиатура), нижняя панель
// прячется — иначе на телефоне она поднимается над клавиатурой и
// закрывает поле, в которое печатаешь.
function isTextField(el) {
if (!el) return false;
if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
if (el.tagName !== 'INPUT') return false;
return !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color'].includes(el.type);
}
// Клавиатура считается открытой, когда курсор в поле И видимая область
// экрана заметно уменьшилась. Одного курсора мало: на Android клавиатуру
// часто закрывают жестом «назад», а курсор остаётся в поле — панель
// должна вернуться сразу, а не после касания где-то ещё.
function updateKeyboardState() {
const focused = isTextField(document.activeElement);
let open = focused;
if (focused && window.visualViewport) {
open = window.visualViewport.height < window.innerHeight - 120;
}
document.body.classList.toggle('keyboard-open', open);
}
document.addEventListener('focusin', () => setTimeout(updateKeyboardState, 300));
document.addEventListener('focusout', () => setTimeout(updateKeyboardState, 100));
if (window.visualViewport) window.visualViewport.addEventListener('resize', updateKeyboardState);

// Нижняя панель и пункты меню — в зависимости от роли
function updateNavigation() {
const client = isCurrentClient();
const nav = document.getElementById('bottomNav');
if (nav) nav.style.display = client ? 'none' : 'block';
document.body.classList.toggle('has-bottom-nav', !client);
const calcTab = document.getElementById('calcTab');
document.body.classList.toggle('calc-active', !client && !!calcTab && calcTab.style.display !== 'none');
// У заказчика в меню остаётся только «Выйти» — разделитель не нужен
const sep = document.getElementById('userMenuSep');
if (sep) sep.style.display = client ? 'none' : 'block';
}

function switchTab(tab) {
toggleUserMenu(false);
closeSheet();
document.body.classList.toggle('calc-active', tab === 'calc' && !isCurrentClient());
const prevScrollTab = document.querySelector('.nav-tab.active, .menu-item.active');
document.getElementById('calcTab').style.display = tab === 'calc' ? 'block' : 'none';
document.getElementById('objectsTab').style.display = tab === 'objects' ? 'block' : 'none';
document.getElementById('historyTab').style.display = tab === 'history' ? 'block' : 'none';
document.getElementById('profileTab').style.display = tab === 'profile' ? 'block' : 'none';
document.getElementById('usersTab').style.display = tab === 'users' ? 'block' : 'none';
document.getElementById('statsTab').style.display = tab === 'stats' ? 'block' : 'none';
document.getElementById('paidTab').style.display = tab === 'paid' ? 'block' : 'none';
document.getElementById('tabPaidBtn').classList.toggle('active', tab === 'paid');
document.getElementById('tabCalcBtn').classList.toggle('active', tab === 'calc');
document.getElementById('tabObjectsBtn').classList.toggle('active', tab === 'objects');
document.getElementById('tabHistoryBtn').classList.toggle('active', tab === 'history');
document.getElementById('tabProfileBtn').classList.toggle('active', tab === 'profile');
document.getElementById('tabUsersBtn').classList.toggle('active', tab === 'users');
document.getElementById('tabStatsBtn').classList.toggle('active', tab === 'stats');
if (prevScrollTab && prevScrollTab.id !== ({ calc: 'tabCalcBtn', objects: 'tabObjectsBtn', history: 'tabHistoryBtn', profile: 'tabProfileBtn', users: 'tabUsersBtn', stats: 'tabStatsBtn', paid: 'tabPaidBtn' })[tab]) {
window.scrollTo(0, 0);
}
if (tab === 'history') renderHistory();
if (tab === 'profile') renderProfile();
if (tab === 'users') renderUsersList();
if (tab === 'stats') renderStats();
if (tab === 'paid') renderPaidAdmin();
if (tab === 'objects') {
closeObjectDetail();
const newObjectCard = document.getElementById('newObjectCard');
if (newObjectCard) newObjectCard.style.display = isCurrentClient() ? 'none' : 'block';
renderObjects();
}
}

function toggleAccordion(headerEl) {
const categoryBlock = headerEl.closest('.accordion-category');
const isOpen = categoryBlock.classList.contains('open');
const parentContainer = categoryBlock.parentElement;
parentContainer.querySelectorAll('.accordion-category').forEach(block => {
block.classList.remove('open');
});
if (!isOpen) {
categoryBlock.classList.add('open');
}
}

function renderServices() {
const container = document.getElementById('servicesList');
if (!container) return;
container.innerHTML = '';
const queryInput = document.getElementById('searchCalcInput');
const query = queryInput ? queryInput.value.toLowerCase().trim() : '';
const services = cloudData.services || [];
let groups = [];
let currentGroup = { category: null, items: [] };
services.forEach((srv, idx) => {
if (srv.isCategory) {
if (currentGroup.category !== null || currentGroup.items.length > 0) {
groups.push(currentGroup);
}
currentGroup = { category: srv, items: [] };
} else {
currentGroup.items.push({ service: srv, globalIdx: idx });
}
});
if (currentGroup.category !== null || currentGroup.items.length > 0) {
groups.push(currentGroup);
}
let hasResults = false;
groups.forEach(group => {
let filteredItems = group.items;
let categoryMatches = group.category ? group.category.name.toLowerCase().includes(query) : false;
if (query) {
filteredItems = group.items.filter(item => item.service.name.toLowerCase().includes(query));
if (!categoryMatches && filteredItems.length === 0) return;
}
hasResults = true;
const categoryBlock = document.createElement('div');
categoryBlock.className = 'accordion-category';
if (query) categoryBlock.classList.add('open');
const catName = group.category ? group.category.name : "Без категории";
const headerEl = document.createElement('div');
headerEl.className = 'accordion-header';
headerEl.onclick = () => toggleAccordion(headerEl);
headerEl.innerHTML = `
<div style="display:flex; align-items:center; gap:8px; flex:1;">
<span>${escapeHtml(catName)}</span>
</div>
<div style="display:flex; align-items:center; gap:6px;">
<span style="font-size:11px; color:#5d6878; font-weight:normal;">(${filteredItems.length})</span>
<span class="accordion-arrow">▼</span>
</div>
`;
categoryBlock.appendChild(headerEl);
const contentEl = document.createElement('div');
contentEl.className = 'accordion-content';
if (filteredItems.length === 0) {
contentEl.innerHTML = '<div style="font-size:12px; color:#8d97a5; padding:4px;">Нет услуг в этой категории</div>';
} else {
filteredItems.forEach(item => {
const srv = item.service;
const idx = item.globalIdx;
let unitsOptions = DEFAULT_UNITS.map(u => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('');
const card = document.createElement('div');
card.className = 'service-card';
card.innerHTML = `
<div class="service-title">
<span>${escapeHtml(srv.name)}</span>
<span style="display:flex; align-items:center; gap:4px;" title="Можно изменить цену разово, только для этого счёта">
<input type="number" id="input_price_${idx}" class="price-edit-input" value="${srv.price}" min="0" step="1">
<span style="font-size:12px; color:#1d7a4c; font-weight:700;">₽</span>
</span>
</div>
<div class="unit-row">
<input type="number" id="input_qty_${idx}" min="0" step="any" value="1" placeholder="Кол-во" oninput="delete this.dataset.measure">
<select id="select_unit_${idx}">${unitsOptions}</select>
<button type="button" class="mp-mini" onclick="openMeasure({ kind: 'service', idx: ${idx} })" aria-label="Посчитать замером"><svg class="ic"><use href="#i-ruler"/></svg></button>
</div>
<div class="loc-box"><input type="text" id="input_loc_${idx}" class="location-input" placeholder="Где на объекте (необязательно, например: кухня)" autocomplete="off" onfocus="locOpen(${idx})" oninput="if (!document.getElementById('loc_pop_${idx}').hidden) renderLocPop(${idx})"><div class="loc-pop" id="loc_pop_${idx}" hidden></div></div>
<button type="button" class="add-to-cart-btn" data-idx="${idx}" onclick="addToInvoice(${idx})">Добавить в счёт</button>
`;
contentEl.appendChild(card);
});
}
categoryBlock.appendChild(contentEl);
container.appendChild(categoryBlock);
});
if (!hasResults && query) {
container.innerHTML = '<div style="text-align:center; color:#8d97a5; padding:20px;">Ничего не найдено</div>';
}
renderInvoice();
}

// Замер, вставленный в поле количества, прикрепляется к позиции —
// если число в поле с тех пор не меняли.
function takeMeasureNote(input, qty) {
if (!input || !input.dataset.measure) return null;
let note = null;
try { note = JSON.parse(input.dataset.measure); } catch (e) { /* пусто */ }
delete input.dataset.measure;
return note && Math.abs(Number(note.value) - Number(qty)) < 0.0005 ? note : null;
}

function addCustomInvoiceItem() {
const nameInput = document.getElementById('customItemName');
const priceInput = document.getElementById('customItemPrice');
const qtyInput = document.getElementById('customItemQty');
const unitSelect = document.getElementById('customItemUnit');
if (!nameInput || !priceInput || !qtyInput || !unitSelect) return;
const name = nameInput.value.trim();
let price = parseFloat(priceInput.value);
let qty = parseFloat(qtyInput.value);
const unit = unitSelect.value;
if (!name) {
alert('Укажите название позиции!');
nameInput.focus();
return;
}
if (isNaN(price) || price < 0) {
alert('Укажите корректную цену!');
priceInput.focus();
return;
}
if (isNaN(qty) || qty <= 0) {
alert('Укажите корректное количество!');
qtyInput.focus();
return;
}
const measureNote = takeMeasureNote(qtyInput, qty);
// Погонный метр: меньше одного не бывает, больше — считается как есть (1,001 → 1,001)
if (unit === 'пог. м') qty = Math.max(1, qty);
invoiceCart.push({ name, price, qty, unit, location: '', ...(measureNote ? { measure: measureNote } : {}) });
renderInvoice();
showAddToast(`Добавлено: ${name}`);
nameInput.value = '';
priceInput.value = '';
qtyInput.value = '1';
}

function addToInvoice(idx) {
const qtyInput = document.getElementById(`input_qty_${idx}`);
const unitSelect = document.getElementById(`select_unit_${idx}`);
const priceInput = document.getElementById(`input_price_${idx}`);
const locInput = document.getElementById(`input_loc_${idx}`);
if (!qtyInput || !unitSelect) return;
let qty = parseFloat(qtyInput.value);
const unit = unitSelect.value;
const srv = cloudData.services[idx];
let price = priceInput ? parseFloat(priceInput.value) : Number(srv.price);
if (isNaN(price) || price < 0) price = Number(srv.price);
if (isNaN(qty) || qty <= 0) {
alert('Укажите корректное количество!');
return;
}
// Погонный метр: меньше одного не бывает, больше — считается как есть (1,001 → 1,001)
if (unit === 'пог. м') qty = Math.max(1, qty);
const location = locInput ? locInput.value.trim() : '';
const measureNote = takeMeasureNote(qtyInput, parseFloat(qtyInput.value));
invoiceCart.push({ name: srv.name, price, qty, unit, location, ...(measureNote ? { measure: measureNote } : {}) });
renderInvoice();
showAddToast(`Добавлено: ${srv.name}`);
if (locInput) locInput.value = '';
const btn = document.querySelector(`.add-to-cart-btn[data-idx="${idx}"]`);
if (btn) {
btn.classList.remove('just-added');
void btn.offsetWidth;
btn.classList.add('just-added');
setTimeout(() => btn.classList.remove('just-added'), 400);
}
}

let addToastTimer = null;
function showAddToast(message) {
let toast = document.getElementById('addToast');
if (!toast) {
toast = document.createElement('div');
toast.id = 'addToast';
toast.className = 'add-toast';
document.body.appendChild(toast);
}
toast.textContent = message;
clearTimeout(addToastTimer);
requestAnimationFrame(() => toast.classList.add('show'));
addToastTimer = setTimeout(() => toast.classList.remove('show'), 1600);
}

// В отличие от showAddToast (сам гаснет через 1.6с), это уведомление
// остаётся на экране, пока идёт загрузка/сохранение в облако — используется
// вместе с повторными попытками при сбоях сети или самого JSONBin.
function showSyncStatus(message) {
let toast = document.getElementById('addToast');
if (!toast) {
toast = document.createElement('div');
toast.id = 'addToast';
toast.className = 'add-toast';
document.body.appendChild(toast);
}
clearTimeout(addToastTimer);
toast.textContent = message;
requestAnimationFrame(() => toast.classList.add('show'));
}

function hideSyncStatus(delayMs = 1200) {
const toast = document.getElementById('addToast');
if (!toast) return;
clearTimeout(addToastTimer);
addToastTimer = setTimeout(() => toast.classList.remove('show'), delayMs);
}

function removeFromInvoice(idx) {
invoiceCart.splice(idx, 1);
renderInvoice();
}

/* ===================== ФОТО/ФАЙЛЫ ОТЧЁТА (R2) ===================== */

// Файлы грузятся по два одновременно: зависший файл не держит остальные.
const UPLOAD_CONCURRENCY = 2;
const uploadQueue = [];
let uploadsRunning = 0;
const uploadJobs = new Map(); // tempId → { file, xhr, cancelled }

function handleReportFileSelect(event) {
const files = Array.from(event.target.files || []);
event.target.value = ''; // чтобы можно было выбрать тот же файл повторно
for (const file of files) {
const tempId = 'tmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
uploadJobs.set(tempId, { file });
invoiceAttachments.push({ tempId, name: file.name, size: file.size, type: file.type, uploading: true, progress: 0, stage: 'wait' });
uploadQueue.push(tempId);
}
renderReportAttachments();
pumpUploads();
}

function pumpUploads() {
while (uploadsRunning < UPLOAD_CONCURRENCY && uploadQueue.length) {
const tempId = uploadQueue.shift();
if (!uploadJobs.has(tempId)) continue; // отменён, пока ждал
uploadsRunning++;
uploadReportFile(tempId).finally(() => { uploadsRunning--; pumpUploads(); });
}
}

function findAttachment(tempId) {
return invoiceAttachments.find(a => a.tempId === tempId);
}

function setAttachmentState(tempId, patch) {
const att = findAttachment(tempId);
if (!att) return;
Object.assign(att, patch);
// перерисовываем только полоску, если меняется лишь процент — без мигания списка
if (Object.keys(patch).length === 1 && 'progress' in patch) {
const bar = document.querySelector(`[data-upload="${tempId}"] .upload-bar i`);
const pct = document.querySelector(`[data-upload="${tempId}"] .upload-pct`);
if (bar) bar.style.width = Math.round(patch.progress * 100) + '%';
if (pct) pct.textContent = Math.round(patch.progress * 100) + '%';
if (bar) return;
}
renderReportAttachments();
}

// Сжатие на некоторых телефонах может зависнуть — ждём не больше 15 с,
// потом отправляем оригинал.
function compressImageWithTimeout(file, ms = 15000) {
return Promise.race([
compressImageIfNeeded(file),
new Promise(resolve => setTimeout(() => resolve(file), ms)),
]);
}

async function compressImageIfNeeded(file) {
// Сжимаем только настоящие фото (не скриншоты/gif — они и так лёгкие).
// Реальные фото с камеры телефона часто весят несколько МБ, из-за чего
// на медленном или нестабильном мобильном интернете загрузка просто
// обрывается ("нет соединения"), в отличие от лёгких скриншотов.
if (!file.type || !file.type.startsWith('image/') || file.type === 'image/gif' || file.size < 800 * 1024) {
return file;
}
try {
const bitmap = await createImageBitmap(file);
const maxDim = 1600;
let width = bitmap.width;
let height = bitmap.height;
if (Math.max(width, height) > maxDim) {
const scale = maxDim / Math.max(width, height);
width = Math.round(width * scale);
height = Math.round(height * scale);
}
const canvas = document.createElement('canvas');
canvas.width = width;
canvas.height = height;
const ctx = canvas.getContext('2d');
ctx.drawImage(bitmap, 0, 0, width, height);
const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
if (!blob || blob.size >= file.size) return file; // сжатие не помогло — грузим оригинал
const newName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
return new File([blob], newName, { type: 'image/jpeg' });
} catch (e) {
console.error('Не удалось сжать изображение, загружаю как есть:', e);
return file;
}
}

// Отправка через XMLHttpRequest — у него есть ход загрузки (для шкалы) и
// отмена. Если 60 с не уходит ни байта (или сервер молчит 90 с после
// отправки) — считаем, что загрузка зависла, и обрываем её.
function uploadFileToServer(file, onProgress, job) {
return new Promise((resolve, reject) => {
const xhr = new XMLHttpRequest();
if (job) job.xhr = xhr;
let stallTimer = null;
let reason = 'stall';
const arm = (ms) => { clearTimeout(stallTimer); stallTimer = setTimeout(() => { reason = 'stall'; xhr.abort(); }, ms); };
xhr.open('POST', `${WORKER_URL}/upload`);
xhr.setRequestHeader('Authorization', 'Bearer ' + authToken);
xhr.upload.onprogress = (e) => {
if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
arm(60000);
};
xhr.upload.onload = () => { if (onProgress) onProgress(1); arm(90000); };
xhr.onload = () => {
clearTimeout(stallTimer);
let result = null;
try { result = JSON.parse(xhr.responseText); } catch (e) { /* пусто */ }
resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, result });
};
xhr.onerror = () => { clearTimeout(stallTimer); reject(new Error('network')); };
xhr.onabort = () => { clearTimeout(stallTimer); reject(new Error(job && job.cancelled ? 'cancelled' : reason)); };
const formData = new FormData();
formData.append('file', file);
arm(60000);
xhr.send(formData);
});
}

async function uploadReportFile(tempId) {
const job = uploadJobs.get(tempId);
if (!job) return;
job.cancelled = false;
setAttachmentState(tempId, { uploading: true, failed: false, error: '', progress: 0, stage: 'compress' });
const file = await compressImageWithTimeout(job.file);
if (job.cancelled || !uploadJobs.has(tempId)) return;
setAttachmentState(tempId, { stage: 'send', size: file.size });
const maxAttempts = 2;
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
try {
const { ok, status, result } = await uploadFileToServer(file, (p) => setAttachmentState(tempId, { progress: p }), job);
if (!ok) {
// Ошибка от сервера (размер, тип файла, вход) — повтор не поможет сам, но кнопка «Повторить» есть.
if (status >= 500 && attempt < maxAttempts) { await new Promise(r => setTimeout(r, 1000)); continue; }
setAttachmentState(tempId, { uploading: false, failed: true, error: (result && result.error) || ('ошибка ' + status) });
return;
}
const idx = invoiceAttachments.findIndex(a => a.tempId === tempId);
if (idx !== -1) {
invoiceAttachments[idx] = { url: result.url, publicId: result.publicId, resourceType: result.resourceType, name: result.name, size: result.size, type: result.type };
}
uploadJobs.delete(tempId);
renderReportAttachments();
saveDraftNow && saveDraftNow();
return;
} catch (e) {
if (e.message === 'cancelled' || !uploadJobs.has(tempId)) return;
console.error(`Ошибка загрузки файла (попытка ${attempt}/${maxAttempts}):`, e);
if (attempt === maxAttempts) {
setAttachmentState(tempId, { uploading: false, failed: true, error: e.message === 'stall' ? 'загрузка зависла' : 'нет связи' });
return;
}
setAttachmentState(tempId, { progress: 0 });
await new Promise(r => setTimeout(r, 1000));
}
}
}

function retryReportUpload(tempId) {
if (!uploadJobs.has(tempId)) return;
setAttachmentState(tempId, { uploading: true, failed: false, error: '', progress: 0, stage: 'wait' });
uploadQueue.push(tempId);
pumpUploads();
}

function cancelReportUpload(tempId) {
const job = uploadJobs.get(tempId);
if (job) {
job.cancelled = true;
if (job.xhr) { try { job.xhr.abort(); } catch (e) {} }
uploadJobs.delete(tempId);
}
const idx = invoiceAttachments.findIndex(a => a.tempId === tempId);
if (idx !== -1) invoiceAttachments.splice(idx, 1);
renderReportAttachments();
}

async function removeReportAttachment(idx) {
const att = invoiceAttachments[idx];
if (!att) return;
invoiceAttachments.splice(idx, 1);
renderReportAttachments();
if (att.publicId) {
try {
await fetch(`${WORKER_URL}/file?publicId=${encodeURIComponent(att.publicId)}&resourceType=${encodeURIComponent(att.resourceType || 'image')}`, {
method: 'DELETE',
headers: { 'Authorization': 'Bearer ' + authToken }
});
} catch (e) {
console.error('Не удалось удалить файл из хранилища:', e);
}
}
}

function renderReportAttachments() {
updateCalcDetailsSummary();
const container = document.getElementById('reportAttachmentsList');
if (!container) return;
container.innerHTML = invoiceAttachments.map((att, idx) => {
const isImage = att.type && att.type.startsWith('image/');
const sizeKb = att.size ? Math.round(att.size / 1024) : 0;
const thumb = isImage && att.url
? `<img src="${att.url}" class="attachment-thumb" alt="">`
: `<span class="attachment-thumb" style="display:flex; align-items:center; justify-content:center; font-size:16px;">📄</span>`;
if (att.tempId) {
// Файл ещё не загружен: ход загрузки, ошибка и кнопки «Повторить» / «Отмена»
const pct = Math.round((att.progress || 0) * 100);
const stage = att.failed ? `<span class="upload-err">Не загрузилось: ${escapeHtml(att.error || 'ошибка')}</span>`
: att.stage === 'wait' ? 'в очереди…'
: att.stage === 'compress' ? 'сжатие…'
: `<span class="upload-pct">${pct}%</span>`;
const retryable = att.failed && uploadJobs.has(att.tempId);
return `
<div class="attachment-chip attachment-pending${att.failed ? ' attachment-failed' : ''}" data-upload="${att.tempId}">
${thumb}
<span class="attachment-name">${escapeHtml(att.name)}${sizeKb ? ` (${sizeKb} КБ)` : ''}<br><small>${stage}</small>
${!att.failed ? `<span class="upload-bar"><i style="width:${att.stage === 'send' ? pct : 0}%"></i></span>` : ''}</span>
${retryable ? `<button type="button" class="btn-retry-upload" onclick="retryReportUpload('${att.tempId}')" title="Повторить">↻</button>` : ''}
<button type="button" class="btn-delete-item" onclick="cancelReportUpload('${att.tempId}')" title="${att.failed ? 'Убрать' : 'Отменить загрузку'}">✕</button>
</div>
`;
}
return `
<div class="attachment-chip">
${thumb}
<span class="attachment-name">${escapeHtml(att.name)}${sizeKb ? ` (${sizeKb} КБ)` : ''}</span>
<button type="button" class="btn-delete-item" onclick="removeReportAttachment(${idx})">✕</button>
</div>
`;
}).join('');
}

function renderAttachmentsHtml(attachments) {
if (!Array.isArray(attachments) || attachments.length === 0) return '';
const chips = attachments.map(att => {
const isImage = att.type && att.type.startsWith('image/');
const downloadBtn = `<button type="button" class="attachment-download-btn" data-url="${escapeHtml(att.url)}" data-name="${escapeHtml(att.name)}" onclick="downloadAttachment(this)" title="Скачать">⬇️</button>`;
if (isImage) {
return `<div class="attachment-chip-wrap"><a href="${att.url}" target="_blank" rel="noopener" class="attachment-link"><img src="${att.url}" class="attachment-thumb" alt="${escapeHtml(att.name)}" title="${escapeHtml(att.name)}"></a>${downloadBtn}</div>`;
}
return `<div class="attachment-chip-wrap"><a href="${att.url}" target="_blank" rel="noopener" class="attachment-link" style="display:flex; align-items:center; gap:4px; background:#eef1f4; border:1px solid #dfe3e8; border-radius:8px; padding:4px 8px; font-size:11px; color:#33404f;">${escapeHtml(att.name)}</a>${downloadBtn}</div>`;
}).join('');
return `<div style="display:flex; flex-wrap:wrap; gap:6px; margin: 6px 0;">${chips}</div>`;
}

async function downloadAttachment(btn) {
const url = btn.dataset.url;
const name = btn.dataset.name || 'file';
if (!url) return;
const originalHtml = btn.innerHTML;
btn.disabled = true;
btn.innerHTML = '⏳';
try {
const res = await fetch(url);
if (!res.ok) throw new Error('HTTP ' + res.status);
const blob = await res.blob();
const link = document.createElement('a');
link.href = URL.createObjectURL(blob);
link.download = name;
document.body.appendChild(link);
link.click();
document.body.removeChild(link);
URL.revokeObjectURL(link.href);
} catch (e) {
console.error('Не удалось скачать файл:', e);
alert('Не удалось скачать файл — можно открыть его по ссылке и сохранить вручную.');
} finally {
btn.disabled = false;
btn.innerHTML = originalHtml;
}
}

/* ===================== ЧЕРНОВИК СЧЁТА ===================== */
// Собранный в калькуляторе счёт сохраняется на телефоне автоматически.
// Если приложение закрылось, телефон выгрузил его из памяти или сайт
// обновился — при следующем открытии предлагается продолжить.
// Черновик свой у каждого пользователя и режима; при редактировании
// счёта из истории черновик не пишется (там исходник уже сохранён).
let draftReady = false;      // запись разрешена (после проверки при входе)
let draftOfferPending = false;
let draftTimer = null;
let lastSavedDraftJson = null; // состояние, совпадающее с только что сохранённым счётом

function draftKey() {
return 'calcDraft:' + (currentUser || '') + ':' + (isCompanyMode() ? 'company' : 'employee');
}

function collectDraftState() {
const select = document.getElementById('invoiceObjectSelect');
const objectId = select && select.value !== '__new__' ? select.value : '';
return {
cart: invoiceCart,
docType: selectedDocType,
objectId,
client: (document.getElementById('clientName').value || '').trim(),
address: (document.getElementById('objectAddress').value || '').trim(),
note: (document.getElementById('invoiceNote').value || '').trim(),
attachments: invoiceAttachments.filter(a => a.url), // незагруженные в черновик не попадают
roomSel: [...selectedRoomIds],
discount: invoiceDiscount
};
}

function isDraftEmpty(st) {
return !st.cart.length && !st.client && !st.address && !st.note && !st.attachments.length;
}

function readDraft() {
try {
const raw = localStorage.getItem(draftKey());
const d = raw ? JSON.parse(raw) : null;
return d && Array.isArray(d.cart) ? d : null;
} catch (e) {
return null;
}
}

function scheduleDraftSave() {
clearTimeout(draftTimer);
draftTimer = setTimeout(saveDraftNow, 400);
}

function saveDraftNow() {
clearTimeout(draftTimer);
if (!currentUser || isCurrentClient() || editingRecordId) return;
const st = collectDraftState();
// Пока висит предложение продолжить старый черновик, пустой калькулятор
// его не стирает. Если же человек начал новый счёт, не нажав ни одну из
// кнопок, — значит, старый не нужен: убираем предложение.
if (draftOfferPending) {
if (isDraftEmpty(st)) return;
hideDraftOffer();
}
if (!draftReady) return;
try {
const json = JSON.stringify(st);
if (isDraftEmpty(st) || json === lastSavedDraftJson) {
localStorage.removeItem(draftKey());
} else {
localStorage.setItem(draftKey(), JSON.stringify({ ...st, savedAt: Date.now() }));
}
} catch (e) {
// память браузера переполнена или недоступна — черновик просто не сохранится
}
}

// Вызывается после входа: если есть черновик и калькулятор пуст — предлагаем продолжить
function offerDraftRestore() {
draftReady = true;
const d = readDraft();
const st = collectDraftState();
if (!d || !isDraftEmpty(st) || isCurrentClient()) {
hideDraftOffer();
return;
}
const total = docTotals(d.cart, d.discount).total;
const obj = d.objectId ? (cloudData.objects || []).find(o => o.id === d.objectId) : null;
const when = d.savedAt ? new Date(d.savedAt) : null;
const whenText = when
? (when.toDateString() === new Date().toDateString()
? 'сегодня в ' + when.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
: when.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
: '';
const parts = [];
if (obj) parts.push(obj.name); else if (d.client) parts.push(d.client);
if (d.cart.length) parts.push(`${d.cart.length} ${pluralRu(d.cart.length, 'позиция', 'позиции', 'позиций')} · ${total.toLocaleString('ru-RU')} ₽`);
if (whenText) parts.push(whenText);
document.getElementById('draftOfferInfo').textContent = parts.join(' · ');
document.getElementById('draftOffer').classList.add('show');
draftOfferPending = true;
}

function hideDraftOffer() {
draftOfferPending = false;
const el = document.getElementById('draftOffer');
if (el) el.classList.remove('show');
}

function restoreDraft() {
if (editingRecordId) {
alert('Сначала сохраните или отмените редактирование текущего счёта.');
return;
}
const d = readDraft();
hideDraftOffer();
if (!d) return;
setDocType(d.docType === 'estimate' ? 'estimate' : 'invoice');
const select = document.getElementById('invoiceObjectSelect');
if (select) select.value = d.objectId && [...select.options].some(o => o.value === d.objectId) ? d.objectId : '';
['clientName', 'objectAddress', 'invoiceNote'].forEach((id, i) => {
const el = document.getElementById(id);
el.value = [d.client, d.address, d.note][i] || '';
el.dataset.autofilled = '';
});
invoiceCart = d.cart;
if (migrateLegacyRooms(d.rooms, invoiceCart, d.objectId)) saveCloudData();
selectedRoomIds = new Set(Array.isArray(d.roomSel) ? d.roomSel : []);
// В старых черновиках могли остаться «вечно загружающиеся» файлы — убираем их.
invoiceAttachments = Array.isArray(d.attachments) ? d.attachments.filter(a => a && a.url) : [];
invoiceDiscount = d.discount && Number(d.discount.value) > 0 ? d.discount : null;
syncDiscountUI();
renderReportAttachments();
renderServices();
renderInvoice();
saveDraftNow();
showAddToast('Черновик восстановлен');
}

function discardDraft() {
hideDraftOffer();
try { localStorage.removeItem(draftKey()); } catch (e) { /* пусто */ }
}

// Отмечаем, что текущее состояние калькулятора уже сохранено в истории —
// черновик для него больше не нужен (пока что-то не изменится).
function markDraftSaved() {
lastSavedDraftJson = JSON.stringify(collectDraftState());
saveDraftNow();
}

document.addEventListener('visibilitychange', () => {
if (document.visibilityState === 'hidden') saveDraftNow();
});
window.addEventListener('pagehide', () => saveDraftNow());

// Короткая строка под заголовком «Заказчик, адрес, пояснение, фото»,
// чтобы видеть заполненное, не раскрывая блок.
function updateCalcDetailsSummary() {
scheduleDraftSave();
const el = document.getElementById('calcDetailsSummary');
if (!el) return;
const client = (document.getElementById('clientName').value || '').trim();
const address = (document.getElementById('objectAddress').value || '').trim();
const note = (document.getElementById('invoiceNote').value || '').trim();
const files = typeof invoiceAttachments !== 'undefined' && Array.isArray(invoiceAttachments) ? invoiceAttachments.length : 0;
const parts = [client ? '' + client : 'Заказчик не указан'];
if (address) parts.push('' + address);
if (note) parts.push('есть пояснение');
if (files) parts.push('' + files);
el.textContent = parts.join('  ·  ');
}

function updateCalcBarTotal() {
document.body.classList.toggle('calc-has-items', typeof invoiceCart !== 'undefined' && invoiceCart.length > 0);
const src = document.getElementById('totalSum');
const dst = document.getElementById('calcBarTotal');
if (src && dst) dst.textContent = src.textContent + ' ₽';
const label = document.getElementById('calcBarLabel');
if (label) label.textContent = (typeof selectedDocType !== 'undefined' && selectedDocType === 'estimate') ? 'Итого по расчёту' : 'Итого';
}

// Итог в нижней полосе повторяет итог предпросмотра — следим за ним,
// чтобы не трогать все места, где он пересчитывается.
document.addEventListener('DOMContentLoaded', () => {
const src = document.getElementById('totalSum');
if (src) new MutationObserver(updateCalcBarTotal).observe(src, { childList: true, characterData: true, subtree: true });
updateCalcBarTotal();
updateCalcDetailsSummary();
});

/* ---------- скидка ---------- */
// Сумма скидки в рублях: процент от суммы позиций или рубли, не больше самой суммы
function discountOf(d, subtotal) {
const v = d ? Number(d.value) : 0;
if (!(v > 0) || !(subtotal > 0)) return 0;
const rub = d.kind === 'pct' ? subtotal * Math.min(100, v) / 100 : Math.min(subtotal, v);
return Math.round(rub * 100) / 100;
}
function discountLabel(d) {
return d && d.kind === 'pct' ? `Скидка ${String(Number(d.value)).replace('.', ',')}%` : 'Скидка';
}
// Итоги документа: сумма позиций, скидка и итог к оплате
function docTotals(items, d) {
const subtotal = Math.round((items || []).reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.price) || 0), 0) * 100) / 100;
const discount = discountOf(d, subtotal);
return { subtotal, discount, total: Math.round((subtotal - discount) * 100) / 100 };
}
function rubFmt(n) { return Number(n || 0).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽'; }

function setInvoiceDiscount() {
const v = Number(String(document.getElementById('discountValue').value || '').replace(',', '.'));
const kind = document.getElementById('discountRubBtn').classList.contains('active') ? 'rub' : 'pct';
invoiceDiscount = v > 0 ? { kind, value: kind === 'pct' ? Math.min(100, v) : v } : null;
renderInvoiceTotal();
scheduleDraftSave();
}
function setDiscountKind(kind) {
document.getElementById('discountPctBtn').classList.toggle('active', kind === 'pct');
document.getElementById('discountRubBtn').classList.toggle('active', kind === 'rub');
setInvoiceDiscount();
}
// Поля скидки по invoiceDiscount — после восстановления черновика, правки или очистки счёта
function syncDiscountUI() {
const input = document.getElementById('discountValue');
if (!input) return;
input.value = invoiceDiscount ? String(invoiceDiscount.value) : '';
const rubKind = !!(invoiceDiscount && invoiceDiscount.kind === 'rub');
document.getElementById('discountPctBtn').classList.toggle('active', !rubKind);
document.getElementById('discountRubBtn').classList.toggle('active', rubKind);
renderInvoiceTotal();
}
function renderInvoiceTotal() {
const t = docTotals(invoiceCart, invoiceDiscount);
const el = document.getElementById('totalSum');
if (el) el.textContent = t.total.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const info = document.getElementById('discountSum');
if (info) info.textContent = t.discount > 0 ? `−${rubFmt(t.discount)} · без скидки ${rubFmt(t.subtotal)}` : '';
}

function updateInvoiceInfo() {
updateCalcDetailsSummary();
const info = document.getElementById('invoiceInfo');
if (!info) return;
const client = document.getElementById('clientName').value.trim();
const address = document.getElementById('objectAddress').value.trim();
const note = document.getElementById('invoiceNote').value.trim();
let html = '';
if (client) html += `<b>Заказчик:</b> ${escapeHtml(client)}<br>`;
if (address) html += `<b>Адрес:</b> ${escapeHtml(address)}<br>`;
if (note) html += `<b>Пояснение:</b> ${escapeHtml(note)}`;
info.innerHTML = html;
}

function renderInvoice() {
if (typeof renderRooms === 'function') renderRooms();
const container = document.getElementById('invoiceItems');
if (!container) return;
container.innerHTML = '';
let total = 0;
updateInvoiceInfo();
if (invoiceCart.length === 0) {
container.innerHTML = '<div style="color:#8d97a5; font-size: 12px; text-align:center; padding: 10px 0;">Счёт пока пуст</div>';
renderInvoiceTotal();
return;
}
invoiceCart.forEach((item, idx) => {
const sum = item.qty * item.price;
total += sum;
const unitOptions = DEFAULT_UNITS.includes(item.unit) ? DEFAULT_UNITS : [item.unit, ...DEFAULT_UNITS];
container.innerHTML += `
<div class="invoice-item" style="flex-direction:column; align-items:stretch; gap:6px;">
<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
<input type="text" value="${escapeHtml(item.name)}" oninput="updateInvoiceItemField(${idx}, 'name', this.value)" style="flex:1; min-width:0; border:1px solid #dfe3e8; border-radius:7px; padding:6px 8px; font-size:13px; font-weight:600;">
<button type="button" class="btn-delete-item" onclick="removeFromInvoice(${idx})">✕</button>
</div>
<div style="display:flex; gap:6px; align-items:center;">
<input type="number" min="0" step="any" value="${item.qty}" oninput="updateInvoiceItemField(${idx}, 'qty', this.value)" style="width:70px; border:1px solid #dfe3e8; border-radius:7px; padding:6px 8px; font-size:13px;" title="Объём/количество">
<button type="button" class="mp-mini" style="width:34px; min-height:32px; font-size:14px;" onclick="openMeasure({ kind: 'cart', idx: ${idx} })" aria-label="Посчитать замером"><svg class="ic"><use href="#i-ruler"/></svg></button>
<select onchange="updateInvoiceItemField(${idx}, 'unit', this.value)" style="border:1px solid #dfe3e8; border-radius:7px; padding:6px 4px; font-size:13px; background:#fff;">
${unitOptions.map(u => `<option value="${u}" ${u === item.unit ? 'selected' : ''}>${u}</option>`).join('')}
</select>
<input type="number" min="0" value="${item.price}" oninput="updateInvoiceItemField(${idx}, 'price', this.value)" style="width:80px; border:1px solid #dfe3e8; border-radius:7px; padding:6px 8px; font-size:13px;" title="Цена за единицу, ₽">
<span style="margin-left:auto; font-weight:700; white-space:nowrap;">${sum.toLocaleString('ru-RU')} ₽</span>
</div>
${roomsBreakdownText(item)
? `<div class="rooms-breakdown">${escapeHtml(roomsBreakdownText(item))}</div>`
: (item.location ? `<div style="font-size:11px; color:#3a4350;">${escapeHtml(item.location)}</div>` : '')}
${measureNoteHtml(item)}
</div>
`;
});
renderInvoiceTotal();
}

function updateInvoiceItemField(idx, field, value) {
const item = invoiceCart[idx];
if (!item) return;
if (field === 'qty' && item.measure && Math.abs(Number(value) - Number(item.measure.value)) >= 0.0005) delete item.measure;
// Количество поправили вручную — больше не пересчитываем его по замеру помещения
if (field === 'qty' && item.surface && item.surface !== 'manual') {
item.surface = 'manual';
delete item.rooms; // разбивка больше не сходится с общим количеством
}
setTimeout(() => { if (typeof renderRooms === 'function') renderRooms(); }, 0);
scheduleDraftSave();
if (field === 'qty' || field === 'price') {
item[field] = Number(value) || 0;
} else {
item[field] = value;
}
// Сумму по позиции и итог пересчитываем сразу, без полной перерисовки
// полей ввода — иначе курсор/фокус будет сбрасываться при каждой цифре.
const container = document.getElementById('invoiceItems');
if (container) {
renderInvoiceTotal();
const row = container.children[idx];
if (row) {
const sumEl = row.querySelector('span[style*="margin-left:auto"]');
if (sumEl) sumEl.textContent = (item.qty * item.price).toLocaleString('ru-RU') + ' ₽';
}
}
}

async function sendPDF() {
if (invoiceCart.length === 0) {
alert("Добавьте услуги в счёт!");
return;
}
const client = document.getElementById('clientName').value.trim();
const address = document.getElementById('objectAddress').value.trim();
const note = document.getElementById('invoiceNote').value.trim();
const dateStr = new Date().toLocaleDateString('ru-RU');
const items = [...invoiceCart];
const docType = selectedDocType;
const discount = invoiceDiscount;
const saved = await saveInvoiceToHistory(true);
if (!saved) return;
await generateAndSharePDF({ client, address, note, dateStr, items, docType, discount });
}

async function downloadInvoicePDF() {
if (invoiceCart.length === 0) {
alert("Добавьте услуги в счёт!");
return;
}
const client = document.getElementById('clientName').value.trim();
const address = document.getElementById('objectAddress').value.trim();
const note = document.getElementById('invoiceNote').value.trim();
const dateStr = new Date().toLocaleDateString('ru-RU');
const items = [...invoiceCart];
const docType = selectedDocType;
const discount = invoiceDiscount;
const saved = await saveInvoiceToHistory(true);
if (!saved) return;
await downloadPDF({ client, address, note, dateStr, items, docType, discount });
}

async function toggleShareLink(id) {
if (!isCurrentAdmin()) return;
const rec = (cloudData.history || []).find(r => String(r.id) === String(id));
if (!rec) return;
rec.shareDisabled = !rec.shareDisabled;
await saveCloudData();
renderHistory();
if (currentObjectId) renderObjectDetail();
}

function getInvoiceShareUrl(id) {
const base = window.location.href.replace(/calc\.html.*$/, '');
return `${base}view.html?id=${encodeURIComponent(id)}`;
}

// Страница заказчика — так, как он её увидит по ссылке
function openClientView(id) {
const url = getInvoiceShareUrl(id);
const w = window.open(url, '_blank');
if (!w) location.href = url;
}

// Текст для заказчика: приветствие, что это за документ, сумма и ссылка
function clientMessageText(rec) {
const isEstimate = rec.docType === 'estimate';
const money = Number(rec.total || 0).toLocaleString('ru-RU') + ' ₽';
const lines = [rec.client ? `Здравствуйте, ${rec.client}!` : 'Здравствуйте!'];
lines.push(`${isEstimate ? 'Предварительный расчёт' : 'Счёт'}${rec.address ? ` по адресу ${rec.address}` : ''} на ${money}:`);
lines.push(getInvoiceShareUrl(rec.id));
const signature = (cloudData.self && (cloudData.self.companyName || '').trim()) || '';
if (signature) lines.push(signature);
return lines.join('\n');
}

// «Отправить заказчику»: WhatsApp, Telegram, другое приложение или копия
function shareInvoiceLink(id) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(id)) || { id };
const url = getInvoiceShareUrl(id);
const text = clientMessageText(rec);
const copy = async (value, done, ask) => {
try { await navigator.clipboard.writeText(value); showAddToast(done); }
catch (e) { prompt(ask, value); }
};
const items = [
{ icon: '💬', label: 'WhatsApp', onClick: () => window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener') },
{ icon: '📤', label: 'Telegram', onClick: () => window.open('https://t.me/share/url?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text.replace(url, '').replace(/\n+/g, '\n').trim()), '_blank', 'noopener') },
];
if (navigator.share) items.push({ icon: '📤', label: 'Другое приложение…', onClick: () => navigator.share({ text }).catch(() => {}) });
items.push({ icon: '📋', label: 'Скопировать сообщение', onClick: () => copy(text, 'Сообщение скопировано', 'Скопируйте сообщение:') });
items.push({ icon: '🔗', label: 'Скопировать только ссылку', onClick: () => copy(url, 'Ссылка скопирована', 'Скопируйте ссылку:') });
openSheet(`Отправить заказчику${rec.client ? ' · ' + rec.client : ''}`, items);
}

async function sendHistoryRecordPDF(id) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(id));
if (!rec) return;
const dateStr = (rec.date || '').split(',')[0] || new Date().toLocaleDateString('ru-RU');
await generateAndSharePDF({ client: rec.client, address: rec.address, note: rec.note, dateStr, items: rec.items || [], docType: rec.docType, discount: rec.discount });
}

async function downloadHistoryRecordPDF(id) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(id));
if (!rec) return;
const dateStr = (rec.date || '').split(',')[0] || new Date().toLocaleDateString('ru-RU');
await downloadPDF({ client: rec.client, address: rec.address, note: rec.note, dateStr, items: rec.items || [], docType: rec.docType, discount: rec.discount });
}

function triggerFileDownload(blob, fileName) {
const link = document.createElement('a');
link.href = URL.createObjectURL(blob);
link.download = fileName;
document.body.appendChild(link);
link.click();
document.body.removeChild(link);
URL.revokeObjectURL(link.href);
}

async function buildInvoicePDFBlob({ client, address, note, dateStr, items, docType, discount }) {
const isEstimate = docType === 'estimate';
let rows = '';
let total = 0;
items.forEach(item => {
const sum = item.qty * item.price;
total += sum;
rows += `
<tr>
<td style="border: 1px solid #cfd5dd; padding: 8px;">${escapeHtml(item.name)}${roomsBreakdownText(item) ? `<br><span style="font-size:10px; color:#3a4350;">${escapeHtml(roomsBreakdownText(item))}</span>` : (item.location ? `<br><span style="font-size:10px; color:#3a4350;">${escapeHtml(item.location)}</span>` : '')}</td>
<td style="border: 1px solid #cfd5dd; padding: 8px; text-align: center;">${item.qty}</td>
<td style="border: 1px solid #cfd5dd; padding: 8px; text-align: center;">${escapeHtml(item.unit)}</td>
<td style="border: 1px solid #cfd5dd; padding: 8px; text-align: right;">${item.price.toLocaleString('ru-RU')} ₽</td>
<td style="border: 1px solid #cfd5dd; padding: 8px; text-align: right;">${sum.toLocaleString('ru-RU')} ₽</td>
</tr>`;
});
const printContainer = document.createElement('div');
printContainer.style.position = 'absolute';
printContainer.style.top = (window.scrollY || document.documentElement.scrollTop || 0) + 'px';
printContainer.style.left = '0';
printContainer.style.width = '750px';
printContainer.style.background = '#ffffff';
printContainer.style.color = '#1d2733';
printContainer.style.padding = '30px';
printContainer.style.boxSizing = 'border-box';
printContainer.style.zIndex = '999999';
printContainer.style.fontFamily = 'Arial, sans-serif';
printContainer.innerHTML = `
<h2 style="color: #14181f; border-bottom: 2px solid #14181f; padding-bottom: 8px; margin-top:0; font-size: 22px;">${isEstimate ? 'ПРЕДВАРИТЕЛЬНЫЙ РАСЧЁТ' : 'СЧЕТ НА ОПЛАТУ УСЛУГ'}</h2>
${(cloudData.self && cloudData.self.companyName) ? `<p style="margin: 0 0 10px; font-size: 15px; font-weight:700; color:#1d2733;">${escapeHtml(cloudData.self.companyName)}</p>` : ''}
${isEstimate ? '<p style="margin: 0 0 6px; font-size: 12px; color: #8a5a14; background:#fbf7ec; border:1px solid #ecd9a6; border-radius:6px; padding:6px 10px; display:inline-block;">Это предварительный расчёт, не счёт на оплату. Итоговая сумма может измениться.</p>' : ''}
<p style="margin: 6px 0; font-size: 14px;"><b>Дата:</b> ${dateStr}</p>
${client ? `<p style="margin: 6px 0; font-size: 14px;"><b>Заказчик:</b> ${escapeHtml(client)}</p>` : ''}
${address ? `<p style="margin: 6px 0; font-size: 14px;"><b>Адрес объекта:</b> ${escapeHtml(address)}</p>` : ''}
${note ? `<p style="margin: 6px 0; font-size: 14px; white-space: pre-line;"><b>Пояснение:</b> ${escapeHtml(note)}</p>` : ''}
<table style="width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 13px;">
<thead>
<tr style="background-color: #f4f6f8;">
<th style="border: 1px solid #cfd5dd; padding: 10px; text-align: left;">Наименование</th>
<th style="border: 1px solid #cfd5dd; padding: 10px; text-align: center;">Кол-во</th>
<th style="border: 1px solid #cfd5dd; padding: 10px; text-align: center;">Ед.</th>
<th style="border: 1px solid #cfd5dd; padding: 10px; text-align: right;">Цена</th>
<th style="border: 1px solid #cfd5dd; padding: 10px; text-align: right;">Сумма</th>
</tr>
</thead>
<tbody>${rows}</tbody>
</table>
${discountOf(discount, total) > 0 ? `<p style="text-align: right; margin: 16px 0 0; font-size: 14px; color: #33404f;">Сумма: ${rubFmt(total)}</p>
<p style="text-align: right; margin: 4px 0 0; font-size: 14px; color: #c2361f;">${escapeHtml(discountLabel(discount))}: −${rubFmt(discountOf(discount, total))}</p>` : ''}
<h3 style="text-align: right; margin-top: ${discountOf(discount, total) > 0 ? 8 : 20}px; font-size: 18px; color: #000;">${isEstimate ? 'ИТОГО ПО РАСЧЁТУ' : 'ИТОГО К ОПЛАТЕ'}: ${rubFmt(docTotals(items, discount).total)}</h3>
${(cloudData.self && cloudData.self.invoiceNote) ? `
<div style="margin-top: 25px; padding: 12px; background: #f4f6f8; border-left: 4px solid #14181f; border-radius: 4px; font-size: 11px; color: #485566; line-height: 1.5;">
<b>Примечание:</b><br>
${escapeHtml(cloudData.self.invoiceNote)}
</div>
` : ''}
`;
document.body.appendChild(printContainer);
await new Promise(r => setTimeout(r, 150));
try {
const canvas = await html2canvas(printContainer, { scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false, windowWidth: 750 });
const { jsPDF } = window.jspdf;
const pdf = new jsPDF('p', 'mm', 'a4');
const pdfWidth = pdf.internal.pageSize.getWidth();
const pdfHeight = pdf.internal.pageSize.getHeight();
const imgWidth = pdfWidth;
const imgHeight = (canvas.height * pdfWidth) / canvas.width;
let heightLeft = imgHeight;
let position = 0;
pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, position, imgWidth, imgHeight);
heightLeft -= pdfHeight;
while (heightLeft > 0) {
position = heightLeft - imgHeight;
pdf.addPage();
pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, position, imgWidth, imgHeight);
heightLeft -= pdfHeight;
}
const pdfBlob = pdf.output('blob');
const fileName = `${isEstimate ? 'Raschet' : 'Schet'}_${client || 'zakazchik'}.pdf`;
return { pdfBlob, fileName };
} finally {
if (printContainer.parentNode) document.body.removeChild(printContainer);
}
}

async function generateAndSharePDF(data) {
try {
const { pdfBlob, fileName } = await buildInvoicePDFBlob(data);
const file = new File([pdfBlob], fileName, { type: 'application/pdf' });
const isEstimate = data.docType === 'estimate';
if (navigator.canShare && navigator.canShare({ files: [file] })) {
await navigator.share({ title: isEstimate ? 'Предварительный расчёт' : 'Счет на оплату', text: `${isEstimate ? 'Предварительный расчёт для' : 'Счет на оплату услуг для'} ${data.client || 'заказчика'}`, files: [file] });
} else {
triggerFileDownload(pdfBlob, fileName);
}
} catch (err) {
console.error("Ошибка при создании PDF:", err);
alert("Ошибка при сборке PDF: " + err.message);
}
}

async function downloadPDF(data) {
try {
const { pdfBlob, fileName } = await buildInvoicePDFBlob(data);
triggerFileDownload(pdfBlob, fileName);
} catch (err) {
console.error("Ошибка при создании PDF:", err);
alert("Ошибка при сборке PDF: " + err.message);
}
}

// ==================== ОПЛАТЫ ПО СЧЕТАМ ====================

function getPaymentsSum(rec) {
return (rec.payments || []).reduce((sum, p) => sum + Number(p.amount || 0), 0);
}

function getBalanceInfo(rec) {
const total = Number(rec.total || 0);
const paid = getPaymentsSum(rec);
const balance = total - paid;
let status = 'paid';
if (balance > 0) status = 'owes';
else if (balance < 0) status = 'over';
return { total, paid, balance: Math.abs(balance), status };
}

let payModalRecordId = null;

function openPaymentModal(recordId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(recordId));
if (!rec) return;
payModalRecordId = recordId;
const info = getBalanceInfo(rec);
document.getElementById('payModalSub').innerHTML =
`Счёт: <b>${escapeHtml(rec.client)}</b> — ${rec.total.toLocaleString('ru-RU')} ₽. `+
(info.status === 'owes' ? `Осталось оплатить: <b style="color:#c2361f;">${info.balance.toLocaleString('ru-RU')} ₽</b>`
: info.status === 'over' ? `Уже переплачено на <b style="color:#14181f;">${info.balance.toLocaleString('ru-RU')} ₽</b>`
: `<b style="color:#1d7a4c;">Полностью оплачен</b>`);
document.getElementById('payAmount').value = info.status === 'owes' ? info.balance : '';
document.getElementById('payMethod').value = 'Наличные';
document.getElementById('payDate').value = new Date().toISOString().slice(0, 10);
document.getElementById('payNote').value = '';
document.getElementById('payModalOverlay').classList.add('show');
}

function closePaymentModal() {
document.getElementById('payModalOverlay').classList.remove('show');
payModalRecordId = null;
}

async function confirmAddPayment() {
if (!payModalRecordId) return;
const rec = (cloudData.history || []).find(r => String(r.id) === String(payModalRecordId));
if (!rec) return;
const amount = Number(document.getElementById('payAmount').value);
if (!amount || amount <= 0) {
alert('Укажите сумму оплаты больше нуля.');
return;
}
const method = document.getElementById('payMethod').value;
const dateInput = document.getElementById('payDate').value;
const note = document.getElementById('payNote').value.trim();
const dateStr = dateInput ? new Date(dateInput + 'T12:00:00').toLocaleDateString('ru-RU') : new Date().toLocaleDateString('ru-RU');

const payment = {
id: 'pay_' + Date.now() + '_' + Math.random().toString(36).substr(2, 8),
amount,
method,
note,
date: dateStr,
author: currentUser || 'admin'
};
if (!rec.payments) rec.payments = [];
rec.payments.push(payment);
await saveCloudData();

closePaymentModal();
renderHistory();
if (currentObjectId) renderObjectDetail();

// Отправка чека обязательна — сразу после сохранения открываем шаринг PDF.
await sendPaymentReceipt(rec, payment);
}

async function buildReceiptPDFBlob({ client, address, invoiceDate, payment, totalPaidSoFar, invoiceTotal, balanceInfo }) {
const printContainer = document.createElement('div');
printContainer.style.position = 'absolute';
printContainer.style.top = (window.scrollY || document.documentElement.scrollTop || 0) + 'px';
printContainer.style.left = '0';
printContainer.style.width = '650px';
printContainer.style.background = '#ffffff';
printContainer.style.color = '#1d2733';
printContainer.style.padding = '30px';
printContainer.style.boxSizing = 'border-box';
printContainer.style.zIndex = '999999';
printContainer.style.fontFamily = 'Arial, sans-serif';

const statusLine = balanceInfo.status === 'owes'
? `<p style="margin:6px 0; font-size:14px; color:#c2361f;"><b>Остаток к оплате:</b> ${balanceInfo.balance.toLocaleString('ru-RU')} ₽</p>`
: balanceInfo.status === 'over'
? `<p style="margin:6px 0; font-size:14px; color:#14181f;"><b>Переплата:</b> ${balanceInfo.balance.toLocaleString('ru-RU')} ₽</p>`
: `<p style="margin:6px 0; font-size:14px; color:#1d7a4c;"><b>Счёт оплачен полностью</b></p>`;

printContainer.innerHTML = `
<h2 style="color:#1d7a4c; border-bottom:2px solid #1d7a4c; padding-bottom:8px; margin-top:0; font-size:22px;">ЧЕК ОБ ОПЛАТЕ</h2>
${(cloudData.self && cloudData.self.companyName) ? `<p style="margin: 0 0 10px; font-size: 15px; font-weight:700; color:#1d2733;">${escapeHtml(cloudData.self.companyName)}</p>` : ''}
<p style="margin:6px 0; font-size:14px;"><b>Дата оплаты:</b> ${payment.date}</p>
${client ? `<p style="margin:6px 0; font-size:14px;"><b>Заказчик:</b> ${escapeHtml(client)}</p>` : ''}
${address ? `<p style="margin:6px 0; font-size:14px;"><b>Адрес объекта:</b> ${escapeHtml(address)}</p>` : ''}
<p style="margin:6px 0; font-size:14px;"><b>Счёт от:</b> ${invoiceDate} на сумму ${invoiceTotal.toLocaleString('ru-RU')} ₽</p>
<p style="margin:6px 0; font-size:14px;"><b>Способ оплаты:</b> ${escapeHtml(payment.method)}</p>
${payment.note ? `<p style="margin:6px 0; font-size:14px;"><b>Примечание:</b> ${escapeHtml(payment.note)}</p>` : ''}
<div style="margin-top:16px; padding:14px; background:#eef6f1; border:1px solid #cfe8da; border-radius:8px;">
<div style="font-size:13px; color:#1f5c3d;">Оплачено этим платежом</div>
<div style="font-size:24px; font-weight:700; color:#1d7a4c;">${payment.amount.toLocaleString('ru-RU')} ₽</div>
</div>
<div style="margin-top:14px; padding:12px; background:#f4f6f8; border-radius:8px; font-size:13px; color:#485566;">
<div>Оплачено всего по счёту: <b>${totalPaidSoFar.toLocaleString('ru-RU')} ₽</b> из ${invoiceTotal.toLocaleString('ru-RU')} ₽</div>
${statusLine}
</div>
<p style="margin-top:20px; font-size:11px; color:#8d97a5;">Документ сформирован автоматически как подтверждение оплаты.</p>
`;
document.body.appendChild(printContainer);
await new Promise(r => setTimeout(r, 150));
try {
const canvas = await html2canvas(printContainer, { scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false, windowWidth: 650 });
const { jsPDF } = window.jspdf;
const pdf = new jsPDF('p', 'mm', 'a4');
const pdfWidth = pdf.internal.pageSize.getWidth();
const imgWidth = pdfWidth;
const imgHeight = (canvas.height * pdfWidth) / canvas.width;
pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, imgWidth, imgHeight);
const pdfBlob = pdf.output('blob');
const fileName = `Chek_${client || 'zakazchik'}_${payment.date.replace(/\./g, '-')}.pdf`;
return { pdfBlob, fileName };
} finally {
if (printContainer.parentNode) document.body.removeChild(printContainer);
}
}

async function sendPaymentReceipt(rec, payment) {
const dateStr = (rec.date || '').split(',')[0] || new Date().toLocaleDateString('ru-RU');
const balanceInfo = getBalanceInfo(rec);
try {
const { pdfBlob, fileName } = await buildReceiptPDFBlob({
client: rec.client, address: rec.address, invoiceDate: dateStr,
payment, totalPaidSoFar: getPaymentsSum(rec), invoiceTotal: Number(rec.total || 0), balanceInfo
});
const file = new File([pdfBlob], fileName, { type: 'application/pdf' });
if (navigator.canShare && navigator.canShare({ files: [file] })) {
await navigator.share({ title: 'Чек об оплате', text: `Чек об оплате ${payment.amount.toLocaleString('ru-RU')} ₽ для ${rec.client || 'заказчика'}`, files: [file] });
} else {
triggerFileDownload(pdfBlob, fileName);
showAddToast('Чек скачан — отправьте его заказчику');
}
} catch (err) {
console.error('Ошибка при создании чека:', err);
alert('Оплата сохранена, но не удалось создать PDF чека: ' + err.message);
}
}

async function resendPaymentReceipt(recordId, paymentId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(recordId));
if (!rec) return;
const payment = (rec.payments || []).find(p => String(p.id) === String(paymentId));
if (!payment) return;
await sendPaymentReceipt(rec, payment);
}

async function deletePayment(recordId, paymentId) {
if (!confirm('Удалить эту запись об оплате?')) return;
const rec = (cloudData.history || []).find(r => String(r.id) === String(recordId));
if (!rec) return;
rec.payments = (rec.payments || []).filter(p => String(p.id) !== String(paymentId));
await saveCloudData();
renderHistory();
if (currentObjectId) renderObjectDetail();
}

async function saveInvoiceToHistory(silent = false) {
if (invoiceCart.length === 0) {
if (!silent) alert("Счет пуст!");
return false;
}
const objSelect = document.getElementById('invoiceObjectSelect');
const objectId = objSelect ? objSelect.value : '';
if (!objectId || objectId === '__new__') {
alert('Выберите объект для счёта или создайте новый!');
if (objSelect) objSelect.focus();
return false;
}
const client = document.getElementById('clientName').value.trim() || "Без имени";
const address = document.getElementById('objectAddress').value.trim() || "Без адреса";
const note = document.getElementById('invoiceNote').value.trim();
const totals = docTotals(invoiceCart, invoiceDiscount);
const total = totals.total;
const discount = totals.discount > 0 ? { ...invoiceDiscount } : null;
if (invoiceAttachments.some(a => a.uploading)) {
alert('Дождитесь окончания загрузки файлов отчёта (или отмените зависший — крестик рядом с ним).');
return false;
}
const failedFiles = invoiceAttachments.filter(a => a.tempId && a.failed);
if (failedFiles.length && !confirm(`Не загрузились файлы: ${failedFiles.map(a => a.name).join(', ')}. Сохранить без них?`)) return false;
const attachments = invoiceAttachments.filter(a => a.url).map(a => ({ url: a.url, publicId: a.publicId, resourceType: a.resourceType, name: a.name, size: a.size, type: a.type }));

if (editingRecordId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(editingRecordId));
if (rec) {
rec.client = client;
rec.address = address;
rec.note = note;
rec.objectId = objectId;
rec.items = [...invoiceCart];
rec.total = total;
if (discount) { rec.discount = discount; rec.subtotal = totals.subtotal; } else { delete rec.discount; delete rec.subtotal; }
rec.attachments = attachments;
rec.date = new Date().toLocaleString('ru-RU');
// Тип документа (счёт / предв. расчёт) при редактировании не меняется —
// это фиксируется один раз при создании, чтобы случайно не "превратить"
// сохранённый счёт в расчёт или наоборот.
await saveCloudData();
if (!silent) alert("Изменения сохранены!");
finishEditRecord();
return true;
}
editingRecordId = null;
}

const uniqueId = 'inv_' + Date.now() + '_' + (window.crypto && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).substr(2, 10));
const newRecord = {
id: uniqueId,
author: currentUser || "admin",
date: new Date().toLocaleString('ru-RU'),
client,
address,
note,
total,
objectId,
docType: selectedDocType,
items: [...invoiceCart],
...(discount ? { discount, subtotal: totals.subtotal } : {}),
attachments
};
if (!cloudData.history) cloudData.history = [];
cloudData.history.unshift(newRecord);
const savedOk = await saveCloudData();
if (savedOk) markDraftSaved();
if (!silent) alert(selectedDocType === 'estimate' ? "Расчёт сохранён!" : "Счет сохранен в историю!");
renderHistory();
return true;
}

// Дата без секунд: «02.10.2026, 15:30:13» → «02.10.2026, 15:30»
function formatRecordDate(date) {
return String(date || '').replace(/(\d{1,2}:\d{2}):\d{2}/, '$1');
}

function renderHistoryCardHtml(rec, containerId, opts = {}) {
const items = rec.items || [];
// Строка позиции как в смете: название и сумма в одну строку,
// под ними «количество × цена», помещения и как считали
const qtyFmt = n => Number(n || 0).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
const itemLine = i =>
`<div class="hc-line">
<div class="hc-l-main">
<div class="hc-l-name">${escapeHtml(i.name)}</div>
<div class="hc-l-sub">${qtyFmt(i.qty)} ${escapeHtml(i.unit)} × ${Number(i.price || 0).toLocaleString('ru-RU')} ₽${i.location && !roomsBreakdownText(i) ? ` · ${escapeHtml(i.location)}` : ''}</div>
${roomsBreakdownText(i) ? `<div class="rooms-breakdown">${escapeHtml(roomsBreakdownText(i))}</div>` : ''}
${measureNoteHtml(i)}
</div>
<div class="hc-l-sum">${(i.qty * i.price).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽</div>
</div>`;
const VISIBLE_ITEMS = 3;
const asLines = arr => arr.map(l => `<div>${l}</div>`).join('');
let itemsHtml = asLines(items.slice(0, VISIBLE_ITEMS).map(itemLine));
const grouped = items.some(i => i.roomId);
if (grouped) {
// Счёт по помещениям: каждое помещение свёрнуто со своей суммой
const groups = [];
items.forEach(i => {
const key = i.roomId ? i.location || 'Помещение' : '';
let g = groups.find(x => x.key === key);
if (!g) { g = { key, items: [] }; groups.push(g); }
g.items.push(i);
});
const lineNoLoc = i => itemLine({ ...i, location: '' });
itemsHtml = groups.map(g => {
const sum = g.items.reduce((a, i) => a + i.qty * i.price, 0);
const title = g.key ? `${escapeHtml(g.key)}` : 'Прочие работы';
return `<details class="hc-room"><summary>${title} · ${g.items.length} ${pluralRu(g.items.length, 'работа', 'работы', 'работ')} · ${sum.toLocaleString('ru-RU')} ₽</summary><div>${asLines(g.items.map(g.key ? lineNoLoc : itemLine))}</div></details>`;
}).join('');
} else if (items.length > VISIBLE_ITEMS) {
const rest = items.length - VISIBLE_ITEMS;
itemsHtml += `<details><summary>Ещё ${rest} ${pluralRu(rest, 'позиция', 'позиции', 'позиций')}</summary>${asLines(items.slice(VISIBLE_ITEMS).map(itemLine))}</details>`;
}
const masterName = rec.author || rec.master || rec.user || 'Мастер';
const recordId = rec.id || ('legacy_' + Math.random());
const isEstimate = rec.docType === 'estimate';
const title = opts.objName || rec.client || (isEstimate ? 'Расчёт' : 'Счёт');
const showClient = opts.showClientAddress && rec.client && rec.client !== title;
const showAddress = opts.showClientAddress && rec.address && rec.address.trim() && rec.address !== 'Без адреса';
const canShare = rec.id && !rec.shareDisabled;
return `
<div class="history-card" id="historyCard_${recordId}">
<div class="hc-top">
<div class="hc-title">
<div class="hc-name">${escapeHtml(title)}${isEstimate ? '<span class="hc-badge" style="background:#f6efd6; color:#85600f;">Расчёт</span>' : ''}${rec.shareDisabled ? '<span class="hc-badge" style="background:#f6dfd8; color:#c2361f;">ссылка выкл.</span>' : ''}</div>
<div class="hc-date">${escapeHtml(formatRecordDate(rec.date))}</div>
</div>
<div class="hc-amount">${Number(rec.total || 0).toLocaleString('ru-RU')} ₽</div>
</div>
${showClient ? `<div class="hc-meta"><span class="meta-k">Заказчик</span> ${escapeHtml(rec.client)}</div>` : ''}
${showAddress ? `<div class="hc-meta"><span class="meta-k">Адрес</span> ${escapeHtml(rec.address)}</div>` : ''}
${isCurrentAdmin() ? `<div class="hc-meta"><span class="meta-k">Мастер</span> ${escapeHtml(masterName)}</div>` : ''}
${rec.note ? `<div class="hc-meta"><span class="meta-k">Пояснение</span> ${escapeHtml(rec.note)}</div>` : ''}
${renderAttachmentsHtml(rec.attachments)}
<div class="hc-items">${itemsHtml ? `<div class="hc-th"><span>Работа</span><span>Сумма</span></div>${itemsHtml}` : '<span style="color:#8d97a5;">Нет позиций</span>'}${rec.discount && discountOf(rec.discount, docTotals(items).subtotal) > 0 ? `<div class="hc-discount"><span>${escapeHtml(discountLabel(rec.discount))}</span><span>−${rubFmt(discountOf(rec.discount, docTotals(items).subtotal))}</span></div>` : ''}</div>
${!isEstimate ? renderPaymentSectionHtml(rec, recordId) : ''}
<div class="hc-actions">
<button type="button" class="hc-btn hc-btn-primary" onclick="sendHistoryRecordPDF('${recordId}')"><svg class="ic"><use href="#i-send"/></svg> Отправить PDF</button>
${canShare ? `<button type="button" class="hc-btn" onclick="openClientView('${recordId}')" aria-label="Посмотреть, как увидит заказчик" title="Как видит заказчик"><svg class="ic"><use href="#i-eye"/></svg></button><button type="button" class="hc-btn" onclick="shareInvoiceLink('${recordId}')" aria-label="Отправить заказчику" title="Отправить заказчику"><svg class="ic"><use href="#i-chat"/></svg></button>` : ''}
<button type="button" class="hc-btn hc-btn-more" onclick="openRecordActions('${recordId}', '${containerId}')" aria-label="Другие действия">⋯</button>
</div>
</div>
`;
}

function pluralRu(n, one, few, many) {
const m10 = n % 10, m100 = n % 100;
if (m10 === 1 && m100 !== 11) return one;
if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
return many;
}

/* ---------- Нижняя шторка с действиями ---------- */
// Значки в шторке действий — строгие линейные вместо эмодзи
const SHEET_ICONS = { '⬇️': 'download', '👁': 'eye', '🔗': 'link', '🔒': 'lock', '🔓': 'unlock', '✏️': 'edit', '🗑️': 'trash', '🗑': 'trash',
'📤': 'send', '🧹': 'clear', '💬': 'chat', '📋': 'copy', '📏': 'ruler', '➕': 'plus' };
function sheetIconHtml(icon) {
const id = SHEET_ICONS[icon];
return id ? `<svg class="ic"><use href="#i-${id}"/></svg>` : '';
}
let sheetActions = [];

function openSheet(title, items) {
sheetActions = items.map(i => i && i.onClick);
document.getElementById('sheetTitle').textContent = title || '';
document.getElementById('sheetItems').innerHTML = items.map((item, idx) => {
if (!item) return '<div class="sheet-sep"></div>';
return `<button type="button" class="sheet-item${item.danger ? ' sheet-item-danger' : ''}" onclick="runSheetAction(${idx})"><span class="sheet-item-icon" aria-hidden="true">${sheetIconHtml(item.icon)}</span>${escapeHtml(item.label)}</button>`;
}).join('');
document.getElementById('sheet').classList.add('open');
document.getElementById('sheetOverlay').classList.add('open');
document.body.classList.add('sheet-open');
}

function closeSheet() {
document.getElementById('sheet').classList.remove('open');
document.getElementById('sheetOverlay').classList.remove('open');
document.body.classList.remove('sheet-open');
}

function runSheetAction(idx) {
const fn = sheetActions[idx];
closeSheet();
if (typeof fn === 'function') fn();
}

document.addEventListener('keydown', (e) => {
if (e.key !== 'Escape') return;
const sheetOpen = document.getElementById('sheet').classList.contains('open');
const pickerOpen = document.getElementById('workPicker').classList.contains('open');
if (sheetOpen) closeSheet();
else if (pickerOpen) closeWorkPicker();
else if (typeof closeMeasure === 'function') closeMeasure();
});

function openRecordActions(recordId, containerId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(recordId));
const isEstimate = rec && rec.docType === 'estimate';
const items = [
{ icon: '⬇️', label: 'Скачать PDF', onClick: () => downloadHistoryRecordPDF(recordId) },
];
if (rec && rec.id && !rec.shareDisabled) {
items.push({ icon: '👁', label: 'Посмотреть, как увидит заказчик', onClick: () => openClientView(recordId) });
items.push({ icon: '💬', label: 'Отправить заказчику (WhatsApp, Telegram…)', onClick: () => shareInvoiceLink(recordId) });
}
if (rec && rec.id && isCurrentAdmin()) {
items.push(rec.shareDisabled
? { icon: '🔓', label: 'Включить ссылку', onClick: () => toggleShareLink(recordId) }
: { icon: '🔒', label: 'Отключить ссылку', onClick: () => toggleShareLink(recordId) });
}
if (!isCurrentClient()) {
items.push({ icon: '✏️', label: 'Редактировать', onClick: () => startEditRecord(recordId, containerId) });
items.push(null);
items.push({ icon: '🗑️', label: isEstimate ? 'Удалить расчёт' : 'Удалить счёт', danger: true, onClick: () => deleteHistoryRecord(recordId) });
}
const title = rec ? `${isEstimate ? 'Расчёт' : 'Счёт'} от ${formatRecordDate(rec.date)} · ${Number(rec.total || 0).toLocaleString('ru-RU')} ₽` : '';
openSheet(title, items);
}

/* ---------- Напоминание об оплате ---------- */
function buildReminderText(rec) {
const info = getBalanceInfo(rec);
const obj = rec.objectId ? (cloudData.objects || []).find(o => o.id === rec.objectId) : null;
const money = n => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
const date = formatRecordDate(rec.date).split(',')[0];
const lines = [];
lines.push(rec.client ? `Здравствуйте, ${rec.client}!` : 'Здравствуйте!');
lines.push(`Напоминаю об оплате${obj ? ` по объекту «${obj.name}»` : ''}: счёт от ${date} на ${money(info.total)}.`);
if (info.paid > 0) lines.push(`Оплачено ${money(info.paid)}, осталось ${money(info.balance)}.`);
else lines.push(`К оплате ${money(info.balance)}.`);
if (rec.id && !rec.shareDisabled) lines.push(`Счёт: ${getInvoiceShareUrl(rec.id)}`);
lines.push('Спасибо!');
const signature = (cloudData.self && (cloudData.self.companyName || '').trim()) || '';
if (signature) lines.push(signature);
return lines.join('\n');
}

function openReminderActions(recordId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(recordId));
if (!rec) return;
const text = buildReminderText(rec);
const items = [
{ icon: '💬', label: 'Отправить в WhatsApp', onClick: () => window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener') },
];
if (navigator.share) {
items.push({ icon: '📤', label: 'Другое приложение…', onClick: () => navigator.share({ text }).catch(() => {}) });
}
items.push({ icon: '📋', label: 'Скопировать текст', onClick: async () => {
try {
await navigator.clipboard.writeText(text);
showAddToast('Текст скопирован');
} catch (e) {
prompt('Скопируйте текст напоминания:', text);
}
} });
openSheet(`Напоминание об оплате · осталось ${getBalanceInfo(rec).balance.toLocaleString('ru-RU')} ₽`, items);
}

function openObjectActions(id) {
const obj = (cloudData.objects || []).find(o => o.id === id);
const pinned = pinnedObjectIds().has(String(id));
const obj0 = (cloudData.objects || []).find(o => o.id === id);
const items = obj0 && obj0.archived
? [{ icon: '♻️', label: 'Вернуть из архива', onClick: () => setObjectArchived(id, false) }]
: [{ icon: '📌', label: pinned ? 'Открепить' : 'Закрепить сверху', onClick: () => toggleObjectPin(id) },
{ icon: '🗄', label: 'В архив', onClick: () => setObjectArchived(id, true) }];
if (isCurrentAdmin() && !isCompanyMode()) {
items.push({ icon: '📦', label: 'Перенести в компанию мастера…', onClick: () => setTimeout(() => chooseMoveTarget(id), 0) });
}
items.push({ icon: '🗑️', label: 'Удалить объект', danger: true, onClick: () => deleteObject(id) });
openSheet(obj ? obj.name : 'Объект', items);
}

// Админ переносит объект (вместе со счетами и расчётами) в «свою компанию» мастера.
function chooseMoveTarget(id) {
const masters = (cloudData.users || []).filter(u => u.role !== 'admin' && u.role !== 'client' && u.login !== currentUser);
if (!masters.length) { alert('Нет мастеров, которым можно перенести объект.'); return; }
openSheet('В чью компанию перенести?', masters.map(u => ({ icon: '👤', label: u.login + (u.companyName ? ' · ' + u.companyName : ''), onClick: () => moveObjectTo(id, u.login) })));
}

async function moveObjectTo(id, login) {
const obj = (cloudData.objects || []).find(o => o.id === id);
const docs = (cloudData.history || []).filter(r => r && r.objectId === id).length;
if (!confirm(`Перенести «${obj ? obj.name : id}» и документы (${docs}) в компанию ${login}? Из общего списка объект пропадёт.`)) return;
try {
const res = await fetch(`${WORKER_URL}/move-object`, {
method: 'POST',
headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken },
body: JSON.stringify({ objectId: id, toLogin: login })
});
const result = await res.json().catch(() => null);
if (!res.ok) { alert((result && result.error) || ('Не удалось перенести (ошибка ' + res.status + ')')); return; }
await loadCloudData();
refreshViewsAfterReload();
showAddToast('Перенесено в компанию ' + login);
} catch (e) {
alert('Ошибка сети — объект не перенесён.');
}
}

function openCalcActions() {
openSheet(selectedDocType === 'estimate' ? 'Расчёт' : 'Счёт', [
{ icon: '📤', label: 'Отправить PDF', onClick: () => sendPDF() },
{ icon: '⬇️', label: 'Скачать PDF', onClick: () => downloadInvoicePDF() },
null,
{ icon: '🧹', label: 'Очистить всё', danger: true, onClick: () => {
if (confirm('Очистить счёт? Все позиции и заполненные поля будут сброшены.')) resetAll();
} },
]);
}

function renderPaymentSectionHtml(rec, recordId) {
const info = getBalanceInfo(rec);
const balanceClass = info.status === 'owes' ? 'pay-balance-owes' : info.status === 'over' ? 'pay-balance-over' : 'pay-balance-paid';
const balanceLabel = info.status === 'owes' ? `Должен: ${info.balance.toLocaleString('ru-RU')} ₽`
: info.status === 'over' ? `Переплата: ${info.balance.toLocaleString('ru-RU')} ₽`
: 'Оплачено полностью ✓';
const payments = rec.payments || [];
const paymentsHtml = payments.length === 0 ? '' : payments.map(p => `
<div class="pay-history-item">
<span>${p.date} — ${Number(p.amount).toLocaleString('ru-RU')} ₽ <span style="color:#8d97a5;">(${escapeHtml(p.method)})</span></span>
<span style="display:flex; gap:6px;">
<button type="button" onclick="resendPaymentReceipt('${recordId}', '${p.id}')" title="Отправить чек ещё раз" aria-label="Отправить чек ещё раз" style="border:none; background:none; cursor:pointer; color:#5d6878; padding:2px;"><svg class="ic" style="width:16px;height:16px;"><use href="#i-send"/></svg></button>
${!isCurrentClient() ? `<button type="button" onclick="deletePayment('${recordId}', '${p.id}')" title="Удалить" style="border:none; background:none; cursor:pointer; font-size:13px; color:#c2361f;">✕</button>` : ''}
</span>
</div>
`).join('');
const paidPart = info.total > 0 ? Math.min(100, Math.max(0, (info.paid / info.total) * 100)) : 0;
const tapeHtml = info.total > 0 ? `<div class="tape" role="img" aria-label="Оплачено ${Math.round(paidPart)}%"><i style="width:${paidPart}%"></i></div>
<div class="tape-l"><span>оплачено ${info.paid.toLocaleString('ru-RU')} ₽</span>${info.status === 'owes' ? `<span class="due">остаток ${info.balance.toLocaleString('ru-RU')} ₽</span>` : info.status === 'over' ? `<span>переплата ${info.balance.toLocaleString('ru-RU')} ₽</span>` : '<span class="ok">оплачено полностью</span>'}</div>` : '';
return `${tapeHtml}
<div class="pay-balance-line ${balanceClass}"${tapeHtml ? ' style="justify-content:flex-end; padding-top:6px;"' : ''}>
${tapeHtml ? '' : `<span>${balanceLabel}</span>`}
${!isCurrentClient() ? `<span style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
${info.status === 'owes' && rec.id ? `<button type="button" class="btn-delete-item" style="background:#fff; border:1px solid currentColor;" onclick="openReminderActions('${recordId}')">Напомнить</button>` : ''}
<button type="button" class="btn-delete-item" style="background:#fff; border:1px solid currentColor;" onclick="openPaymentModal('${recordId}')">Оплата</button>
</span>` : ''}
</div>
${paymentsHtml}
`;
}

let historyFilter = 'all';

function setHistoryFilter(filter) {
historyFilter = filter;
document.querySelectorAll('.chips .chip').forEach(c => c.classList.toggle('active', c.dataset.filter === filter));
renderHistory();
}

function renderHistory() {
const list = document.getElementById('historyList');
if (!list) return;
setDimLabel('dimHistory', new Date().toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', ''));
let records = cloudData.history || [];
if (!isCurrentAdmin()) {
records = records.filter(r => (r.author || r.master || r.user) === currentUser);
}
// Общая сводка — всегда по всем счетам, независимо от фильтра
renderOverallPayStats(records.filter(r => r.docType !== 'estimate'));
const countEl = document.getElementById('historyCount');
if (records.length === 0) {
list.innerHTML = '<div style="text-align:center; color:#8d97a5; padding: 20px 0; font-size:13px;">Здесь появятся сохранённые счета и расчёты</div>';
if (countEl) countEl.textContent = '';
return;
}
const objName = rec => {
const obj = rec.objectId ? (cloudData.objects || []).find(o => o.id === rec.objectId) : null;
return obj ? obj.name : null;
};
const searchEl = document.getElementById('historySearch');
const query = (searchEl ? searchEl.value : '').trim().toLowerCase();
const filtered = records.filter(rec => {
const isEstimate = rec.docType === 'estimate';
if (historyFilter === 'estimate' && !isEstimate) return false;
if (historyFilter === 'owes' && (isEstimate || getBalanceInfo(rec).status !== 'owes')) return false;
if (historyFilter === 'paid' && (isEstimate || getBalanceInfo(rec).status === 'owes')) return false;
if (!query) return true;
const haystack = [rec.client, rec.address, rec.note, objName(rec), rec.author, rec.master, rec.date,
...(rec.items || []).map(i => i.name)].filter(Boolean).join(' ').toLowerCase();
return haystack.includes(query);
});
if (countEl) {
countEl.textContent = (query || historyFilter !== 'all')
? `Найдено: ${filtered.length} из ${records.length}`
: '';
}
if (filtered.length === 0) {
list.innerHTML = '<div style="text-align:center; color:#8d97a5; padding: 20px 0; font-size:13px;">Ничего не найдено — измените поиск или фильтр</div>';
return;
}
list.innerHTML = filtered.map(rec =>
renderHistoryCardHtml(rec, 'historyList', { objName: objName(rec), showClientAddress: true })
).join('');
}

function renderOverallPayStats(invoiceRecords) {
const box = document.getElementById('overallPayStats');
if (!box) return;
if (invoiceRecords.length === 0) { box.innerHTML = ''; return; }
const totalInvoiced = invoiceRecords.reduce((sum, r) => sum + Number(r.total || 0), 0);
const totalPaid = invoiceRecords.reduce((sum, r) => sum + getPaymentsSum(r), 0);
let owed = 0, overpaid = 0;
invoiceRecords.forEach(r => {
const info = getBalanceInfo(r);
if (info.status === 'owes') owed += info.balance;
if (info.status === 'over') overpaid += info.balance;
});
const rub = n => n.toLocaleString('ru-RU') + ' ₽';
const cells = [
`<div>Выставлено<b>${rub(totalInvoiced)}</b></div>`,
`<div>Оплачено<b>${rub(totalPaid)}</b></div>`,
owed > 0 ? `<div class="due">Должны<b>${rub(owed)}</b></div>` : '',
overpaid > 0 ? `<div>Переплата<b>${rub(overpaid)}</b></div>` : '',
].filter(Boolean);
box.innerHTML = `<div class="stamp" style="--cols:${cells.length}">${cells.join('')}</div>`;
}

async function deleteHistoryRecord(id) {
if (!confirm("Удалить этот счёт из истории?")) return;
const rec = (cloudData.history || []).find(r => String(r.id) === String(id));
cloudData.history = (cloudData.history || []).filter(r => String(r.id) !== String(id));
await saveCloudData();
renderHistory();
if (currentObjectId) renderObjectDetail();
if (rec && Array.isArray(rec.attachments)) {
rec.attachments.forEach(att => {
if (!att.publicId) return;
fetch(`${WORKER_URL}/file?publicId=${encodeURIComponent(att.publicId)}&resourceType=${encodeURIComponent(att.resourceType || 'image')}`, {
method: 'DELETE',
headers: { 'Authorization': 'Bearer ' + authToken }
}).catch(e => console.error('Не удалось удалить файл отчёта из хранилища:', e));
});
}
}

function renderProfile() {
const self = cloudData.self || { login: currentUser, email: '', companyName: '', publicPriceEnabled: false };
document.getElementById('profLogin').value = self.login || currentUser;
document.getElementById('profEmail').value = self.email || '';
document.getElementById('profCompanyName').value = self.companyName || '';
document.getElementById('profInvoiceNote').value = self.invoiceNote || '';
document.getElementById('profPlanHints').value = self.planHints || '';
document.getElementById('profPass').value = '';
document.getElementById('profPaidBox').innerHTML = paidProfileHtml();
// файл прайса: у «своей компании» — её прайс, у админа в обычном режиме — общий
const canPriceFile = isCompanyMode() || isCurrentAdmin();
document.getElementById('priceBackupBox').style.display = canPriceFile ? 'block' : 'none';
document.getElementById('publicPriceBox').style.display = isCompanyMode() ? 'block' : 'none';
document.getElementById('priceFileTitle').style.marginTop = isCompanyMode() ? '18px' : '0';
document.getElementById('priceFileTitle').textContent = isCompanyMode() ? 'Прайс-лист в файле' : 'Общий прайс-лист в файле';
document.getElementById('priceFileNote').textContent = isCompanyMode()
? 'Прайс «своей компании» хранится у вас в облаке. Файл — это копия на всякий случай и способ перенести прайс на другой телефон.'
: 'Основной прайс сайта, который видят все. Из файла можно вернуть старую версию или перенести прайс с другого устройства.';
document.getElementById('sharePriceFileBtn').style.display = canShareFiles() ? 'inline-flex' : 'none';
document.getElementById('publicPriceToggle').checked = !!self.publicPriceEnabled;
updatePublicPriceLinkBox();
if (typeof renderApiKeys === 'function') renderApiKeys();
}

async function updateProfile() {
const newL = document.getElementById('profLogin').value.trim();
const newEmail = document.getElementById('profEmail').value.trim();
const newCompanyName = document.getElementById('profCompanyName').value.trim();
const newInvoiceNote = document.getElementById('profInvoiceNote').value.trim();
const newPlanHints = document.getElementById('profPlanHints').value.trim();
const newP = document.getElementById('profPass').value.trim();
if (!newL) {
alert('Заполните логин!');
return;
}
try {
const res = await fetch(`${WORKER_URL}/appdata`, {
method: "PUT",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
body: JSON.stringify({ baseRev: cloudRev ?? undefined, self: { login: newL, email: newEmail, companyName: newCompanyName, invoiceNote: newInvoiceNote, planHints: newPlanHints, password: newP || undefined } })
});
const result = await res.json();
if (!res.ok) {
alert(result.error || 'Не удалось сохранить профиль');
return;
}
applySelfResult(result);
document.getElementById('profPass').value = '';
alert('Данные профиля обновлены!');
} catch (e) {
alert('Ошибка сети — не удалось сохранить профиль');
}
}

// Ответ сервера на сохранение своего профиля: новые данные, версия и токен
function applySelfResult(result) {
cloudData.self = { ...(cloudData.self || {}), ...result.self };
if (typeof result.rev === 'number') cloudRev = result.rev;
if (result.token) authToken = result.token;
currentUser = result.self.login;
localStorage.setItem('authToken', authToken);
localStorage.setItem('currentUser', currentUser);
if (isCurrentAdmin()) localStorage.setItem('isAdminAuthorized', 'true');
document.getElementById('userBadge').textContent = currentUser + (isCompanyMode() ? ' · своя компания' : '');
}

// Только правила распознавания плана — из окна распознавания («Запомнить как правило»)
async function savePlanHints(text) {
try {
const res = await fetch(`${WORKER_URL}/appdata`, {
method: "PUT",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
body: JSON.stringify({ baseRev: cloudRev ?? undefined, self: { planHints: text } })
});
const result = await res.json().catch(() => null);
if (!res.ok || !result || !result.self) { alert((result && result.error) || 'Не удалось сохранить правило'); return false; }
applySelfResult(result);
return true;
} catch (e) {
alert('Ошибка сети — правило не сохранилось');
return false;
}
}

function getPublicPriceLink() {
const base = window.location.origin + window.location.pathname.replace(/calc\.html$/, 'index.html');
return `${base}?company=${encodeURIComponent(currentUser)}`;
}

function updatePublicPriceLinkBox() {
const toggle = document.getElementById('publicPriceToggle');
const enabled = toggle ? toggle.checked : false;
document.getElementById('publicPriceLinkBox').style.display = enabled ? 'block' : 'none';
if (enabled) {
document.getElementById('publicPriceLinkInput').value = getPublicPriceLink();
document.getElementById('sharePublicPriceBtn').style.display = (navigator.share ? 'inline-block' : 'none');
}
}

async function togglePublicPrice() {
const enabled = document.getElementById('publicPriceToggle').checked;
updatePublicPriceLinkBox();
try {
const res = await fetch(`${WORKER_URL}/appdata`, {
method: "PUT",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + authToken },
body: JSON.stringify({ baseRev: cloudRev ?? undefined, self: { login: currentUser, publicPriceEnabled: enabled } })
});
const result = await res.json();
if (!res.ok) {
alert(result.error || 'Не удалось сохранить настройку');
document.getElementById('publicPriceToggle').checked = !enabled;
updatePublicPriceLinkBox();
return;
}
cloudData.self = result.self;
if (typeof result.rev === 'number') cloudRev = result.rev;
} catch (e) {
alert('Ошибка сети — не удалось сохранить настройку');
document.getElementById('publicPriceToggle').checked = !enabled;
updatePublicPriceLinkBox();
}
}

function copyPublicPriceLink() {
const link = getPublicPriceLink();
if (navigator.clipboard && navigator.clipboard.writeText) {
navigator.clipboard.writeText(link).then(() => alert('Ссылка скопирована!'));
} else {
const input = document.getElementById('publicPriceLinkInput');
input.select();
document.execCommand('copy');
alert('Ссылка скопирована!');
}
}

function sharePublicPriceLink() {
const link = getPublicPriceLink();
const title = (cloudData.self && cloudData.self.companyName) ? cloudData.self.companyName : 'Мой прайс-лист';
if (navigator.share) {
navigator.share({ title, text: 'Прайс-лист на услуги', url: link }).catch(() => {});
}
}

function priceBackupFile() {
const payload = {
type: 'price',
exportedAt: new Date().toISOString(),
login: currentUser,
scope: isCompanyMode() ? 'company' : 'main',
services: cloudData.services || [],
};
const name = `price-${isCompanyMode() ? currentUser : 'main'}-${new Date().toISOString().slice(0, 10)}.json`;
const text = JSON.stringify(payload, null, 2);
return { name, text };
}

function canShareFiles() {
try {
return !!(navigator.canShare && navigator.canShare({ files: [new File(['{}'], 'x.json', { type: 'application/json' })] }));
} catch (e) { return false; }
}

function downloadPriceBackup() {
const { name, text } = priceBackupFile();
const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
const url = URL.createObjectURL(blob);
const a = document.createElement('a');
a.href = url;
a.download = name;
document.body.appendChild(a);
a.click();
document.body.removeChild(a);
setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Отправка файла прайса через меню телефона (Telegram, WhatsApp, почта…)
async function sharePriceBackup() {
const { name, text } = priceBackupFile();
const file = new File([text], name, { type: 'application/json' });
try {
await navigator.share({ files: [file], title: 'Прайс-лист' });
} catch (e) {
if (e && e.name === 'AbortError') return;
downloadPriceBackup();
}
}

// Достаёт список услуг из файла: копия прайса (services) или полная
// резервная копия сайта (record.services — общий прайс).
function servicesFromFile(parsed) {
if (Array.isArray(parsed)) return parsed;
if (parsed && Array.isArray(parsed.services)) return parsed.services;
if (parsed && parsed.record && Array.isArray(parsed.record.services)) return parsed.record.services;
return null;
}

function restorePriceBackup(event) {
const input = event.target;
const file = input.files && input.files[0];
input.value = '';
if (!file) return;
const reader = new FileReader();
reader.onload = async (e) => {
let services;
try {
const raw = String(e.target.result || '').replace(/^\uFEFF/, '');
services = servicesFromFile(JSON.parse(raw));
} catch (err) {
alert('Не удалось прочитать файл — это не файл прайс-листа (нужен .json, скачанный кнопкой «Скачать файл»).');
return;
}
services = Array.isArray(services) ? services.filter(x => x && typeof x === 'object' && typeof x.name === 'string') : null;
if (!services || !services.length) {
alert('В файле не найден прайс-лист.');
return;
}
const cats = services.filter(x => x.isCategory).length;
const items = services.length - cats;
const target = isCompanyMode() ? 'прайс «своей компании»' : 'ОБЩИЙ прайс сайта (его видят все)';
if (!confirm(`В файле — услуг: ${items}, категорий: ${cats}.\n\nЗаменить ${target} на прайс из файла? Текущий прайс будет перезаписан.`)) return;
const before = cloudData.services;
cloudData.services = services;
const ok = await saveCloudData();
if (!ok) {
// не сохранилось — возвращаем как было, чтобы экран не врал
if (cloudData.services === services) cloudData.services = before;
return;
}
renderServices();
alert('Прайс-лист загружен из файла и сохранён в облако.');
};
reader.onerror = () => alert('Не удалось открыть файл.');
reader.readAsText(file, 'utf-8');
}

function renderUsersList() {
const list = document.getElementById('usersListContainer');
if (!list) return;
list.innerHTML = '';
if (!cloudData.users || cloudData.users.length === 0) {
list.innerHTML = '<div style="color:#8d97a5; font-size:13px;">Список пуст</div>';
return;
}
const roleLabels = { admin: 'Админ', master: 'Мастер', client: 'Заказчик' };
const roleBadgeClasses = { admin: 'badge-admin', master: 'badge-master', client: 'badge-client' };
cloudData.users.forEach((u, idx) => {
const isSelf = u.login === currentUser;
const role = u.role === 'admin' ? 'admin' : (u.role === 'client' ? 'client' : 'master');
const badgeClass = roleBadgeClasses[role];
const roleName = roleLabels[role];
list.innerHTML += `
<div class="user-card">
<div style="flex: 1 1 100%; min-width: 0; padding-right: 8px;">
<b>${escapeHtml(u.login)}</b> <span class="badge ${badgeClass}">${roleName}</span><br>
<span style="color:#5d6878; font-size:11px; word-break: break-word; overflow-wrap: anywhere;">${escapeHtml(u.email || 'нет почты')} | Пароль скрыт 🔒</span>
</div>
<div style="display: flex; gap: 4px; flex-shrink: 0; align-items: center; flex-wrap: wrap;">
<button type="button" class="btn btn-warning btn-sm" onclick="resetUserPassword(${idx})">Сброс пароля</button>
${!isSelf ? `
${role === 'master' ? `<select title="Вход" onchange="setUserAccessFor(${idx}, this.value)" style="font-size:12px; padding:6px 8px; border-radius:8px; border:1px solid #cfd5dd; background:#fff;">
<option value="company" ${(u.access || 'both') === 'company' ? 'selected' : ''}>Только своя компания</option>
<option value="both" ${(u.access || 'both') === 'both' ? 'selected' : ''}>В команде + своя компания</option>
<option value="staff" ${(u.access || 'both') === 'staff' ? 'selected' : ''}>Только сотрудник</option>
</select>` : ''}
<select onchange="setUserRole(${idx}, this.value)" style="font-size:12px; padding:6px 8px; border-radius:8px; border:1px solid #cfd5dd; background:#fff;">
<option value="master" ${role === 'master' ? 'selected' : ''}>Мастер</option>
<option value="client" ${role === 'client' ? 'selected' : ''}>Заказчик</option>
<option value="admin" ${role === 'admin' ? 'selected' : ''}>Админ</option>
</select>
<button type="button" class="btn btn-danger btn-sm" onclick="deleteUser(${idx})">Удалить</button>
` : '<span style="font-size:11px; color:#8d97a5; font-weight:600;">Вы</span>'}
</div>
</div>
`;
});
}

async function renderStats() {
const container = document.getElementById('statsListContainer');
if (!container) return;
container.innerHTML = '<div style="color:#8d97a5; font-size:13px;">Загрузка...</div>';
try {
const res = await fetch(`${WORKER_URL}/stats`, {
headers: { "Authorization": "Bearer " + authToken }
});
const result = await res.json();
if (!res.ok) {
container.innerHTML = `<div style="color:#b23a26; font-size:13px;">${escapeHtml(result.error || 'Не удалось загрузить статистику')}</div>`;
return;
}
const stats = result.stats || [];
if (stats.length === 0) {
container.innerHTML = '<div style="color:#8d97a5; font-size:13px;">Пока никто не работал в режиме «своя компания» — статистики нет.</div>';
return;
}
container.innerHTML = stats.map(s => `
<div class="user-card" style="border:1px solid #dfe3e8; border-radius:10px; padding:12px; margin-bottom:8px;">
<div style="font-weight:700; font-size:14px; margin-bottom:8px;">${escapeHtml(s.login)}</div>
<div class="object-stats">
<div class="object-stat-box">Объекты<b>${s.objects}</b></div>
<div class="object-stat-box">Счета<b>${s.invoices}</b></div>
<div class="object-stat-box">Подсчёты<b>${s.estimates}</b></div>
<div class="object-stat-box">Чеки<b>${s.receipts}</b></div>
</div>
</div>
`).join('');
} catch (e) {
container.innerHTML = '<div style="color:#b23a26; font-size:13px;">Ошибка сети — не удалось загрузить статистику</div>';
}
}

async function restoreFromBackup(input) {
const file = input.files && input.files[0];
input.value = '';
if (!file) return;
let backup;
try {
backup = JSON.parse(await file.text());
} catch (e) {
alert('Не удалось прочитать файл — это не резервная копия сайта.');
return;
}
const rec = backup && backup.record;
if (!rec || !Array.isArray(rec.users)) {
alert('Это не резервная копия сайта: в файле нет списка пользователей.');
return;
}
const when = backup.exportedAt ? new Date(backup.exportedAt).toLocaleString('ru-RU') : 'неизвестно';
const companies = rec.companyData && typeof rec.companyData === 'object' ? Object.keys(rec.companyData).length : 0;
const summary =
`Копия от: ${when}\n` +
`Пользователей: ${rec.users.length}\n` +
`Счетов и расчётов: ${Array.isArray(rec.history) ? rec.history.length : 0}\n` +
`Объектов: ${Array.isArray(rec.objects) ? rec.objects.length : 0}\n` +
`Кабинетов «своя компания»: ${companies}`;
if (!confirm(`Восстановить данные из этого файла?\n\n${summary}\n\nВСЕ текущие данные будут заменены. Сначала они скачаются отдельным файлом — на случай, если понадобится вернуть.`)) return;

const btn = document.getElementById('restoreBtn');
const originalText = btn.textContent;
btn.disabled = true;
try {
// 1. Страховка: сохраняем текущие данные
btn.textContent = 'Сохраняю текущие данные...';
const saved = await downloadBackup({ silent: true, prefix: 'before-restore' });
if (!saved && !confirm('Не удалось скачать копию текущих данных. Всё равно восстановить? Текущие данные будут потеряны безвозвратно.')) return;
// 2. Восстановление
btn.textContent = 'Восстанавливаю...';
const res = await fetch(`${WORKER_URL}/restore`, {
method: 'POST',
headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken },
body: JSON.stringify({ record: rec })
});
const result = await res.json().catch(() => null);
if (!res.ok) {
alert((result && result.error) || ('Не удалось восстановить (ошибка ' + res.status + ')'));
return;
}
alert('Данные восстановлены. Если ваш логин в копии другой — войдите заново.');
await loadCloudData();
refreshViewsAfterReload();
renderStats();
} catch (e) {
alert('Ошибка сети — данные не восстановлены.');
} finally {
btn.disabled = false;
btn.textContent = originalText;
}
}

// Откат всей базы на момент в прошлом (Cloudflare хранит историю 30 дней).
async function pitrCall(method, body, query) {
const res = await fetch(`${WORKER_URL}/pitr${query || ''}`, {
method,
headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken },
body: body ? JSON.stringify(body) : undefined
});
const data = await res.json().catch(() => null);
if (!res.ok) throw new Error((data && data.error) || ('ошибка ' + res.status));
return data;
}

async function pitrRollback() {
const input = document.getElementById('pitrAt');
const info = document.getElementById('pitrInfo');
if (!input.value) { alert('Выберите дату и время.'); return; }
const at = new Date(input.value);
if (isNaN(at) || at > new Date()) { alert('Время должно быть в прошлом.'); return; }
try {
const preview = await pitrCall('GET', null, '?at=' + encodeURIComponent(at.toISOString()));
if (!confirm('Откатить ВСЮ базу на ' + at.toLocaleString('ru-RU') + '?\nВсё, что сохранили позже, пропадёт. Вы скачали резервную копию?')) return;
const done = await pitrCall('POST', { bookmark: preview.bookmark, confirm: true });
try { localStorage.setItem('pitrUndo', done.undo); } catch (e) {}
info.textContent = 'Откат выполнен. Код отмены: ' + done.undo;
alert('Откат выполнен. Код отмены записан на странице — сохраните его. Сейчас страница перезагрузится.');
setTimeout(() => location.reload(), 2500);
} catch (e) {
alert('Не получилось: ' + e.message);
}
}

async function pitrUndo() {
let code = '';
try { code = localStorage.getItem('pitrUndo') || ''; } catch (e) {}
code = prompt('Код отмены отката:', code);
if (!code) return;
try {
await pitrCall('POST', { bookmark: code, confirm: true });
alert('Откат отменён. Страница перезагрузится.');
setTimeout(() => location.reload(), 2500);
} catch (e) {
alert('Не получилось: ' + e.message);
}
}

// Добавить из резервной копии объекты и счета, которых сейчас нет (по id).
// Ничего существующего не меняет — для возврата записей, потерянных при откате.
async function mergeFromBackup(input) {
const file = input.files && input.files[0];
input.value = '';
if (!file) return;
let rec;
try { rec = JSON.parse(await file.text()).record; } catch (e) { alert('Файл повреждён — это не JSON.'); return; }
if (!rec || typeof rec !== 'object') { alert('Это не резервная копия сайта.'); return; }
const space = currentUserMode === 'company' ? ((rec.companyData || {})[currentUser] || {}) : rec;
const missing = (name) => {
const have = new Set((cloudData[name] || []).map(x => x && String(x.id)));
return (Array.isArray(space[name]) ? space[name] : []).filter(x => x && x.id != null && !have.has(String(x.id)));
};
const objs = missing('objects');
const hist = missing('history');
if (!objs.length && !hist.length) { alert('В копии нет ничего, чего не было бы сейчас.'); return; }
const names = objs.map(o => '• ' + (o.name || o.title || o.address || o.id)).slice(0, 10).join('\n');
if (!confirm(`Добавить из копии: объектов — ${objs.length}, счетов — ${hist.length}?` + (names ? '\n\n' + names : ''))) return;
cloudData.objects = [...(cloudData.objects || []), ...objs];
cloudData.history = [...hist, ...(cloudData.history || [])];
const ok = await saveCloudData();
if (ok) { refreshViewsAfterReload(); alert('Добавлено.'); }
}

async function downloadBackup(opts = {}) {
const btn = document.getElementById('backupBtn');
const originalText = btn.textContent;
btn.disabled = true;
btn.textContent = 'Готовлю файл...';
try {
const res = await fetch(`${WORKER_URL}/backup`, {
headers: { "Authorization": "Bearer " + authToken }
});
if (!res.ok) {
let msg = 'Не удалось получить резервную копию';
try { const err = await res.json(); if (err && err.error) msg = err.error; } catch (e) { /* пусто */ }
if (!opts.silent) alert(msg);
return false;
}
const blob = await res.blob();
const link = document.createElement('a');
link.href = URL.createObjectURL(blob);
const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
link.download = `${opts.prefix || 'backup'}-${stamp}.json`;
document.body.appendChild(link);
link.click();
document.body.removeChild(link);
setTimeout(() => URL.revokeObjectURL(link.href), 1000);
return true;
} catch (e) {
if (!opts.silent) alert('Ошибка сети — не удалось скачать резервную копию');
return false;
} finally {
btn.disabled = false;
btn.textContent = originalText;
}
}

async function resetUserPassword(idx) {
const u = cloudData.users[idx];
if (!u) return;
const newPass = prompt(`Новый пароль для ${u.login}:`);
if (!newPass || !newPass.trim()) return;
u.pass = newPass.trim();
await saveCloudData();
alert(`Пароль для ${u.login} обновлён!`);
}

async function setUserAccessFor(idx, access) {
const u = cloudData.users[idx];
if (!u) return;
u.access = access;
await saveCloudData();
renderUsersList();
}

async function setUserRole(idx, role) {
const u = cloudData.users[idx];
if (!u) return;
u.role = role;
await saveCloudData();
renderUsersList();
}

async function addNewUser() {
const l = document.getElementById('newMasterLogin').value.trim();
const email = document.getElementById('newMasterEmail').value.trim();
const p = document.getElementById('newMasterPass').value.trim();
const r = document.getElementById('newMasterRole').value;
if (!l || !p) {
alert('Заполните логин и пароль!');
return;
}
if (cloudData.users.some(u => u.login === l)) {
alert('Такой логин уже занят!');
return;
}
cloudData.users.push({ login: l, email: email, pass: p, role: r });
await saveCloudData();
document.getElementById('newMasterLogin').value = '';
document.getElementById('newMasterEmail').value = '';
document.getElementById('newMasterPass').value = '';
renderUsersList();
alert(`Пользователь ${l} создан!`);
}

async function deleteUser(idx) {
const u = cloudData.users[idx];
if (u.login === currentUser) return;
if (!confirm(`Удалить пользователя ${u.login}?`)) return;
cloudData.users.splice(idx, 1);
await saveCloudData();
renderUsersList();
}

function resetAll() {
document.getElementById('clientName').value = '';
document.getElementById('objectAddress').value = '';
document.getElementById('invoiceNote').value = '';
const objSelect = document.getElementById('invoiceObjectSelect');
if (objSelect) objSelect.value = '';
setDocType('invoice');
invoiceCart = [];
invoiceDiscount = null;
syncDiscountUI();
selectedRoomIds = new Set();
invoiceAttachments = [];
renderReportAttachments();
renderServices();
}

/* ===================== ОБЪЕКТЫ ===================== */

function getObjectVisibleTo(obj) {
// Если у объекта явно не задан список видимости — по умолчанию виден только автору
// (старое поведение, для объектов, созданных до появления этой функции).
return Array.isArray(obj.visibleTo) ? obj.visibleTo : (obj.author ? [obj.author] : []);
}

/* ---------- сортировка объектов (как в проводнике Windows) ---------- */
const OBJECT_SORTS = {
updated: 'Изменён',
created: 'Добавлен',
name: 'Название',
client: 'Заказчик',
};
let objectSort = { key: 'updated', dir: 'desc' };
try {
const saved = JSON.parse(localStorage.getItem('objectSort') || 'null');
if (saved && OBJECT_SORTS[saved.key] && (saved.dir === 'asc' || saved.dir === 'desc')) objectSort = saved;
} catch (e) {}

// «07.11.2026, 10:15:00» → мс
function parseRuDateTime(str) {
const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(String(str || ''));
return m ? new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() : 0;
}

function objectCreatedTime(o) {
const m = /^obj_(\d{12,})/.exec(String(o.id || ''));
return m ? Number(m[1]) : parseRuDateTime(o.createdAt);
}

// Изменение объекта — правка самого объекта или его документов (счета, расчёты).
function objectUpdatedTimes() {
const map = new Map();
for (const r of cloudData.history || []) {
if (!r || !r.objectId) continue;
const t = Number(r.updatedAt) || Number(r.id) || 0;
if (t > (map.get(r.objectId) || 0)) map.set(r.objectId, t);
}
return map;
}

function sortObjects(list) {
const { key, dir } = objectSort;
const sign = dir === 'asc' ? 1 : -1;
const docs = key === 'updated' ? objectUpdatedTimes() : null;
const val = o => {
if (key === 'name') return String(o.name || '').trim();
if (key === 'client') return String(o.client || '').trim();
const created = objectCreatedTime(o);
if (key === 'created') return created;
return Math.max(Number(o.updatedAt) || 0, docs.get(o.id) || 0, created);
};
return list.map((o, i) => ({ o, i, v: val(o) })).sort((a, b) => {
let c;
if (typeof a.v === 'string') {
// пустые названия — всегда в конце
if (!a.v !== !b.v) return a.v ? -1 : 1;
c = a.v.localeCompare(b.v, 'ru', { numeric: true, sensitivity: 'base' });
} else c = a.v - b.v;
return c ? c * sign : a.i - b.i;
}).map(x => x.o);
}

/* ---------- архив объектов (общий: объект уходит из списка у всех) ---------- */
let showObjectArchive = false;

function toggleObjectArchiveView() {
showObjectArchive = !showObjectArchive;
const searchEl = document.getElementById('objectsSearch');
if (searchEl) searchEl.value = '';
renderObjects();
}

async function setObjectArchived(id, archived) {
const obj = (cloudData.objects || []).find(o => o.id === id);
if (!obj) return;
if (archived && !confirm(`Перенести «${obj.name}» в архив? Объект пропадёт из списка, счета останутся в «Истории». Вернуть можно в любой момент.`)) return;
const prev = { archived: obj.archived, archivedBy: obj.archivedBy };
if (archived) { obj.archived = Date.now(); obj.archivedBy = currentUser || ''; }
else { delete obj.archived; delete obj.archivedBy; }
const ok = await saveCloudData();
if (!ok) {
const o = (cloudData.objects || []).find(x => x.id === id);
if (o) { if (prev.archived) { o.archived = prev.archived; o.archivedBy = prev.archivedBy; } else { delete o.archived; delete o.archivedBy; } }
}
if (typeof closeObjectDetail === 'function' && archived) closeObjectDetail();
renderObjects();
populateObjectSelect();
if (ok) showAddToast(archived ? `«${obj.name}» в архиве` : `«${obj.name}» возвращён из архива`);
}

function setObjectSort(key) {
if (!OBJECT_SORTS[key]) return;
if (objectSort.key === key) objectSort.dir = objectSort.dir === 'asc' ? 'desc' : 'asc';
// по умолчанию: даты — сначала новые, буквы — от А до Я
else objectSort = { key, dir: key === 'name' || key === 'client' ? 'asc' : 'desc' };
try { localStorage.setItem('objectSort', JSON.stringify(objectSort)); } catch (e) {}
renderObjects();
}

function renderObjectSortBar(count, archivedCount = 0) {
const bar = document.getElementById('objectsSortBar');
if (!bar) return;
bar.style.display = count > 1 ? 'flex' : 'none';
const isText = objectSort.key === 'name' || objectSort.key === 'client';
const arrow = objectSort.dir === 'asc' ? '↑' : '↓';
const hint = isText ? (objectSort.dir === 'asc' ? 'А → Я' : 'Я → А') : (objectSort.dir === 'desc' ? 'сначала новые' : 'сначала старые');
bar.innerHTML = Object.entries(OBJECT_SORTS).map(([k, label]) =>
`<button type="button" class="chip${k === objectSort.key ? ' active' : ''}" onclick="setObjectSort('${k}')"${k === objectSort.key ? ` title="${hint} — нажмите ещё раз, чтобы развернуть"` : ''}>${label}${k === objectSort.key ? ' ' + arrow : ''}</button>`
).join('');
const title = document.getElementById('objectsListTitle');
if (title) title.textContent = showObjectArchive ? 'Архив объектов' : 'Список объектов';
const arch = document.getElementById('objectsArchiveBtn');
if (arch) {
arch.style.display = (archivedCount || showObjectArchive) ? 'inline-flex' : 'none';
arch.textContent = showObjectArchive ? '← Все объекты' : '🗄 Архив · ' + archivedCount;
arch.classList.toggle('on', showObjectArchive);
}
}

/* ---------- закреплённые сверху объекты (личные для аккаунта) ---------- */
function pinnedObjectIds() {
const list = cloudData && cloudData.self && Array.isArray(cloudData.self.pinned) ? cloudData.self.pinned : [];
return new Set(list.map(String));
}

async function toggleObjectPin(id) {
const pins = pinnedObjectIds();
const wasPinned = pins.has(String(id));
if (wasPinned) pins.delete(String(id)); else pins.add(String(id));
// Удалённые объекты из списка убираем, чтобы он не копился.
const alive = new Set((cloudData.objects || []).map(o => String(o.id)));
const next = [...pins].filter(x => alive.has(x));
const prev = cloudData.self ? cloudData.self.pinned : undefined;
if (!cloudData.self) cloudData.self = { login: currentUser };
cloudData.self.pinned = next;
renderObjects();
try {
const res = await fetch(`${WORKER_URL}/appdata`, {
method: 'PUT',
headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken },
body: JSON.stringify({ baseRev: cloudRev ?? undefined, self: { pinned: next } })
});
const result = await res.json().catch(() => null);
if (!res.ok) throw new Error((result && result.error) || ('ошибка ' + res.status));
if (result && typeof result.rev === 'number') cloudRev = result.rev;
showAddToast(wasPinned ? 'Откреплено' : 'Закреплено сверху');
} catch (e) {
cloudData.self.pinned = prev;
renderObjects();
alert('Не удалось ' + (wasPinned ? 'открепить' : 'закрепить') + ': ' + e.message);
}
}

function getVisibleObjects() {
let objects = cloudData.objects || [];
if (!isCurrentAdmin()) {
objects = objects.filter(o => getObjectVisibleTo(o).includes(currentUser));
}
return objects;
}

function getObjectStats(objectId) {
const records = (cloudData.history || []).filter(r => r.objectId === objectId && r.docType !== 'estimate');
const total = records.reduce((sum, r) => sum + Number(r.total || 0), 0);
const paid = records.reduce((sum, r) => sum + getPaymentsSum(r), 0);
let owed = 0, overpaid = 0;
records.forEach(r => {
const info = getBalanceInfo(r);
if (info.status === 'owes') owed += info.balance;
if (info.status === 'over') overpaid += info.balance;
});
const materials = typeof objectMaterialsSpent === 'function' ? objectMaterialsSpent((cloudData.objects || []).find(o => o.id === objectId)) : 0;
return { count: records.length, total, paid, owed, overpaid, materials };
}

function populateObjectSelect() {
const select = document.getElementById('invoiceObjectSelect');
if (!select) return;
const prevValue = select.value;
select.innerHTML = '<option value="">— Выберите объект —</option><option value="__new__">Создать новый объект</option>';
getVisibleObjects().filter(o => !o.archived || o.id === prevValue).forEach(obj => {
const opt = document.createElement('option');
opt.value = obj.id;
opt.textContent = obj.name;
select.appendChild(opt);
});
if (prevValue && getVisibleObjects().some(o => o.id === prevValue)) {
select.value = prevValue;
}
}

async function onInvoiceObjectChange() {
const select = document.getElementById('invoiceObjectSelect');
if (!select) return;
if (select.value === '__new__') {
await quickCreateObjectFromCalc();
return;
}
selectedRoomIds = new Set();
if (typeof renderRooms === 'function') renderRooms();
if (!select.value) return;
const obj = (cloudData.objects || []).find(o => o.id === select.value);
if (!obj) return;
// Заказчика и адрес берём из объекта. Поле перезаписывается, только если
// оно пустое или в нём то, что мы сами подставили от прошлого объекта, —
// введённое вручную не трогаем.
autofillFromObject('clientName', obj.client);
autofillFromObject('objectAddress', obj.address);
updateInvoiceInfo();
}

function autofillFromObject(inputId, value) {
const input = document.getElementById(inputId);
if (!input) return;
const current = input.value.trim();
if (current && current !== (input.dataset.autofilled || '')) return;
input.value = value || '';
input.dataset.autofilled = value || '';
}

async function quickCreateObjectFromCalc() {
const select = document.getElementById('invoiceObjectSelect');
const name = prompt('Название нового объекта (например: Квартира на ул. Ленина, 1):');
if (!name || !name.trim()) {
if (select) select.value = '';
return;
}
const clientInput = document.getElementById('clientName');
const defaultClient = clientInput ? clientInput.value.trim() : '';
const client = prompt('Имя заказчика:', defaultClient);
if (!client || !client.trim()) {
if (select) select.value = '';
return;
}
const newObj = await createObject({ name: name.trim(), client: client.trim() });
populateObjectSelect();
if (select) select.value = newObj.id;
if (clientInput && !clientInput.value.trim()) {
clientInput.value = newObj.client;
updateInvoiceInfo();
}
renderObjects();
showAddToast(`Объект «${newObj.name}» создан`);
}

async function createObject({ name, client, address = '', access = '', materials = '', foreman = '', foremanPhone = '', designer = '', designerPhone = '' }) {
const newObj = {
id: 'obj_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
name,
client,
address,
access,
materials,
...(foreman ? { foreman } : {}), ...(foremanPhone ? { foremanPhone } : {}),
...(designer ? { designer } : {}), ...(designerPhone ? { designerPhone } : {}),
author: currentUser || 'admin',
visibleTo: [currentUser || 'admin'],
createdAt: new Date().toLocaleString('ru-RU')
};
if (!cloudData.objects) cloudData.objects = [];
cloudData.objects.unshift(newObj);
await saveCloudData();
return newObj;
}

// Прораб и дизайнер объекта: имя и телефон (поля формы pre + ForemanName и т. п.)
function objContactsFromForm(pre) {
const v = k => { const el = document.getElementById(pre + k); return el ? el.value.trim() : ''; };
return { foreman: v('ForemanName'), foremanPhone: v('ForemanPhone'), designer: v('DesignerName'), designerPhone: v('DesignerPhone') };
}
// Телефон для ссылки «позвонить»: только цифры и плюс; 8XXXXXXXXXX → +7XXXXXXXXXX
function telHref(phone) {
let d = String(phone || '').replace(/[^\d+]/g, '');
if (/^8\d{10}$/.test(d)) d = '+7' + d.slice(1);
return d.replace(/\D/g, '').length >= 5 ? 'tel:' + d : '';
}
function objContactFieldHtml(label, name, phone) {
const tel = telHref(phone);
const body = name || phone
? `${name ? escapeHtml(name) : ''}${phone ? `${name ? ' · ' : ''}${tel ? `<a class="contact-tel" href="${tel}">${escapeHtml(phone)}</a>` : escapeHtml(phone)}` : ''}`
: '<span style="color:#8d97a5;">не указан</span>';
return `<div class="object-detail-field">
<b>${label}</b>
${body}
</div>`;
}

async function addNewObject() {
const name = document.getElementById('newObjName').value.trim();
const client = document.getElementById('newObjClient').value.trim();
const address = document.getElementById('newObjAddress').value.trim();
const access = document.getElementById('newObjAccess').value.trim();
const materials = document.getElementById('newObjMaterials').value.trim();
const contacts = objContactsFromForm('newObj');
if (!name || !client) {
alert('Укажите как минимум название объекта и имя заказчика!');
return;
}
await createObject({ name, client, address, access, materials, ...contacts });
document.getElementById('newObjName').value = '';
document.getElementById('newObjClient').value = '';
document.getElementById('newObjAddress').value = '';
document.getElementById('newObjAccess').value = '';
document.getElementById('newObjMaterials').value = '';
['ForemanName', 'ForemanPhone', 'DesignerName', 'DesignerPhone'].forEach(k => { document.getElementById('newObj' + k).value = ''; });
const card = document.getElementById('newObjectCard');
if (card) card.classList.remove('open');
populateObjectSelect();
renderObjects();
}

function renderObjects() {
const container = document.getElementById('objectsListContainer');
if (!container) return;
const workBtn = document.querySelector('.work-all-row');
if (workBtn) workBtn.style.display = typeof isCurrentClient === 'function' && isCurrentClient() ? 'none' : '';
const timerTab = document.getElementById('tabTimerBtn');
if (timerTab) timerTab.style.display = typeof isCurrentClient === 'function' && isCurrentClient() ? 'none' : '';
const all = getVisibleObjects();
const archivedCount = all.filter(o => o && o.archived).length;
if (!archivedCount) showObjectArchive = false;
// Закреплённые — сверху (в том же порядке сортировки), остальные — ниже.
const pins = pinnedObjectIds();
const sorted = sortObjects(all.filter(o => !!(o && o.archived) === showObjectArchive));
const objects = showObjectArchive ? sorted : [...sorted.filter(o => pins.has(String(o.id))), ...sorted.filter(o => !pins.has(String(o.id)))];
renderObjectSortBar(objects.length, archivedCount);
const dim = objects.length ? `${objects.length} ${pluralRu(objects.length, 'объект', 'объекта', 'объектов')}` : '';
setDimLabel('dimObjects', showObjectArchive ? (dim ? 'В архиве: ' + dim : '') : dim);
const searchEl = document.getElementById('objectsSearch');
if (searchEl) searchEl.style.display = objects.length > 3 ? 'block' : 'none';
if (objects.length === 0) {
container.innerHTML = showObjectArchive
? '<div style="text-align:center; color:#8d97a5; padding: 20px 0; font-size:13px;">В архиве пусто</div>'
: '<div style="text-align:center; color:#8d97a5; padding: 20px 0; font-size:13px;">' + (archivedCount ? 'Все объекты в архиве — нажмите «Архив» выше' : 'Добавьте первый объект — кнопка «Новый объект» выше') + '</div>';
return;
}
const query = (searchEl ? searchEl.value : '').trim().toLowerCase();
const shown = query
? objects.filter(o => [o.name, o.client, o.address, o.foreman, o.designer].filter(Boolean).join(' ').toLowerCase().includes(query))
: objects;
if (shown.length === 0) {
container.innerHTML = '<div style="text-align:center; color:#8d97a5; padding: 20px 0; font-size:13px;">Ничего не найдено</div>';
return;
}
container.innerHTML = '';
shown.forEach(obj => {
const stats = getObjectStats(obj.id);
const card = document.createElement('div');
card.className = 'object-card';
card.setAttribute('role', 'button');
card.tabIndex = 0;
card.onclick = () => openObjectDetail(obj.id);
card.onkeydown = (e) => { if (e.key === 'Enter') openObjectDetail(obj.id); };
let adminInfoHtml = '';
if (isCurrentAdmin()) {
const visibleTo = getObjectVisibleTo(obj);
const hiddenFromAuthor = obj.author && !visibleTo.includes(obj.author);
const visibleText = visibleTo.length ? escapeHtml(visibleTo.join(', ')) : 'только админ';
adminInfoHtml = `<div style="font-size:11px; color:#5d6878; margin-top:8px;">Автор: <b>${escapeHtml(obj.author || '—')}</b> · Видят: ${visibleText}${hiddenFromAuthor ? ' <span style="color:#b23a26; font-weight:600;">(скрыт от автора)</span>' : ''}</div>`;
}
let moneyHtml = '';
if (stats.count > 0) {
const debt = stats.owed > 0
? `<span class="obj-pill obj-pill-owes">Должен ${stats.owed.toLocaleString('ru-RU')} ₽</span>`
: `<span class="obj-pill obj-pill-paid">Оплачено ✓</span>`;
moneyHtml = `<div class="obj-money">
<span class="obj-pill">${stats.count} ${pluralRu(stats.count, 'счёт', 'счёта', 'счетов')} · ${stats.total.toLocaleString('ru-RU')} ₽</span>
${debt}
</div>`;
} else {
moneyHtml = '<div class="obj-money"><span class="obj-pill">Счетов пока нет</span></div>';
}
card.innerHTML = `
<div class="obj-head">
<div class="obj-name">${escapeHtml(obj.name)}</div>
${obj.archived ? `<button type="button" class="obj-unarchive" onclick="event.stopPropagation(); setObjectArchived('${String(obj.id).replace(/[^\w-]/g, '')}', false)">Вернуть</button>` : `<button type="button" class="obj-pin${pins.has(String(obj.id)) ? ' on' : ''}" onclick="event.stopPropagation(); toggleObjectPin('${String(obj.id).replace(/[^\w-]/g, '')}')" aria-label="${pins.has(String(obj.id)) ? 'Открепить' : 'Закрепить сверху'}" title="${pins.has(String(obj.id)) ? 'Открепить' : 'Закрепить сверху'}">📌</button>`}
<span class="obj-chevron" aria-hidden="true">›</span>
</div>
${obj.archived ? `<div class="obj-line obj-archived-note">🗄 В архиве с ${new Date(Number(obj.archived)).toLocaleDateString('ru-RU')}${obj.archivedBy ? ' · ' + escapeHtml(obj.archivedBy) : ''}</div>` : ''}
<div class="obj-line"><span class="meta-k">Заказчик</span> ${escapeHtml(obj.client)}</div>
${obj.address || (typeof geoHas === 'function' && geoHas(obj)) ? `<div class="obj-line"><span class="meta-k">Адрес</span> ${escapeHtml(obj.address || 'точка на карте')}${typeof geoRouteUrl === 'function' && geoRouteUrl(obj) ? ` <a class="geo-mini" href="${geoRouteUrl(obj)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" aria-label="Маршрут в Яндекс Картах"><svg class="ic"><use href="#i-route"/></svg>Маршрут</a>` : ''}</div>` : ''}
${moneyHtml}
${adminInfoHtml}
`;
container.appendChild(card);
});
}

function openObjectDetail(id) {
currentObjectId = id;
objectHistorySubTab = 'invoice';
if (typeof purchaseOpenId !== 'undefined') purchaseOpenId = null;
document.getElementById('objectsListView').style.display = 'none';
document.getElementById('objectDetailView').style.display = 'block';
renderObjectDetail();
}

function closeObjectDetail() {
currentObjectId = null;
document.getElementById('objectsListView').style.display = 'block';
document.getElementById('objectDetailView').style.display = 'none';
}

function goToCalcForObject(id) {
const select = document.getElementById('invoiceObjectSelect');
if (select) {
select.value = id;
onInvoiceObjectChange();
}
switchTab('calc');
}

function renderObjectDetail() {
const container = document.getElementById('objectDetailView');
if (!container || !currentObjectId) return;
const obj = (cloudData.objects || []).find(o => o.id === currentObjectId);
if (!obj) {
closeObjectDetail();
renderObjects();
return;
}
const stats = getObjectStats(obj.id);
const allRecords = (cloudData.history || []).filter(r => r.objectId === obj.id);
const invoiceRecords = allRecords.filter(r => r.docType !== 'estimate');
const estimateRecords = allRecords.filter(r => r.docType === 'estimate');

const invoiceHtml = invoiceRecords.length === 0
? '<div style="text-align:center; color:#8d97a5; padding: 16px 0; font-size:13px;">По этому объекту пока нет счетов</div>'
: invoiceRecords.map(rec => renderHistoryCardHtml(rec, 'objectHistoryList')).join('');
const estimateHtml = estimateRecords.length === 0
? '<div style="text-align:center; color:#8d97a5; padding: 16px 0; font-size:13px;">По этому объекту пока нет предварительных расчётов</div>'
: estimateRecords.map(rec => renderHistoryCardHtml(rec, 'objectHistoryList')).join('');

container.innerHTML = `
<span class="link-text" onclick="closeObjectDetail(); renderObjects();">← К списку объектов</span>
<h1 style="margin-top:10px;">${escapeHtml(obj.name)}</h1>

<div class="profile-box">
<div class="object-detail-field">
<b>Имя заказчика</b>
${escapeHtml(obj.client)}
</div>
<div class="object-detail-field">
<b>Адрес</b>
${obj.address ? escapeHtml(obj.address) : '<span style="color:#8d97a5;">не указан</span>'}
${typeof geoButtonsHtml === 'function' ? geoButtonsHtml(obj, !isCurrentClient()) : ''}
</div>
${objContactFieldHtml('Прораб', obj.foreman, obj.foremanPhone)}
${objContactFieldHtml('Дизайнер', obj.designer, obj.designerPhone)}
<div class="object-detail-field">
<b>Доступ на объект</b>
${obj.access ? escapeHtml(obj.access).replace(/\n/g, '<br>') : '<span style="color:#8d97a5;">не указан</span>'}
</div>
<div class="object-detail-field">
<b>Спецификация материалов</b>
${obj.materials ? escapeHtml(obj.materials).replace(/\n/g, '<br>') : '<span style="color:#8d97a5;">не указана</span>'}
</div>
</div>

<div class="object-stats">
<div class="object-stat-box">Всего счетов<b>${stats.count}</b></div>
<div class="object-stat-box">Сумма по объекту<b>${stats.total.toLocaleString('ru-RU')} ₽</b></div>
<div class="object-stat-box" style="background:#eef6f1;">Оплачено<b style="color:#1d7a4c;">${stats.paid.toLocaleString('ru-RU')} ₽</b></div>
${stats.owed > 0 ? `<div class="object-stat-box" style="background:#fbeeea;">Должен<b style="color:#c2361f;">${stats.owed.toLocaleString('ru-RU')} ₽</b></div>` : ''}
${stats.overpaid > 0 ? `<div class="object-stat-box" style="background:#fff4d1;">Переплата<b style="color:#14181f;">${stats.overpaid.toLocaleString('ru-RU')} ₽</b></div>` : ''}
${stats.materials > 0 && !isCurrentClient() ? `<div class="object-stat-box" id="objectMaterialsStat" style="background:#eef2fb;">На материал потрачено<b>${stats.materials.toLocaleString('ru-RU')} ₽</b></div>` : ''}
</div>

${!isCurrentClient() ? `<button type="button" class="btn btn-primary" style="margin-top:14px;" onclick="goToCalcForObject('${obj.id}')">Выставить счёт по объекту</button>
<div class="obj-actions">
<button type="button" class="hc-btn" onclick="startEditObject('${obj.id}')">Редактировать</button>
<button type="button" class="hc-btn hc-btn-more" onclick="openObjectActions('${obj.id}')" aria-label="Другие действия">⋯</button>
</div>` : ''}

${typeof agentPlansHtml === 'function' ? agentPlansHtml(obj) : ''}
${typeof foremanCardHtml === 'function' ? foremanCardHtml(obj) : ''}
${renderObjectRoomsHtml(obj)}
${(obj.measurements || []).length ? `<details style="margin:8px 0;"><summary style="cursor:pointer; font-weight:700; color:#485566; padding:6px 0;">История замеров (${obj.measurements.length})</summary>${renderMeasureHistoryHtml(obj.id)}</details>` : ''}

<div class="tab-menu" style="margin-top:16px;">
<button type="button" class="tab-btn ${objectHistorySubTab === 'invoice' ? 'active' : ''}" onclick="switchObjectHistoryTab('invoice')">Счета (${invoiceRecords.length})</button>
<button type="button" class="tab-btn ${objectHistorySubTab === 'estimate' ? 'active' : ''}" onclick="switchObjectHistoryTab('estimate')">Расчёты (${estimateRecords.length})</button>
${typeof purchasesTabHtml === 'function' && !isCurrentClient() ? `<button type="button" class="tab-btn ${objectHistorySubTab === 'purchase' ? 'active' : ''}" id="objectPurchasesTabBtn" onclick="switchObjectHistoryTab('purchase')">Закупки (${(obj.purchases || []).length})</button>` : ''}
${typeof workTabHtml === 'function' && !isCurrentClient() ? `<button type="button" class="tab-btn ${objectHistorySubTab === 'work' ? 'active' : ''}" id="objectWorkTabBtn" onclick="switchObjectHistoryTab('work')">Работы${obj.workTimer ? ' ⏱' : (obj.works || []).length ? ` (${obj.works.length})` : ''}</button>` : ''}
</div>
<div id="objectHistoryList" style="display:${objectHistorySubTab === 'invoice' ? 'block' : 'none'};">${invoiceHtml}</div>
<div id="objectEstimateList" style="display:${objectHistorySubTab === 'estimate' ? 'block' : 'none'};">${estimateHtml}</div>
${typeof purchasesTabHtml === 'function' && !isCurrentClient() && objectHistorySubTab === 'purchase' ? `<div id="objectPurchaseList">${purchasesTabHtml(obj)}</div>` : ''}
${typeof workTabHtml === 'function' && !isCurrentClient() && objectHistorySubTab === 'work' ? `<div id="objectWorkList">${workTabHtml(obj)}</div>` : ''}
`;
if (typeof workTickStart === 'function' && objectHistorySubTab === 'work' && obj.workTimer) workTickStart();
}

function switchObjectHistoryTab(type) {
objectHistorySubTab = type;
renderObjectDetail();
}

function startEditObject(id) {
const obj = (cloudData.objects || []).find(o => o.id === id);
if (!obj) return;
const container = document.getElementById('objectDetailView');

let visibilityHtml = '';
if (isCurrentAdmin()) {
const visibleTo = getObjectVisibleTo(obj);
const masters = (cloudData.users || []).filter(u => u.role !== 'admin');
const checkboxesHtml = masters.length === 0
? '<div style="font-size:12px; color:#8d97a5;">Пока нет мастеров или заказчиков</div>'
: masters.map(m => `
<label style="display:flex; align-items:center; gap:8px; font-size:13px; font-weight:normal; text-transform:none; letter-spacing:normal; color:#33404f;">
<input type="checkbox" class="editObjVisibleCheckbox" value="${escapeHtml(m.login)}" ${visibleTo.includes(m.login) ? 'checked' : ''}>
${escapeHtml(m.login)} <span class="badge ${m.role === 'client' ? 'badge-client' : 'badge-master'}">${m.role === 'client' ? 'Заказчик' : 'Мастер'}</span>${m.login === obj.author ? ' <span style="color:#8d97a5;">(автор объекта)</span>' : ''}
</label>
`).join('');
visibilityHtml = `
<div class="form-group">
<label>Кто видит объект (мастера и заказчики)</label>
<div style="display:flex; flex-direction:column; gap:8px; border:1px solid #cfd5dd; border-radius:10px; padding:10px; background:#fff;">
${checkboxesHtml}
</div>
<div style="font-size:11px; color:#8d97a5; margin-top:4px; text-transform:none; letter-spacing:normal; font-weight:normal;">Отметьте заказчика, чтобы дать ему доступ к счетам по этому объекту. Снимите галочку, чтобы скрыть объект — даже от того, кто его создал. Вам как админу объект виден всегда.</div>
</div>
`;
}

container.innerHTML = `
<span class="link-text" onclick="renderObjectDetail()">← Отмена</span>
<h1 style="margin-top:10px;">Редактирование объекта</h1>
<div class="profile-box">
<div class="form-group">
<label>Название объекта</label>
<input type="text" id="editObjName" value="${escapeHtml(obj.name)}">
</div>
<div class="form-group">
<label>Имя заказчика</label>
<input type="text" id="editObjClient" value="${escapeHtml(obj.client)}">
</div>
<div class="form-group">
<label>Адрес</label>
<input type="text" id="editObjAddress" value="${escapeHtml(obj.address || '')}" placeholder="ул. Ленина, д. 1, кв. 5">
</div>
<div class="form-group">
<label>Прораб</label>
<div class="contact-row"><input type="text" id="editObjForemanName" value="${escapeHtml(obj.foreman || '')}" placeholder="Имя"><input type="tel" id="editObjForemanPhone" value="${escapeHtml(obj.foremanPhone || '')}" placeholder="+7 900 000-00-00" inputmode="tel"></div>
</div>
<div class="form-group">
<label>Дизайнер</label>
<div class="contact-row"><input type="text" id="editObjDesignerName" value="${escapeHtml(obj.designer || '')}" placeholder="Имя"><input type="tel" id="editObjDesignerPhone" value="${escapeHtml(obj.designerPhone || '')}" placeholder="+7 900 000-00-00" inputmode="tel"></div>
</div>

<div class="form-group">
<label>Доступ на объект</label>
<textarea id="editObjAccess">${escapeHtml(obj.access || '')}</textarea>
</div>
<div class="form-group">
<label>Спецификация материалов</label>
<textarea id="editObjMaterials">${escapeHtml(obj.materials || '')}</textarea>
</div>
${visibilityHtml}
<button type="button" class="btn btn-success" onclick="saveObjectEdit('${obj.id}')">Сохранить</button>
</div>
`;
}

async function saveObjectEdit(id) {
const obj = (cloudData.objects || []).find(o => o.id === id);
if (!obj) return;
const name = document.getElementById('editObjName').value.trim();
const client = document.getElementById('editObjClient').value.trim();
if (!name || !client) {
alert('Укажите как минимум название объекта и имя заказчика!');
return;
}
obj.name = name;
obj.client = client;
obj.address = document.getElementById('editObjAddress').value.trim();
obj.access = document.getElementById('editObjAccess').value.trim();
obj.materials = document.getElementById('editObjMaterials').value.trim();
const contacts = objContactsFromForm('editObj');
['foreman', 'foremanPhone', 'designer', 'designerPhone'].forEach(k => { if (contacts[k]) obj[k] = contacts[k]; else delete obj[k]; });
if (isCurrentAdmin()) {
obj.visibleTo = Array.from(document.querySelectorAll('.editObjVisibleCheckbox:checked')).map(cb => cb.value);
}
await saveCloudData();
populateObjectSelect();
renderObjectDetail();
}

async function deleteObject(id) {
if (!confirm('Удалить объект? Связанные счета останутся в общей истории, но потеряют привязку к объекту.')) return;
cloudData.objects = (cloudData.objects || []).filter(o => o.id !== id);
(cloudData.history || []).forEach(r => {
if (r.objectId === id) r.objectId = null;
});
await saveCloudData();
closeObjectDetail();
populateObjectSelect();
renderObjects();
}

/* ===================== РЕДАКТИРОВАНИЕ СЧЁТА В ИСТОРИИ ===================== */

function startEditRecord(id, containerId) {
const rec = (cloudData.history || []).find(r => String(r.id) === String(id));
if (!rec) {
alert('Не удалось найти этот счёт для редактирования.');
return;
}
editingRecordId = id;
editingReturnContext = containerId === 'objectHistoryList' ? 'object' : 'history';
objectHistorySubTab = rec.docType === 'estimate' ? 'estimate' : 'invoice';
invoiceCart = (rec.items || []).map(i => ({ ...i }));
invoiceDiscount = rec.discount ? { ...rec.discount } : null;
syncDiscountUI();
selectedRoomIds = new Set();
if (migrateLegacyRooms(rec.rooms, invoiceCart, rec.objectId)) saveCloudData();
invoiceAttachments = (rec.attachments || []).map(a => ({ ...a }));
renderReportAttachments();

switchTab('calc');

document.getElementById('clientName').value = rec.client || '';
document.getElementById('objectAddress').value = rec.address || '';
document.getElementById('invoiceNote').value = rec.note || '';
const objSelect = document.getElementById('invoiceObjectSelect');
if (objSelect) objSelect.value = rec.objectId || '';
const searchInput = document.getElementById('searchCalcInput');
if (searchInput) searchInput.value = '';
setDocType(rec.docType === 'estimate' ? 'estimate' : 'invoice');

updateEditModeUI();
renderServices();
window.scrollTo({ top: 0, behavior: 'smooth' });
}

function duplicateAsNewFromEdit() {
if (!editingRecordId) return;
if (!confirm('Текущий счёт останется без изменений, а сохранённые сейчас позиции лягут в основу НОВОГО отдельного счёта. Продолжить?')) return;
// Выходим из режима редактирования, но НЕ очищаем корзину/поля формы —
// пусть все текущие позиции, заказчик и адрес останутся предзаполненными,
// просто следующее сохранение создаст новую запись, а не обновит старую.
editingRecordId = null;
editingReturnContext = null;
updateEditModeUI();
showAddToast('Теперь это новый счёт — проверьте данные и сохраните');
window.scrollTo({ top: 0, behavior: 'smooth' });
}

function updateEditModeUI() {
const banner = document.getElementById('editModeBanner');
const bannerText = document.getElementById('editModeBannerText');
const saveBtn = document.getElementById('calcSaveBtn');
const docTypeBtns = [document.getElementById('docTypeInvoiceBtn'), document.getElementById('docTypeEstimateBtn')];
if (banner) banner.style.display = editingRecordId ? 'flex' : 'none';
if (bannerText) bannerText.textContent = editingRecordId ? (selectedDocType === 'estimate' ? 'Редактирование расчёта из истории' : 'Редактирование счёта из истории') : 'Редактирование счёта из истории';
if (saveBtn) saveBtn.textContent = editingRecordId ? 'Сохранить изменения' : 'Сохранить';
docTypeBtns.forEach(btn => { if (btn) btn.disabled = !!editingRecordId; });
}

function finishEditRecord() {
const returnToObject = editingReturnContext === 'object' && currentObjectId;
editingRecordId = null;
editingReturnContext = null;
invoiceCart = [];
invoiceDiscount = null;
syncDiscountUI();
selectedRoomIds = new Set();
invoiceAttachments = [];
renderReportAttachments();
document.getElementById('clientName').value = '';
document.getElementById('objectAddress').value = '';
document.getElementById('invoiceNote').value = '';
const objSelect = document.getElementById('invoiceObjectSelect');
if (objSelect) objSelect.value = '';
setDocType('invoice');
updateEditModeUI();
renderServices();

if (returnToObject) {
document.getElementById('calcTab').style.display = 'none';
document.getElementById('objectsTab').style.display = 'block';
document.getElementById('historyTab').style.display = 'none';
document.getElementById('profileTab').style.display = 'none';
document.getElementById('usersTab').style.display = 'none';
document.getElementById('tabCalcBtn').classList.remove('active');
document.getElementById('tabObjectsBtn').classList.add('active');
document.getElementById('tabHistoryBtn').classList.remove('active');
document.getElementById('objectsListView').style.display = 'none';
document.getElementById('objectDetailView').style.display = 'block';
renderObjectDetail();
} else {
switchTab('history');
}
}

function cancelEditRecord() {
finishEditRecord();
}

// Регистрируем service worker — без этого браузер не предложит
// "Установить приложение" / "Добавить на главный экран".
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js').catch((err) => {
            console.warn('Service worker не зарегистрировался:', err);
        });
    });
}

// Прайсы мастеров: компании, у которых открыт прайс по ссылке
async function openPriceDirectory() {
let list = null;
try {
const res = await fetch(`${WORKER_URL}/public-companies`);
if (res.ok) list = (await res.json()).companies || [];
} catch (e) { list = null; }
if (!list) { alert('Не удалось загрузить список прайсов — проверьте интернет и попробуйте ещё раз.'); return; }
const go = login => { location.href = 'index.html?company=' + encodeURIComponent(login); };
const items = list.map(c => ({ icon: '🔗', label: `${c.name} · ${c.services} ${pluralRu(c.services, 'услуга', 'услуги', 'услуг')}`, onClick: () => go(c.login) }));
openSheet(list.length ? 'Прайсы мастеров' : 'Пока ни одна компания не открыла свой прайс', items.length ? items : [{ label: 'Закрыть', onClick: () => {} }]);
}
