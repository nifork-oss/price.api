// Кабинет мастера — окно замера: расчёты стен, проёмов, откосов, потолка, история замеров.
// Подключается из calc.html; порядок подключения важен.

/* ===================== ЗАМЕР ПОМЕЩЕНИЯ ===================== */
// Окно «Замер»: стены (минус окна и двери), потолок, откосы, узкие
// поверхности и история. Результат вставляется в количество услуги или
// позиции счёта, а к позиции прикрепляется, как именно считали.
// Замер сохраняется в объект (в облако), без объекта — на этом телефоне.

let measure = null;          // текущий замер
let measureTab = 'walls';
let measureTarget = { kind: 'none' };
let measureDirty = false;

function newMeasure(objectId) {
return {
id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
room: '', objectId: objectId || '',
height: '', walls: [''], wallHeights: [''],
openings: [],
parts: [],
ceiling: [{ l: '', w: '' }],
ceilEls: [],
narrow: ['']
};
}

/* ---------- числа и выражения ---------- */
// Понимает «3,2», «3.2», «3+0,4», «2×1,5», «(3+4)*2», «10/4».
function evalMeasureExpr(raw) {
let s = String(raw == null ? '' : raw).trim();
if (!s) return NaN;
s = s.replace(/,/g, '.').replace(/[×xхХX]/g, '*').replace(/[÷:]/g, '/').replace(/[−–]/g, '-').replace(/\s+/g, '');
if (!/^[0-9.+\-*/()]+$/.test(s)) return NaN;
let pos = 0;
const peek = () => s[pos];
function number() {
const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(pos));
if (!m) throw new Error('num');
pos += m[0].length;
return parseFloat(m[0]);
}
function factor() {
if (peek() === '-') { pos++; return -factor(); }
if (peek() === '+') { pos++; return factor(); }
if (peek() === '(') { pos++; const v = expr(); if (peek() !== ')') throw new Error('paren'); pos++; return v; }
return number();
}
function term() {
let v = factor();
while (peek() === '*' || peek() === '/') {
const op = s[pos++];
const r = factor();
v = op === '*' ? v * r : v / r;
}
return v;
}
function expr() {
let v = term();
while (peek() === '+' || peek() === '-') {
const op = s[pos++];
const r = term();
v = op === '+' ? v + r : v - r;
}
return v;
}
try {
const v = expr();
return pos === s.length && isFinite(v) ? v : NaN;
} catch (e) {
return NaN;
}
}
const mNum = raw => { const v = evalMeasureExpr(raw); return isFinite(v) && v > 0 ? v : 0; };
// До миллиметра: 1,001 м — это 1,001, а не 1
const mFmt = n => Number((Math.round(n * 1000) / 1000).toFixed(3)).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
const mCount = raw => { const s = String(raw == null ? '' : raw).trim(); if (!s) return 1; const v = evalMeasureExpr(s); return isFinite(v) && v > 0 ? v : 0; };
const typeLabel = t => t === 'door' ? 'дверь' : t === 'balcony' ? 'балк. блок' : 'окно';
// Ширина проёма целиком (у балконного блока — окно + дверь)
// Прямоугольный кессон в локальных координатах замера, в метрах.
function ceilRecessRect(e) {
  if (!Array.isArray(e?.rect) || e.rect.length !== 4 || !e.rect.every(Number.isFinite)) return null;
  const [a,b,c,d]=e.rect;
  if (Math.abs(c-a)<0.02 || Math.abs(d-b)<0.02) return null;
  return [Math.min(a,c),Math.min(b,d),Math.max(a,c),Math.max(b,d)];
}

const openingWidth = o => o.type === 'balcony' ? mNum(o.w) + mNum(o.dw) : mNum(o.w);
// Высота окна балконного блока: верх окна вровень с верхом двери, поэтому
// если задан подоконник (от пола до низа окна) — высота окна = дверь − подоконник.
// Иначе — высота окна, введённая напрямую (так было раньше).
const hasSill = o => o && o.sill !== undefined && o.sill !== null && String(o.sill).trim() !== '';
const winH = o => {
if (o && o.type === 'balcony' && hasSill(o)) return Math.max(0, mNum(o.dh) - Math.max(0, evalMeasureExpr(o.sill) || 0));
return mNum(o && o.h);
};
// Погонный метр: кусок короче метра считается за 1 пог. м, длиннее — как есть
const minLen = v => (v > 0 && v < 1 ? 1 : v);
const fmtMin = v => (v > 0 && v < 1 ? `1*` : mFmt(v));
const MIN_NOTE = '\n* меньше 1 м — считается как 1 пог. м';
// «левый 1,5 + правый 1,5 + верх 1,4», куски короче метра — со звёздочкой
const slopeSidesText = (h, w) => `левый ${fmtMin(h)} + правый ${fmtMin(h)} + верх ${fmtMin(w)}`;

/* ---------- ниши и короба на потолке ---------- */
// Закарнизная ниша или короб — полоса потолка вдоль выбранных стен:
// { type: 'niche' | 'box', walls: [номера стен], w: ширина от стены, h: высота,
//   len: длина — только если стены не выбраны (комната без чертежа) }.
// На стыке двух выбранных стен полоса идёт «на ус», у невыбранной соседней
// стены — упирается в неё.
const ceilElLabel = t => t === 'box' ? 'короб' : 'закарнизная ниша';
const ceilElCode = (els, idx) => {
const e = els[idx];
const n = els.slice(0, idx + 1).filter(x => (x.type === 'box') === (e.type === 'box')).length;
return (e.type === 'box' ? 'К-' : 'Н-') + n;
};

// Ниша над проёмом: el.overOp — номер окна или балконного блока, el.ext — вынос
// за проём с каждой стороны. Стена и длина берутся от проёма: сдвинули окно — ниша следом.
function ceilElOp(m, el) {
if (!el || !Number.isInteger(el.overOp)) return null;
const o = (Array.isArray(m.openings) ? m.openings : [])[el.overOp];
return o && typeof o.wall === 'number' && openingWidth(o) > 0 ? o : null;
}
const opCode = (o, i) => (o.type === 'balcony' ? 'Б' : o.type === 'door' ? 'Д' : 'О') + '-' + (i + 1);

// Элемент на одной стене может идти не от угла до угла: отступ от угла А или Б
// (el.off, el.from) и длина по стене (el.span). Возвращает [начало, конец] вдоль стены
// или null — если элемент на всю стену.
const ceilElPartial = el => Array.isArray(el.walls) && el.walls.length === 1 &&
(String(el.off == null ? '' : el.off).trim() !== '' || mNum(el.span) > 0);
function ceilElSpan(m, el, L) {
if (!(L > 0)) return null;
const op = ceilElOp(m, el);
if (op) {
const [a0, a1] = openingSpan(op, L);
const ext = Math.max(0, evalMeasureExpr(el.ext) || 0);
const sp = [Math.max(0, a0 - ext), Math.min(L, a1 + ext)];
return sp[0] < 0.0005 && sp[1] > L - 0.0005 ? null : sp;
}
if (!ceilElPartial(el)) return null;
const offRaw = String(el.off == null ? '' : el.off).trim();
const off = Math.min(L, Math.max(0, offRaw === '' ? 0 : (evalMeasureExpr(offRaw) || 0)));
const span = mNum(el.span);
if (el.from === 'end') { const e = L - off; return [span > 0 ? Math.max(0, e - span) : 0, e]; }
return [off, span > 0 ? Math.min(L, off + span) : L];
}

function ceilElWalls(m, el, g) {
const n = g.segs.length;
const op = ceilElOp(m, el);
const list = op ? [op.wall] : (Array.isArray(el.walls) ? el.walls : []);
return [...new Set(list.filter(i => Number.isInteger(i) && i >= 0 && i < n && g.segs[i].len > 0))].sort((a, b) => a - b);
}

// Полосы элемента по стенам: внешний край — стена, внутренний — на w внутрь комнаты.
// Длина элемента — по стене (у короба, упёртого в нишу, — до кромки ниши).
function ceilElStrips(m, el, g) {
const w = mNum(el.w);
if (!g || !(w > 0)) return [];
const walls = ceilElWalls(m, el, g);
if (!walls.length) return [];
const sel = new Set(walls);
const n = g.segs.length, o = g.orient || 1;
// короб упирается в кромку закарнизной ниши на соседней стене (ниша идёт от угла до угла)
// (ниша на части стены, например над окном, короб не останавливает)
const nicheW = j => el.type !== 'box' ? 0 : Math.max(0, ...(Array.isArray(m.ceilEls) ? m.ceilEls : [])
.filter(e => e !== el && e.type !== 'box' && ceilElWalls(m, e, g).includes(j) && !ceilElSpan(m, e, g.segs[j].len)).map(e => mNum(e.w)));
// пересечение стены q1, сдвинутой внутрь на d1, со стеной q2, сдвинутой на d2
const cross = (q1, d1, q2, d2) => {
const ax = q1.x1 - q1.dy * o * d1, ay = q1.y1 + q1.dx * o * d1;
const bx = q2.x1 - q2.dy * o * d2, by = q2.y1 + q2.dx * o * d2;
const det = q1.dx * q2.dy - q1.dy * q2.dx;
if (Math.abs(det) < 0.02) return null;               // почти на одной прямой
const t = ((bx - ax) * q2.dy - (by - ay) * q2.dx) / det;
return [ax + q1.dx * t, ay + q1.dy * t];
};
const near = (i, step) => {
const j = i + step;
if (g.closed) return g.segs[(j + n) % n];
return j >= 0 && j < n && !g.segs[j].empty ? g.segs[j] : null;
};
return walls.map(i => {
const q = g.segs[i];
const nx = -q.dy * o, ny = q.dx * o;
const prev = near(i, -1), next = near(i, 1);
// на часть стены: конец, не дошедший до угла, обрезан поперёк
const sp = ceilElSpan(m, el, q.len);
const cutA = !!sp && sp[0] > 0.0005, cutB = !!sp && sp[1] < q.len - 0.0005;
const at = t => [q.x1 + q.dx * t, q.y1 + q.dy * t];
let a = prev && !cutA ? cross(q, w, prev, sel.has(prev.i) ? w : nicheW(prev.i)) : null;
let b = next && !cutB ? cross(q, w, next, sel.has(next.i) ? w : nicheW(next.i)) : null;
let s0 = cutA ? at(sp[0]) : [q.x1, q.y1], s1 = cutB ? at(sp[1]) : [q.x2, q.y2];
// точка ушла дальше разумного (очень острый угол) — обрываем полосу поперёк
const far = (p, x, y) => !p || Math.hypot(p[0] - x, p[1] - y) > w * 4 + 0.05;
if (far(a, s0[0], s0[1])) a = [s0[0] + nx * w, s0[1] + ny * w];
if (far(b, s1[0], s1[1])) b = [s1[0] + nx * w, s1[1] + ny * w];
if (!cutA && prev && !sel.has(prev.i) && nicheW(prev.i) > 0) s0 = cross(q, 0, prev, nicheW(prev.i)) || s0;
if (!cutB && next && !sel.has(next.i) && nicheW(next.i) > 0) s1 = cross(q, 0, next, nicheW(next.i)) || s1;
const poly = [s0, s1, b, a];
let a2 = 0;
for (let k = 0; k < 4; k++) { const [x1, y1] = poly[k], [x2, y2] = poly[(k + 1) % 4]; a2 += x1 * y2 - x2 * y1; }
return { i, q, poly, n: [nx, ny], span: sp, cutA, cutB, outerLen: Math.hypot(s1[0] - s0[0], s1[1] - s0[1]), inner: [a, b], innerLen: Math.hypot(b[0] - a[0], b[1] - a[1]), area: Math.abs(a2) / 2 };
});
}

// Кромка полосы для чертежа: внутренняя кромка, а где элемент обрывается
// посреди стены — ещё и торец (на стыках «на ус» и у соседней стены торец не нужен)
function ceilStripEdgePts(p) {
const [s0, s1, b, a] = p.poly;
return [...(p.cutA ? [s0] : []), a, b, ...(p.cutB ? [s1] : [])];
}
// Линия подсветки: вдоль полосы, ближе к внутренней кромке
function ceilLightPts(p) {
const [s0, s1, b, a] = p.poly;
const t = 0.35;
return [[a[0] + (s0[0] - a[0]) * t, a[1] + (s0[1] - a[1]) * t], [b[0] + (s1[0] - b[0]) * t, b[1] + (s1[1] - b[1]) * t]];
}
function ceilStripEdge(p, X, Y) {
return 'M' + ceilStripEdgePts(p).map(([x, y]) => `${X(x)} ${Y(y)}`).join('L');
}

// Стороны ниши и короба под обработку (шпаклёвка, покраска…) и что включено по умолчанию.
// Торцы — у короба, который обрывается посреди стены.
const CEIL_FACES = {
niche: [{ key: 'top', label: 'Потолок ниши', on: true }, { key: 'face', label: 'Стенка ниши', on: true }, { key: 'wall', label: 'Стена в нише', on: false }],
box: [{ key: 'bottom', label: 'Низ', on: true }, { key: 'side', label: 'Борт', on: true }, { key: 'ends', label: 'Торцы', on: true }]
};
const ceilFaceOn = (el, f) => el.sides && typeof el.sides[f.key] === 'boolean' ? el.sides[f.key] : f.on;

// Подсчёт стороны: если хотя бы одна её сторона меньше метра — погонные метры
// по длинной стороне, кусок короче метра — за 1 пог. м; иначе — квадратные метры.
function ceilFacePiece(a, b, area) {
if (!(a > 0) || !(b > 0)) return null;
if (a < 1 || b < 1) {
const L = Math.max(a, b);
return { lin: minLen(L), min: L < 1, txt: fmtMin(L) };
}
return { area: area || a * b, txt: `${mFmt(a)}×${mFmt(b)}` };
}

function ceilElsCompute(m) {
const out = { list: [], niche: 0, box: 0, strips: 0, light: 0, finLin: 0, finArea: 0, finMin: false };
const els = Array.isArray(m.ceilEls) ? m.ceilEls : [];
if (!els.length) return out;
let g = null;
try { if (typeof rulerGeometry === 'function' && Array.isArray(m.walls) && m.walls.length) g = rulerGeometry(m); } catch (e) { g = null; }
els.forEach((el, idx) => {
const w = mNum(el.w), h = mNum(el.h);
const strips = g ? ceilElStrips(m, el, g) : [];
let len, innerLen, area, where, wallsTxt = '', partial = null, overOp = null;
if (strips.length) {
len = strips.reduce((a, p) => a + p.outerLen, 0);
innerLen = strips.reduce((a, p) => a + p.innerLen, 0);
area = strips.reduce((a, p) => a + p.area, 0);
const all = g.closed && strips.length === g.segs.length;
wallsTxt = all ? 'по периметру' : `${strips.length > 1 ? 'стены' : 'стена'} ${strips.map(p => p.i + 1).join(', ')}`;
const sp = strips.length === 1 ? strips[0].span : null;
const op = ceilElOp(m, el);
if (op) {
overOp = { code: opCode(op, el.overOp), ext: Math.max(0, evalMeasureExpr(el.ext) || 0) };
wallsTxt += `, над ${overOp.code}`;
} else if (sp) partial = { corner: el.from === 'end' ? 'Б' : 'А', off: el.from === 'end' ? strips[0].q.len - sp[1] : sp[0] };
where = all ? wallsTxt : `(${wallsTxt}${overOp ? `, вынос ${mFmt(overOp.ext)}` : ''}${partial ? `, от угла ${partial.corner} ${mFmt(partial.off)}` : ''})`;
} else {
len = mNum(el.len);
innerLen = len;
area = len * w;
where = '';
}
if (!(len > 0) || !(w > 0)) return;
const code = ceilElCode(els, idx);
const size = `${mFmt(w)}${h ? '×' + mFmt(h) : ''}`;
const e = { idx, code, type: el.type === 'box' ? 'box' : 'niche', w, h, len, innerLen, area, strips, where, wallsTxt, partial, overOp, side: 0, total: 0 };
// подсветка: у ниши — по её длине, у короба — по внутренней кромке
e.light = !!el.light;
e.lightLen = e.light ? (e.type === 'box' ? innerLen : len) : 0;
out.light += e.lightLen;
const lightTxt = e.light ? `, подсветка ${mFmt(e.lightLen)} пог. м` : '';
// обработка: только отмеченные стороны, каждая — по правилу «уже метра — пог. м»
const cuts = strips.reduce((a, p) => a + (p.cutA ? 1 : 0) + (p.cutB ? 1 : 0), 0);
const dims = e.type === 'box'
? { bottom: [[len, w, area]], side: [[innerLen, h]], ends: Array.from({ length: cuts }, () => [w, h]) }
: { top: [[len, w, area]], face: [[innerLen, h]], wall: [[len, h]] };
e.fin = []; e.finLin = 0; e.finArea = 0;
CEIL_FACES[e.type].forEach(f => {
if (!ceilFaceOn(el, f)) return;
const pieces = (dims[f.key] || []).map(([a, b, ar]) => ceilFacePiece(a, b, ar)).filter(Boolean);
if (!pieces.length) return;
const lin = pieces.reduce((a, p) => a + (p.lin || 0), 0), ar = pieces.reduce((a, p) => a + (p.area || 0), 0);
if (pieces.some(p => p.min)) out.finMin = true;
e.finLin += lin; e.finArea += ar;
const n = pieces.length;
e.fin.push(`${f.label.toLowerCase()} ${n > 1 ? `${n} × ${pieces[0].txt}` : pieces[0].txt}${ar ? ' м²' : ''}`);
});
out.finLin += e.finLin; out.finArea += e.finArea;
const finTxt = e.fin.length
? `; обработка: ${e.fin.join(' + ')} = ${[e.finLin ? `${mFmt(e.finLin)} пог. м` : '', e.finArea ? `${mFmt(e.finArea)} м²` : ''].filter(Boolean).join(' + ')}`
: '';
if (e.type === 'box') {
out.box += len;
e.line = `${code} короб${where ? ' ' + where : ''} ${size}: длина ${mFmt(len)} пог. м${finTxt}${lightTxt}`;
} else {
out.niche += len;
e.line = `${code} закарнизная ниша${where ? ' ' + where : ''} ${size}: ${mFmt(len)} пог. м${finTxt}${lightTxt}`;
}
out.strips += area;
out.list.push(e);
});
return out;
}

/* ---------- ниши в стенах: под окнами (для батарей) и просто в стене (под ТВ и т. п.) ---------- */
// measure.radNiches = [{
//   underOp: номер окна или балконного блока — ниша под окном, по его центру;
//   wall, off, from: стена и отступ от угла А или Б (пусто — по центру) — ниша просто в стене;
//   w: ширина (у ниши под окном пусто — как окно), h: высота, d: глубина,
//   gap: отступ вниз от подоконника (у ниши под окном), y0: низ от пола,
//   sides: { ключ: вкл/выкл } }].
// Стена в нише уже входит в площадь стен (она просто глубже), поэтому отдельно
// считаются только стороны ниши.
const RAD_FACES = [
{ key: 'sides', label: 'Боковины', on: true },
{ key: 'top', label: 'Верх', on: true },
{ key: 'bottom', label: 'Низ', on: true },
{ key: 'back', label: 'Стена в нише', on: false }
];
const radUnder = el => !!el && Number.isInteger(el.underOp);
const radCode = (list, idx) => {
const u = radUnder(list[idx]);
return (u ? 'НБ-' : 'НС-') + list.slice(0, idx + 1).filter(x => radUnder(x) === u).length;
};
const radFaceOn = (el, f) => el.sides && typeof el.sides[f.key] === 'boolean' ? el.sides[f.key] : f.on;
// число из поля, где 0 — тоже значение; пусто — NaN
const radOpt = v => { const t = String(v == null ? '' : v).trim(); if (t === '') return NaN; const x = evalMeasureExpr(t); return isFinite(x) && x >= 0 ? x : NaN; };
// окна, под которыми бывает ниша: окна и балконные блоки с шириной
const radOpOk = o => !!o && o.type !== 'door' && openingWidth(o) > 0;
function radOp(m, el) {
const o = radUnder(el) ? (Array.isArray(m.openings) ? m.openings : [])[el.underOp] : null;
return radOpOk(o) ? o : null;
}
const radWall = (m, el) => !radUnder(el) && Number.isInteger(el.wall) && el.wall >= 0 && el.wall < (m.walls || []).length ? el.wall : null;
// Где ниша: стена, [начало, конец] вдоль стены (если известно), низ и верх от пола
function radNicheGeom(m, el) {
const y0 = radOpt(el.y0), hIn = mNum(el.h);
let w, top, bottom, span = null, wall = null, guess = false, o = null, off = null;
if (radUnder(el)) {
o = radOp(m, el);
if (!o) return null;
wall = typeof o.wall === 'number' ? o.wall : null;
const v = openingVert(o, (wall != null ? wallHeightOf(m, wall) : mNum(m.height)) || 2.7);
guess = !!v.guess;
w = mNum(el.w) || mNum(o.w);              // у балконного блока — под оконной частью
// верх — подоконник минус отступ; низ — от пола, или верх минус высота, или пол
const lim = Math.max(0, v.y0 - (radOpt(el.gap) || 0));
bottom = isFinite(y0) ? y0 : (hIn ? lim - hIn : 0);
top = isFinite(y0) && hIn ? Math.min(lim, y0 + hIn) : lim;
const L = wall != null ? mNum((m.walls || [])[wall]) : 0;
if (L > 0) {
const [a0, a1] = openingSpan(o, L);
const [c0, c1] = o.type === 'balcony' ? balconyParts(o, a0, a1).win : [a0, a1];
const c = (c0 + c1) / 2;
span = [Math.max(0, c - w / 2), Math.min(L, c + w / 2)];
}
} else {
w = mNum(el.w);
if (!(w > 0) || !(hIn > 0)) return null;
wall = radWall(m, el);
const Hh = (wall != null ? wallHeightOf(m, wall) : mNum(m.height)) || Infinity;
bottom = isFinite(y0) ? y0 : 0;
top = Math.min(Hh, bottom + hIn);
const L = wall != null ? mNum((m.walls || [])[wall]) : 0;
if (L > 0) {
const ww = Math.min(w, L);
const o2 = radOpt(el.off);
let a0 = (L - ww) / 2;
if (isFinite(o2)) { off = Math.min(o2, L - ww); a0 = el.from === 'end' ? L - off - ww : off; }
span = [Math.max(0, a0), Math.min(L, a0 + ww)];
}
}
bottom = Math.max(0, bottom);
if (!(w > 0) || !(top - bottom > 0.005)) return null;
return { o, w: span ? span[1] - span[0] : w, h: top - bottom, top, bottom, span, wall, guess, off };
}
// низ есть только у ниши, которая не доходит до пола
const radRaised = (m, el) => { const gm = radNicheGeom(m, el); return !!gm && gm.bottom > 0.005; };
function radNichesCompute(m) {
const out = { list: [], finLin: 0, finArea: 0, finMin: false };
const list = Array.isArray(m.radNiches) ? m.radNiches : [];
list.forEach((el, idx) => {
const gm = radNicheGeom(m, el);
if (!gm) return;
const d = mNum(el.d);
const raised = gm.bottom > 0.005;
const under = radUnder(el);
const where = under
? `под ${opCode(gm.o, el.underOp)}${gm.wall != null ? `, стена ${gm.wall + 1}` : ''}`
: gm.wall != null ? `стена ${gm.wall + 1}, ${gm.off != null ? `от угла ${el.from === 'end' ? 'Б' : 'А'} ${mFmt(gm.off)}` : 'по центру'}` : '';
const e = { idx, code: radCode(list, idx), under, where, ...gm, d, raised, fin: [], finLin: 0, finArea: 0 };
// стороны ниши — по правилу «уже метра — пог. м»
const dims = { sides: [[d, gm.h], [d, gm.h]], top: [[gm.w, d]], bottom: raised ? [[gm.w, d]] : [], back: [[gm.w, gm.h]] };
RAD_FACES.forEach(f => {
if (!radFaceOn(el, f)) return;
const pieces = (dims[f.key] || []).map(([a, b]) => ceilFacePiece(a, b)).filter(Boolean);
if (!pieces.length) return;
const lin = pieces.reduce((a, p) => a + (p.lin || 0), 0), ar = pieces.reduce((a, p) => a + (p.area || 0), 0);
if (pieces.some(p => p.min)) out.finMin = true;
e.finLin += lin; e.finArea += ar;
e.fin.push(`${f.label.toLowerCase()} ${pieces.length > 1 ? `${pieces.length} × ${pieces[0].txt}` : pieces[0].txt}${ar ? ' м²' : ''}`);
});
out.finLin += e.finLin; out.finArea += e.finArea;
const size = `${mFmt(gm.w)}×${mFmt(gm.h)}${d ? '×' + mFmt(d) : ''}`;
const finTxt = e.fin.length
? `; обработка: ${e.fin.join(' + ')} = ${[e.finLin ? `${mFmt(e.finLin)} пог. м` : '', e.finArea ? `${mFmt(e.finArea)} м²` : ''].filter(Boolean).join(' + ')}`
: (d ? '' : ' — укажите глубину');
e.line = `${e.code} ниша${where ? ` (${where})` : ''} ${size}${raised ? `, от пола ${mFmt(gm.bottom)}` : ''}${gm.guess ? ' (подоконник условно 0,8)' : ''}${finTxt}`;
out.list.push(e);
});
return out;
}

/* ---------- участки стен: плитка, фартук, панели ---------- */
// measure.parts = [{ name, l, h, wall, off, from, y0 }]: на стене — длина (пусто — вся стена),
// высота (пусто — до потолка), низ от пола и отступ от угла; проёмы внутри участка вычитаются.
// Без стены — просто длина × высота, как раньше.
const partWall = (m, p) => Number.isInteger(p.wall) && p.wall >= 0 && p.wall < (m.walls || []).length && mNum(m.walls[p.wall]) > 0 ? p.wall : null;
function partGeom(m, p) {
const wall = partWall(m, p);
if (wall == null) {
const l = mNum(p.l), h = mNum(p.h);
return l > 0 && h > 0 ? { wall: null, w: l, h, bottom: 0, top: h, span: null } : null;
}
const L = mNum(m.walls[wall]), Hh = wallHeightOf(m, wall) || 0;
const y0 = Math.max(0, radOpt(p.y0) || 0);
const hIn = mNum(p.h);
const top = hIn > 0 ? (Hh > 0 ? Math.min(Hh, y0 + hIn) : y0 + hIn) : Hh;
if (!(top - y0 > 0.005)) return null;
const lIn = mNum(p.l);
const ww = lIn > 0 ? Math.min(lIn, L) : L;
let a0 = (L - ww) / 2, off = null;
const o2 = radOpt(p.off);
if (isFinite(o2) && ww < L) { off = Math.min(o2, L - ww); a0 = p.from === 'end' ? L - off - ww : off; }
const span = [Math.max(0, a0), Math.min(L, a0 + ww)];
return { wall, L, w: span[1] - span[0], h: top - y0, bottom: y0, top, span, off, full: ww >= L - 0.005, toCeil: top >= Hh - 0.005 };
}
// окна и двери на стене, попавшие в прямоугольник [x0, x1] × [y0, y1]: площадь пересечения
function openingsInRect(m, wall, x0, x1, y0, y1) {
if (typeof openingSpan !== 'function') return 0;
const L = mNum((m.walls || [])[wall]), Hh = wallHeightOf(m, wall) || 2.7;
let a = 0;
const cut = (p0, p1, q0, q1) => Math.max(0, Math.min(x1, p1) - Math.max(x0, p0)) * Math.max(0, Math.min(y1, q1) - Math.max(y0, q0));
(m.openings || []).forEach(o => {
if (o.wall !== wall || !(openingWidth(o) > 0)) return;
const [s0, s1] = openingSpan(o, L);
const v = openingVert(o, Hh);
if (o.type === 'balcony') {
const bp = balconyParts(o, s0, s1);
a += cut(bp.door[0], bp.door[1], 0, v.door[1]) + cut(bp.win[0], bp.win[1], v.y0, v.y1);
} else a += cut(s0, s1, v.y0, v.y1);
});
return a;
}
// Узкие (меньше метра) полосы стены вокруг участков: снизу до пола, сверху до потолка,
// сбоку до угла или до соседнего участка. Полоса между двумя участками считается один раз.
function partStripsCompute(m, parts) {
const out = { list: [], len: 0, area: 0 };
const onWall = parts.filter(p => p.wall != null && p.span);
onWall.forEach(e => {
const Hh = wallHeightOf(m, e.wall) || e.top, L = e.L;
const same = onWall.filter(q => q !== e && q.wall === e.wall);
const ovX = q => Math.min(q.span[1], e.span[1]) - Math.max(q.span[0], e.span[0]) > 0.005;
const ovY = q => Math.min(q.top, e.top) - Math.max(q.bottom, e.bottom) > 0.005;
const add = (gap, len, where) => {
if (!(gap > 0.005 && gap < 1 - 1e-9 && len > 0.005)) return;
out.list.push({ wall: e.wall, label: `${e.code} ${where}`, gap, len, e, where });
out.len += minLen(len); out.area += gap * len;
};
// снизу: до пола или до участка ниже (полосу между участками считает верхний)
const below = Math.max(0, ...same.filter(q => ovX(q) && q.top <= e.bottom + 0.005).map(q => q.top));
add(e.bottom - below, e.w, 'снизу');
// сверху: только до потолка (до участка выше — посчитает он)
if (!same.some(q => ovX(q) && q.bottom >= e.top - 0.005)) add(Hh - e.top, e.w, 'сверху');
// слева: до угла или до участка левее; справа — только до угла
const left = Math.max(0, ...same.filter(q => ovY(q) && q.span[1] <= e.span[0] + 0.005).map(q => q.span[1]));
add(e.span[0] - left, e.h, 'у угла А');
if (!same.some(q => ovY(q) && q.span[0] >= e.span[1] - 0.005)) add(L - e.span[1], e.h, 'у угла Б');
});
// у угла А/Б — по развёртке; «у угла А» между участками — значит слева от участка
out.list.forEach(x => { if (x.where === 'у угла А' && x.e.span[0] - x.gap > 0.005) x.label = `${x.e.code} слева`; });
return out;
}
function partsCompute(m) {
const out = [];
(Array.isArray(m.parts) ? m.parts : []).forEach((p, idx) => {
const gm = partGeom(m, p);
if (!gm) return;
const name = String(p.name || '').trim();
const gross = gm.w * gm.h;
const ops = gm.wall != null ? openingsInRect(m, gm.wall, gm.span[0], gm.span[1], gm.bottom, gm.top) : 0;
const area = Math.max(0, gross - ops);
const where = gm.wall != null ? ` (стена ${gm.wall + 1}${gm.full ? '' : gm.off != null ? `, от угла ${p.from === 'end' ? 'Б' : 'А'} ${mFmt(gm.off)}` : ', по центру'}${gm.bottom > 0.005 ? `, от пола ${mFmt(gm.bottom)}` : ''})` : '';
const line = `${name ? name + ' ' : ''}${mFmt(gm.w)}×${mFmt(gm.h)}${where}${ops > 0.0005 ? ` − проёмы ${mFmt(ops)}` : ''} = ${mFmt(area)} м²`;
out.push({ idx, name, ...gm, gross, ops, area, line, code: 'У-' + (idx + 1) });
});
return out;
}

/* ---------- закрыто мебелью: шкафы, мебельные панели ---------- */
// measure.covers = [{ name, wall, off, from, w, h, y0, d, sideA, sideB }]:
//   wall — стена (пусто — без привязки), off/from — отступ от угла А или Б (пусто — по центру),
//   w — ширина (у стены пусто — на всю стену), h — высота (пусто — до потолка), y0 — низ от пола,
//   d — глубина; шкаф у внутреннего угла закрывает боком соседнюю стену на глубину,
//   sideA/sideB — стена за боком у угла А/Б закрыта (не обрабатываем, по умолчанию) или нет.
// За мебелью стену не обрабатываем — эта площадь вычитается из стен.
// На узкой стене (уже метра), закрытой по всей ширине, вычитается из её высоты в «Узких».
const coverCode = idx => 'М-' + (idx + 1);
const coverWall = (m, el) => Number.isInteger(el.wall) && el.wall >= 0 && el.wall < (m.walls || []).length && mNum(m.walls[el.wall]) > 0 ? el.wall : null;
const coverSideOn = (el, c) => el['side' + c] !== false;
function coverGeom(m, el) {
const wall = coverWall(m, el);
const Hh = (wall != null ? wallHeightOf(m, wall) : mNum(m.height)) || 0;
const y0 = Math.max(0, radOpt(el.y0) || 0);
const hIn = mNum(el.h);
const top = hIn > 0 ? (Hh > 0 ? Math.min(Hh, y0 + hIn) : y0 + hIn) : Hh;
const h = top - y0;
if (!(h > 0.005)) return null;
let w = mNum(el.w), span = null, off = null, L = 0, full = false;
if (wall != null) {
L = mNum(m.walls[wall]);
const ww = w > 0 ? Math.min(w, L) : L;
let a0 = (L - ww) / 2;
const o2 = radOpt(el.off);
if (isFinite(o2) && ww < L) { off = Math.min(o2, L - ww); a0 = el.from === 'end' ? L - off - ww : off; }
span = [Math.max(0, a0), Math.min(L, a0 + ww)];
w = span[1] - span[0];
full = w >= L - 0.005;
}
if (!(w > 0)) return null;
return { wall, span, off, w, h, bottom: y0, top, L, full, toCeil: !(hIn > 0) || top >= Hh - 0.005, narrow: wall != null && L < 1, d: mNum(el.d) };
}
// Соседние стены, которые шкаф у внутреннего угла закрывает боком: [{ c: 'А'|'Б', key, wall, span }]
function coverSideWalls(m, gm) {
if (!gm || gm.wall == null || !(gm.d > 0) || typeof rulerGeometry !== 'function') return [];
let g;
try { g = rulerGeometry(m); } catch (e) { return []; }
const n = g.segs.length, s = g.segs[gm.wall];
if (!s || n < 3) return [];
const o = g.orient || 1, nx = -s.dy * o, ny = s.dx * o;   // внутрь комнаты
const res = [];
const tryCorner = (key, c, j, dirX, dirY) => {
const sj = g.segs[j], Lj = mNum((m.walls || [])[j]);
if (!sj || !(Lj > 0) || j === gm.wall) return;
// соседняя стена уходит от угла внутрь комнаты — значит угол внутренний и бок шкафа к ней прижат
if (dirX * nx + dirY * ny < 0.7) return;
const dd = Math.min(gm.d, Lj);
res.push({ key, c, wall: j, span: key === 'A' ? [Lj - dd, Lj] : [0, dd], L: Lj });
};
const prev = gm.wall > 0 ? gm.wall - 1 : (g.closed ? n - 1 : -1);
const next = gm.wall < n - 1 ? gm.wall + 1 : (g.closed ? 0 : -1);
if (gm.span[0] < 0.03 && prev >= 0) tryCorner('A', 'А', prev, -g.segs[prev].dx, -g.segs[prev].dy);
if (gm.span[1] > gm.L - 0.03 && next >= 0) tryCorner('B', 'Б', next, g.segs[next].dx, g.segs[next].dy);
return res;
}
// Какую высоту угла между стеной i (её конец) и стеной j (её начало) закрывает мебель:
// угол спрятан, только если мебель вплотную к углу с обеих сторон
function coverCornerCut(m, i, j) {
const pcs = coversCompute(m).pieces;
const Li = mNum((m.walls || [])[i]);
const a = pcs.filter(p => p.wall === i && p.span[1] >= Li - 0.005);
const b = pcs.filter(p => p.wall === j && p.span[0] <= 0.005);
let best = 0;
a.forEach(pa => b.forEach(pb => { best = Math.max(best, Math.min(pa.top, pb.top) - Math.max(pa.bottom, pb.bottom)); }));
return best;
}
function coversCompute(m) {
// pieces — все закрытые куски по стенам (сам шкаф и стены за его боками) для чертежей
const out = { list: [], area: 0, narrowCut: {}, pieces: [] };
// кусок стены: площадь, а у узкой стены (закрыта по всей ширине) — минус из высоты
const addPiece = (e, wall, span, L, side) => {
const Hw = wallHeightOf(m, wall) || e.top;
const top = Math.min(e.top, Hw), h = top - e.bottom;
if (!(h > 0.005)) return null;
const w = span[1] - span[0];
const narrow = L < 1, full = w >= L - 0.005;
const pc = { idx: e.idx, code: e.code, name: e.name, wall, span, w, h, bottom: e.bottom, top, toCeil: top >= Hw - 0.005, narrow, full, side, area: 0 };
if (narrow) { if (full) out.narrowCut[wall] = (out.narrowCut[wall] || 0) + h; }
else pc.area = w * h;
out.pieces.push(pc);
return pc;
};
(Array.isArray(m.covers) ? m.covers : []).forEach((el, idx) => {
const gm = coverGeom(m, el);
if (!gm) return;
const name = String(el.name || '').trim();
const e = { idx, code: coverCode(idx), name, ...gm, area: 0, sides: [] };
const where = gm.wall != null ? `стена ${gm.wall + 1}${gm.full ? ', вся' : gm.off != null ? `, от угла ${el.from === 'end' ? 'Б' : 'А'} ${mFmt(gm.off)}` : ', по центру'}` : '';
const size = `${mFmt(gm.w)}×${mFmt(gm.h)}${gm.d ? '×' + mFmt(gm.d) : ''}${gm.bottom > 0.005 ? `, от пола ${mFmt(gm.bottom)}` : ''}`;
const parts = [];
if (gm.wall != null) {
const pc = addPiece(e, gm.wall, gm.span, gm.L, false);
if (pc) {
e.area += pc.area;
parts.push(pc.narrow ? (pc.full ? `узкая стена: минус ${mFmt(pc.h)} из высоты в «Узких»` : 'узкая стена закрыта не по всей ширине — не вычитается') : `${mFmt(pc.area)} м²`);
}
} else {
e.area = gm.w * gm.h;
parts.push(`${mFmt(e.area)} м²`);
}
coverSideWalls(m, gm).forEach(sd => {
const on = coverSideOn(el, sd.key);
const side = { ...sd, on, area: 0 };
if (on) {
const pc = addPiece(e, sd.wall, sd.span, sd.L, true);
if (pc) {
side.area = pc.area; side.narrow = pc.narrow;
e.area += pc.area;
parts.push(`бок у угла ${sd.c} — стена ${sd.wall + 1} ${pc.narrow ? (pc.full ? `(узкая, минус ${mFmt(pc.h)} из высоты)` : '(узкая, не вычитается)') : `${mFmt(pc.span[1] - pc.span[0])}×${mFmt(pc.h)} = ${mFmt(pc.area)} м²`}`);
}
} else parts.push(`бок у угла ${sd.c} — стена ${sd.wall + 1} обрабатывается`);
e.sides.push(side);
});
out.area += e.area;
e.line = `${e.code}${name ? ' ' + name : ''}${where ? ` (${where})` : ''} ${size}: ${parts.join(', ')}${parts.length > 1 && e.area > 0 ? ` — всего ${mFmt(e.area)} м²` : ''}`;
out.list.push(e);
});
return out;
}

/* ---------- узкие места у проёмов (режим «без вычета проёмов») ---------- */
// У каждого проёма на стене смотрим, сколько до угла, потолка, пола и соседнего
// проёма. Меньше метра (но не вплотную) — добавляем погонные метры вдоль проёма:
// сбоку — высота проёма с той стороны, сверху и под окном — ширина.
// Простенок между двумя проёмами считается один раз.
function openStripsCompute(m) {
const out = { total: 0, pieces: [], loose: [], min: false };
const ops = (Array.isArray(m.openings) ? m.openings : []).map((o, oi) => ({ o, oi }))
.filter(({ o }) => openingWidth(o) > 0 && (o.type === 'balcony' ? winH(o) > 0 && mNum(o.dh) > 0 : mNum(o.h) > 0));
if (!ops.length || typeof openingSpan !== 'function') return out;
const add = (label, len) => {
if (!(len > 0)) return;
out.pieces.push({ label, len });
out.total += minLen(len);
if (len < 1) out.min = true;
};
const near = d => d > 0.0005 && d < 1;
ops.filter(({ o }) => typeof o.wall !== 'number').forEach(({ o, oi }) => out.loose.push(opCode(o, oi)));
const byWall = new Map();
ops.filter(({ o }) => typeof o.wall === 'number').forEach(x => {
const L = mNum((m.walls || [])[x.o.wall]);
if (!(L > 0)) { out.loose.push(opCode(x.o, x.oi)); return; }
if (!byWall.has(x.o.wall)) byWall.set(x.o.wall, []);
byWall.get(x.o.wall).push(x);
});
byWall.forEach((list, wi) => {
const L = mNum(m.walls[wi]);
const Hw = wallHeightOf(m, wi);
const items = list.map(({ o, oi }) => {
const [a0, a1] = openingSpan(o, L);
const v = openingVert(o, Hw);
// высота края проёма слева и справа (у балконного блока — дверь или окно)
let hl = v.y1 - v.y0, hr = hl;
if (o.type === 'balcony') {
const doorLeft = o.side !== 'end';
hl = doorLeft ? mNum(o.dh) : winH(o);
hr = doorLeft ? winH(o) : mNum(o.dh);
}
return { o, oi, a0, a1, v, hl, hr, code: opCode(o, oi) };
}).sort((a, b) => a.a0 - b.a0);
// боковые простенки: от угла до проёма, между проёмами, от проёма до угла
let prevEnd = 0, prev = null;
items.forEach(it => {
const gap = it.a0 - prevEnd;
if (near(gap)) {
if (prev) add(`${prev.code}/${it.code} простенок`, Math.max(prev.hr, it.hl));
else add(`${it.code} слева`, it.hl);
}
if (it.a1 >= prevEnd) { prevEnd = it.a1; prev = it; }
});
if (prev && near(L - prevEnd)) add(`${prev.code} справа`, prev.hr);
// над проёмом — до потолка, под окном — до пола
items.forEach(it => {
if (Hw > 0 && near(Hw - it.v.y1)) add(`${it.code} сверху`, it.a1 - it.a0);
if (it.o.type !== 'door' && near(it.v.y0)) {
const w = it.o.type === 'balcony' ? mNum(it.o.w) : it.a1 - it.a0;
add(`${it.code} снизу${it.v.guess ? ' (подоконник условно 0,8)' : ''}`, w);
}
});
});
return out;
}

/* ---------- углы ---------- */
// Что можно отметить на вкладке «Углы». Длины — с других вкладок:
// углы стен — по высоте, углы откосов — по контуру проёма, стыки — по периметру,
// ниши и короба — по их рёбрам. Каждый кусок короче метра — за 1 пог. м.
/* ---------- откосы проёма: какие стороны обрабатываются ---------- */
// o.sl = { a, b, top, sill } (балконный блок: { door, win, under, top }) — вкл/выкл.
// Не задано — по умолчанию: боковые и верх — да, низ окна (под подоконником) — нет;
// сторона впритык к углу стены или к потолку (проём на стене) — нет, откоса там нет.
function slopeSides(m, o) {
const isB = o.type === 'balcony';
const w = mNum(o.w), h = winH(o), dw = mNum(o.dw), dh = mNum(o.dh);
let touch = {};
if (typeof o.wall === 'number' && typeof openingSpan === 'function') {
const L = mNum((m.walls || [])[o.wall]), Hh = wallHeightOf(m, o.wall);
if (L > 0) {
const [a0, a1] = openingSpan(o, L);
const v = openingVert(o, Hh || 2.7);
const atA = a0 < 0.02, atB = a1 > L - 0.02, atTop = Hh > 0 && (isB ? Math.max(v.y1, dh) : v.y1) > Hh - 0.02;
// у балконного блока дверь у угла А (side start) или Б
const doorAtA = o.side !== 'end';
touch = isB ? { door: doorAtA ? atA : atB, win: doorAtA ? atB : atA, top: atTop } : { a: atA, b: atB, top: atTop };
}
}
const list = isB
? [{ key: 'door', label: 'стойка у двери', len: dh }, { key: 'win', label: 'стойка у окна', len: h }, { key: 'under', label: 'под окном', len: Math.max(0, dh - h) }, { key: 'top', label: 'верх', len: w + dw }]
: [{ key: 'a', label: 'у угла А', len: mNum(o.h) }, { key: 'b', label: 'у угла Б', len: mNum(o.h) }, { key: 'top', label: 'верх', len: w },
...(o.type === 'door' ? [] : [{ key: 'sill', label: 'низ (под подоконником)', len: w, defOff: true }])];
const sl = o.sl && typeof o.sl === 'object' ? o.sl : {};
return list.filter(x => x.len > 0.0005).map(x => {
const t = !!touch[x.key];
const on = typeof sl[x.key] === 'boolean' ? sl[x.key] : !(t || x.defOff);
return { ...x, touch: t, on };
});
}
function cornerItemsList(m, r) {
const items = [];
const H = mNum(m.height);
let g = null;
try { if (typeof rulerGeometry === 'function' && Array.isArray(m.walls) && m.walls.length >= 2) g = rulerGeometry(m); } catch (e) { g = null; }
// углы стен: внутренние и наружные — по направлению поворота
if (g) {
const n = g.segs.length, o = g.orient || 1;
g.segs.forEach((q, i) => {
const j = i + 1 < n ? i + 1 : (g.closed ? 0 : -1);
if (j < 0) return;
const q2 = g.segs[j];
if (!(q.len > 0) || !(q2.len > 0)) return;
const c = q.dx * q2.dy - q.dy * q2.dx;
if (Math.abs(c) < 0.02) return;                    // на одной прямой — угла нет
const hFull = Math.min(wallHeightOf(m, i) || H, wallHeightOf(m, j) || H);
// угол за шкафом (мебель с обеих сторон угла) не обрабатываем — минус закрытая высота
const cut = typeof coverCornerCut === 'function' ? coverCornerCut(m, i, j) : 0;
const hh = hFull > 0 ? Math.max(0, hFull - cut) : 0;
const hidden = hFull > 0 && hh < 0.005;
items.push({ key: 'wc' + i, group: 'walls', kind: c * o > 0 ? 'in' : 'out', label: `${i + 1}–${j + 1}${hidden ? ' (за мебелью)' : ''}`, pieces: hh > 0.005 ? [hh] : [], def: true, noLen: !(hFull > 0), hidden, wall: i });
});
}
// углы откосов: наружные (откос — стена) и примыкание к раме
(Array.isArray(m.openings) ? m.openings : []).forEach((o, oi) => {
const w = mNum(o.w), h = winH(o), dw = mNum(o.dw), dh = mNum(o.dh), cnt = Math.max(1, Math.round(mCount(o.n)));
const ok = o.type === 'balcony' ? w > 0 && h > 0 && dw > 0 && dh > 0 : w > 0 && mNum(o.h) > 0;
if (!ok) return;
const one = slopeSides(m, o).filter(x => x.on).map(x => x.len);
if (!one.length) return;
const pieces = [];
for (let k = 0; k < cnt; k++) pieces.push(...one);
const code = opCode(o, oi) + (cnt > 1 ? ` ×${cnt}` : '');
items.push({ key: 'so' + oi, group: 'slopes', kind: 'out', label: code, pieces, def: o.slopes !== false });
items.push({ key: 'si' + oi, group: 'slopes', kind: 'in', label: code, pieces, def: false });
});
// стыки по периметру: стена — потолок, стена — пол (без дверных проёмов)
const lens = (Array.isArray(m.walls) ? m.walls : []).map(mNum);
if (lens.some(v => v > 0)) {
items.push({ key: 'jc', group: 'joints', kind: 'in', label: 'Стена — потолок', pieces: lens.filter(v => v > 0), def: false });
const doorsOn = wi => (m.openings || []).filter(o => o.wall === wi && (o.type === 'door' || o.type === 'balcony'))
.reduce((a, o) => a + (o.type === 'balcony' ? mNum(o.dw) : mNum(o.w)), 0);
items.push({ key: 'jf', group: 'joints', kind: 'in', label: 'Стена — пол', pieces: lens.map((v, wi) => v - doorsOn(wi)).filter(v => v > 0.0005), def: false });
}
// ниши и короба: наружные рёбра и внутренние углы
(r.ceilEls || []).forEach(e => {
const cuts = e.strips.reduce((a, p) => a + (p.cutA ? 1 : 0) + (p.cutB ? 1 : 0), 0);
const ends = [];
for (let k = 0; k < cuts; k++) { if (e.w > 0) ends.push(e.w); if (e.h > 0) ends.push(e.h); }
if (e.type === 'box') {
items.push({ key: 'eo' + e.idx, group: 'els', kind: 'out', label: e.code, pieces: [e.innerLen, ...ends], def: true });
items.push({ key: 'ei' + e.idx, group: 'els', kind: 'in', label: e.code, pieces: e.h > 0 ? [e.innerLen, e.len] : [e.len], def: false });
} else {
items.push({ key: 'eo' + e.idx, group: 'els', kind: 'out', label: e.code, pieces: [e.innerLen], def: true });
items.push({ key: 'ei' + e.idx, group: 'els', kind: 'in', label: e.code, pieces: e.h > 0 ? [e.len, e.innerLen] : [e.len], def: false });
}
});
// ниши в стенах: наружные рёбра по краю ниши и внутренние углы в глубине
(r.radNiches || []).forEach(e => {
const pieces = [e.h, e.h, e.w, ...(e.raised ? [e.w] : [])];
items.push({ key: 'ro' + e.idx, group: 'rad', kind: 'out', label: e.code, pieces, def: true });
if (e.d > 0) items.push({ key: 'ri' + e.idx, group: 'rad', kind: 'in', label: e.code, pieces, def: false });
});
const sel = m.corners && typeof m.corners === 'object' ? m.corners : {};
items.forEach(it => { it.on = typeof sel[it.key] === 'boolean' ? sel[it.key] : it.def; });
return items;
}

const CORNER_GROUPS = { walls: 'углы стен', slopes: 'откосы', joints: 'стыки', els: 'ниши и короба', rad: 'ниши в стенах' };
function cornersCompute(m, r) {
const items = cornerItemsList(m, r);
const res = { items, out: 0, in: 0, min: false, linesOut: [], linesIn: [] };
['out', 'in'].forEach(kind => {
Object.keys(CORNER_GROUPS).forEach(gk => {
const list = items.filter(it => it.on && it.kind === kind && it.group === gk && it.pieces.length);
if (!list.length) return;
let sum = 0;
const txt = list.map(it => {
it.pieces.forEach(v => { sum += minLen(v); if (v < 1) res.min = true; });
const one = it.pieces.map(fmtMin).join(' + ');
return gk === 'joints' ? `${it.label.toLowerCase()} ${one}` : `${it.label}: ${one}`;
}).join('; ');
res[kind] += sum;
(kind === 'out' ? res.linesOut : res.linesIn).push(`${CORNER_GROUPS[gk]} (${txt})`);
});
});
return res;
}

/* ---------- расчёт ---------- */
function computeMeasure(m) {
const r = { lines: {} };
const H = mNum(m.height);
// У стены может быть своя высота (мансарда, перегородка не до потолка);
// не указана — берётся общая высота помещения.
const wh = Array.isArray(m.wallHeights) ? m.wallHeights : [];
const allWalls = m.walls.map((w, i) => ({ i, l: mNum(w), h: mNum(wh[i]) })).filter(w => w.l > 0);
const cov = coversCompute(m);
const perim = allWalls.reduce((a, w) => a + w.l, 0);
r.perimeter = perim;
// Стенка уже метра — узкая полоса от пола до потолка: считается погонными
// метрами по высоте (в «Узкие»), а не квадратными в площадь стен.
// Одна стена, введённая суммой («3,2+4,1+…»), под правило не попадает — её длина больше метра.
const narrowWalls = allWalls.filter(w => w.l < 1);
const wallList = allWalls.filter(w => w.l >= 1);
r.narrowWalls = 0;
r.narrowWallsCount = narrowWalls.length;
if (narrowWalls.length) {
const byH = new Map();
let noH = 0;
narrowWalls.forEach(w => {
const hFull = w.h || H;
if (!(hFull > 0)) { noH++; return; }
// закрытая мебелью часть узкой стены не обрабатывается
const hh = Math.max(0, hFull - (cov.narrowCut[w.i] || 0));
if (!(hh > 0.005)) return;
r.narrowWalls += minLen(hh);
const key = mFmt(hh);
const e = byH.get(key) || { hh, widths: [] };
e.widths.push(w.l); byH.set(key, e);
});
const parts = [...byH.values()].map(e => `${e.widths.length > 1 ? `${e.widths.length} × ` : ''}${e.hh < 1 ? '1*' : mFmt(e.hh)}`);
r.lines.narrowWalls = `Узкие стены (уже 1 м: ${narrowWalls.map(w => mFmt(w.l)).join('; ')}) — по высоте: ${parts.join(' + ')} = ${mFmt(r.narrowWalls)} пог. м${noH ? ' · укажите высоту стен' : ''}`;
}
const common = wallList.filter(w => !w.h);
const own = wallList.filter(w => w.h);
r.wallsGross = (H > 0 ? common.reduce((a, w) => a + w.l, 0) * H : 0) + own.reduce((a, w) => a + w.l * w.h, 0);
const partsText = [];
if (common.length && H > 0) partsText.push(common.length > 1 ? `(${common.map(w => mFmt(w.l)).join(' + ')}) × ${mFmt(H)}` : `${mFmt(common[0].l)} × ${mFmt(H)}`);
own.forEach(w => partsText.push(`${mFmt(w.l)} × ${mFmt(w.h)}`));
if (partsText.length && (!common.length || H > 0)) {
r.lines.walls = `Стены: ${partsText.join(' + ')} = ${mFmt(r.wallsGross)} м²`;
} else if (allWalls.length) {
r.lines.walls = `Периметр: ${allWalls.map(w => mFmt(w.l)).join(' + ')} = ${mFmt(perim)} м · укажите высоту стен`;
}

const ops = m.openings.map(o => ({ type: o.type, w: mNum(o.w), h: winH(o), dw: mNum(o.dw), dh: mNum(o.dh), n: mCount(o.n), slopes: o.slopes !== false, src: o }))
.filter(o => o.w > 0 && o.h > 0 && o.n > 0 && (o.type !== 'balcony' || (o.dw > 0 && o.dh > 0)));
// Балконный блок: площадь окна + площадь двери
const opArea = o => o.type === 'balcony' ? o.w * o.h + o.dw * o.dh : o.w * o.h;
r.openingsArea = ops.reduce((a, o) => a + opArea(o) * o.n, 0);
if (ops.length) {
r.lines.openings = `Окна и двери: ${ops.map(o => (o.type === 'balcony'
? `балк. блок (окно ${mFmt(o.w)}×${mFmt(o.h)} + дверь ${mFmt(o.dw)}×${mFmt(o.dh)})`
: `${typeLabel(o.type)} ${mFmt(o.w)}×${mFmt(o.h)}`) + (o.n !== 1 ? `×${mFmt(o.n)}` : '')).join(' + ')} = ${mFmt(r.openingsArea)} м²`;
}
r.wallsNet = Math.max(0, r.wallsGross - r.openingsArea);
// Режим стен: «минус проёмы» (по умолчанию) или «без вычета проёмов» —
// тогда у проёмов, где до угла, потолка, пола или соседнего проёма меньше
// метра, добавляются погонные метры вдоль проёма (в «Узкие»).
r.wallsGrossMode = m.wallMode === 'gross';
r.wallsCalc = r.wallsGrossMode || !(r.openingsArea > 0) ? r.wallsGross : r.wallsNet;
if (r.wallsGross > 0 && r.openingsArea > 0) {
r.lines.net = r.wallsGrossMode
? `Проёмы не вычитаются: стены ${mFmt(r.wallsGross)} м²`
: `Стены без проёмов: ${mFmt(r.wallsGross)} − ${mFmt(r.openingsArea)} = ${mFmt(r.wallsNet)} м²`;
}
r.openStrips = 0;
if (r.wallsGrossMode) {
const st = openStripsCompute(m);
r.openStrips = st.total;
if (st.pieces.length) r.lines.openStrips = `У проёмов (меньше 1 м до сопряжения): ${st.pieces.map(p => `${p.label} ${fmtMin(p.len)}`).join(' + ')} = ${mFmt(st.total)} пог. м${st.min ? MIN_NOTE : ''}`;
if (st.loose.length) r.lines.openStripsLoose = `Не учтены (не стоят на стене): ${st.loose.join(', ')}`;
}

// За мебелью стены не обрабатываем
r.covers = cov.list;
r.coversArea = cov.area;
if (cov.list.length) r.lines.covers = `Закрыто мебелью: ${cov.list.map(e => e.line).join('; ')}`;
if (cov.area > 0 && r.wallsCalc > 0) {
const before = r.wallsCalc;
r.wallsCalc = Math.max(0, before - cov.area);
r.lines.wallsCovered = `Стены без мебели: ${mFmt(before)} − ${mFmt(cov.area)} = ${mFmt(r.wallsCalc)} м²`;
}

// Откосы — в погонных метрах: две боковины и верх,
// (2 × высота + ширина) × количество. Глубина не нужна: всё, что у́же
// метра, считается погонным метром по цене квадратного. Кусок короче
// метра всё равно считается за 1 пог. м — отмечаем такие звёздочкой.
const slopeParts = [];
r.slopesLen = 0;
r.slopesHasMin = false;
ops.filter(o => o.slopes).forEach(o => {
// Каждый откос — отдельный кусок. У окна и двери: левый + правый + верх.
// У балконного блока откосы общие: стойка у двери, стойка у окна,
// кусок под окном до пола (дверь выше окна) и общий верх.
// какие стороны обрабатываются — отмечено у проёма (впритык к стене/потолку — без откоса)
const pieces = slopeSides(m, o.src).filter(x => x.on).map(x => x.len);
if (!pieces.length) return;
if (pieces.some(v => v < 1)) r.slopesHasMin = true;
r.slopesLen += pieces.reduce((a, v) => a + minLen(v), 0) * o.n;
slopeParts.push(`${typeLabel(o.type)} (${pieces.map(fmtMin).join(' + ')})${o.n !== 1 ? ` × ${mFmt(o.n)} шт.` : ''}`);
});
if (slopeParts.length) {
r.lines.slopesLen = `Откосы: ${slopeParts.join(' + ')} = ${mFmt(r.slopesLen)} пог. м${r.slopesHasMin ? MIN_NOTE : ''}`;
}

// Участки стен: часть стены под отдельную работу (плитка до 1,5 м, фартук…)
const parts = partsCompute(m);
r.partsList = parts;
r.parts = parts.reduce((a, p) => a + p.area, 0);
if (parts.length) {
r.lines.parts = parts.length > 1 ? `Участки стен: ${parts.map(p => p.line).join('; ')} — всего ${mFmt(r.parts)} м²` : `Участки стен: ${parts[0].line}`;
}
// полосы стены уже метра между участком и полом, потолком, углом или другим участком —
// по правилу «уже метра — пог. м»: из «Стен без участков» уходят в погонные метры
const ps = partStripsCompute(m, parts);
r.partStripsList = ps.list;
r.partStrips = ps.len;
r.partStripsArea = ps.area;
if (ps.list.length) r.lines.partStrips = `Узкие полосы у участков: ${ps.list.map(x => `${x.label} ${fmtMin(x.len)}`).join(' + ')} = ${mFmt(ps.len)} пог. м${ps.list.some(x => x.len < 1) ? MIN_NOTE : ''}`;
const wallsBase = r.wallsCalc;
r.wallsMinusParts = Math.max(0, wallsBase - r.parts - ps.area);
if (parts.length && wallsBase > 0) {
r.lines.wallsMinusParts = `Стены без участков: ${mFmt(wallsBase)} − ${mFmt(r.parts)}${ps.area > 0 ? ` − узкие полосы ${mFmt(ps.area)} (в пог. м)` : ''} = ${mFmt(r.wallsMinusParts)} м²`;
}

const ceil = m.ceiling.map(c => ({ l: mNum(c.l), w: mNum(c.w) })).filter(c => c.l > 0 && c.w > 0);
r.ceiling = ceil.reduce((a, c) => a + c.l * c.w, 0);
r.ceilingAuto = false;
if (ceil.length) r.lines.ceiling = `Потолок: ${ceil.map(c => `${mFmt(c.l)}×${mFmt(c.w)}`).join(' + ')} = ${mFmt(r.ceiling)} м²`;
// Участки потолка не введены, а комната сошлась — потолок по контуру стен
// (равен площади пола). Введённые вручную участки всегда главнее.
if (!ceil.length && typeof rulerGeometry === 'function' && Array.isArray(m.walls) && m.walls.length >= 3) {
try {
const g = rulerGeometry(m);
if (g.closed) {
const pts = [[0, 0], ...g.segs.map(q => [q.x2, q.y2])];
let a2 = 0;
for (let i = 0; i < pts.length - 1; i++) a2 += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
const area = Math.abs(a2) / 2;
if (area > 0.01) {
r.ceiling = area;
r.ceilingAuto = true;
r.lines.ceiling = `Потолок по контуру стен = ${mFmt(area)} м²`;
}
}
} catch (e) { /* без чертежа — только ручной ввод */ }
}

// Закарнизные ниши и короба на потолке
const ce = ceilElsCompute(m);
r.ceilEls = ce.list;
r.ceilNiche = ce.niche;
r.ceilBox = ce.box;
r.ceilFin = ce.finLin;
r.ceilFinArea = ce.finArea;
r.ceilFinMin = ce.finMin;
r.ceilStrips = ce.strips;
r.ceilLight = ce.light;
if (ce.list.length) {
r.lines.ceilEls = ce.list.map(e => e.line).join('\n');
if (r.ceiling > 0 && ce.strips > 0) {
r.ceilingNet = Math.max(0, r.ceiling - ce.strips);
r.lines.ceilingNet = `Потолок без ниш и коробов: ${mFmt(r.ceiling)} − ${mFmt(ce.strips)} = ${mFmt(r.ceilingNet)} м²`;
}
}
if (!(r.ceilingNet >= 0)) r.ceilingNet = 0;

const nar = m.narrow.map(mNum).filter(v => v > 0);
r.narrowManual = nar.reduce((a, v) => a + minLen(v), 0);
// узкие стены из замера стен — туда же
// и узкие места у проёмов (режим «без вычета проёмов»)
r.narrow = r.narrowManual + (r.narrowWalls || 0) + (r.openStrips || 0);
const narHasMin = nar.some(v => v < 1);
if (nar.length) r.lines.narrow = `Узкие поверхности: ${nar.map(fmtMin).join(' + ')} = ${mFmt(r.narrowManual)} пог. м${narHasMin ? MIN_NOTE : ''}`;
const narParts = [r.narrowManual, r.narrowWalls || 0, r.openStrips || 0].filter(v => v > 0);
if (narParts.length > 1) r.lines.narrowTotal = `Узкие всего: ${narParts.map(mFmt).join(' + ')} = ${mFmt(r.narrow)} пог. м`;

// Ниши в стенах: под окнами и просто в стене
const rn = radNichesCompute(m);
r.radNiches = rn.list;
r.radFin = rn.finLin;
r.radFinArea = rn.finArea;
r.radFinMin = rn.finMin;
if (rn.list.length) r.lines.radNiches = rn.list.map(e => e.line).join('\n') + (rn.finMin ? MIN_NOTE : '');

// Лестница: торец и низ под покраску, плинтус на ступенях, плитка, ступени
if (typeof stairsCompute === 'function') {
const st = stairsCompute(m);
r.stairsRes = st;
r.stairSide = st.side; r.stairUnder = st.under; r.stairPlinth = st.plinth; r.stairTile = st.tile; r.stairSteps = st.steps;
if (st.list.length) r.lines.stairs = st.list.map(e => [e.line, ...e.lines].join('; ')).join('\n');
}

// Углы: наружные и внутренние, по отмеченным
const cr = cornersCompute(m, r);
r.cornerItems = cr.items;
r.cornersOut = cr.out;
r.cornersIn = cr.in;
r.corners = cr.out + cr.in;
r.cornersMin = cr.min;
if (cr.linesOut.length) r.lines.cornersOut = `Наружные углы: ${cr.linesOut.join(' + ')} = ${mFmt(cr.out)} пог. м`;
if (cr.linesIn.length) r.lines.cornersIn = `Внутренние углы: ${cr.linesIn.join(' + ')} = ${mFmt(cr.in)} пог. м`;
if (cr.out > 0 && cr.in > 0) r.lines.cornersTotal = `Углы всего: ${mFmt(cr.out)} + ${mFmt(cr.in)} = ${mFmt(r.corners)} пог. м`;

// Лепнина: карниз, плинтус, молдинги
if (typeof moldingCompute === 'function') {
const mo = moldingCompute(m);
r.mol = mo;
r.molCornice = mo.cornice ? mo.cornice.len : 0;
r.molPlinth = mo.plinth ? mo.plinth.len : 0;
r.molCeil = mo.ceilLen;
r.molWall = mo.wallLen;
// с шириной профиля — ещё отдельно: наружные рамки и линии / внутренние рамки
const profOn = Object.keys(mo.prof || {}).some(cm => Number(cm) > 0);
r.molWallOut = profOn ? mo.wallOut : 0;
r.molWallIn = profOn ? mo.wallIn : 0;
Object.keys(mo.lines).forEach(k => { r.lines['mol_' + k] = mo.lines[k]; });
}
// Плитка: стены и пол
if (typeof tileCompute === 'function') {
const t = tileCompute(m, r);
r.tile = t;
r.tileWalls = t.walls;
r.tileFloor = t.floor;
r.tileAll = t.walls + t.floor;
Object.keys(t.lines).forEach(k => { r.lines['tile_' + k] = t.lines[k]; });
}
// Укрывка: периметр примыкания и площадь плёнки
if (typeof maskCompute === 'function') {
const mk = maskCompute(m);
r.maskInfo = mk;
r.maskLen = mk.len;
r.maskArea = mk.area;
Object.keys(mk.kinds).forEach(k => { r[k] = mk.kinds[k].len; });
Object.keys(mk.lines).forEach(k => { r.lines['mask_' + k] = mk.lines[k]; });
}
return r;
}

// Что вставлять из текущей вкладки
function measureValueForTab(r, tab) {
if (tab === 'walls') {
return { value: r.wallsCalc, unit: 'м²', label: r.coversArea > 0 ? (r.openingsArea > 0 && !r.wallsGrossMode ? 'Стены без проёмов и мебели' : 'Стены без мебели') : r.wallsGrossMode && r.openingsArea > 0 ? 'Стены без вычета проёмов' : r.openingsArea > 0 ? 'Стены без проёмов' : 'Площадь стен',
text: [r.lines.walls, r.lines.openings, r.lines.net, r.lines.covers, r.lines.wallsCovered].filter(Boolean).join('\n') };
}
if (tab === 'molCornice') return { value: r.molCornice || 0, unit: 'пог. м', label: 'Карниз', text: r.lines.mol_cornice || '' };
if (tab === 'molPlinth') return { value: r.molPlinth || 0, unit: 'пог. м', label: 'Плинтус', text: r.lines.mol_plinth || '' };
if (tab === 'molCeil') return { value: r.molCeil || 0, unit: 'пог. м', label: 'Молдинг на потолке', text: r.lines.mol_ceil || '' };
if (tab === 'tileWalls') return { value: r.tileWalls || 0, unit: 'м²', label: 'Плитка: стены', text: [r.lines.tile_walls, r.lines.tile_wallsLayout, r.lines.tile_blocksWalls, r.lines.tile_edges, r.lines.tile_matWalls].filter(Boolean).join('\n') };
if (tab === 'tileFloor') return { value: r.tileFloor || 0, unit: 'м²', label: 'Плитка: пол', text: [r.lines.tile_floor, r.lines.tile_floorLayout, r.lines.tile_blocksFloor, r.lines.tile_matFloor].filter(Boolean).join('\n') };
if (tab === 'tileAll') return { value: r.tileAll || 0, unit: 'м²', label: 'Плитка: всего', text: [r.lines.tile_walls, r.lines.tile_wallsLayout, r.lines.tile_floor, r.lines.tile_floorLayout, r.lines.tile_all, r.lines.tile_blocksWalls, r.lines.tile_blocksFloor, r.lines.tile_blocks, r.lines.tile_edges, r.lines.tile_matWalls, r.lines.tile_matFloor].filter(Boolean).join('\n') };
if (tab === 'mask') return { value: r.maskLen || 0, unit: 'пог. м', label: 'Укрывка', text: [r.lines.mask_len, r.lines.mask_loose].filter(Boolean).join('\n') };
if (typeof MASK_SURFACES !== 'undefined' && MASK_SURFACES[tab]) return { value: r[tab] || 0, unit: 'пог. м', label: { maskWindows: 'Укрывка: окна', maskDoors: 'Укрывка: двери', maskCovers: 'Укрывка: мебель', maskFloor: 'Укрывка: пол', maskCeiling: 'Укрывка: потолок', maskWalls: 'Укрывка: готовые стены', maskShadow: 'Укрывка: теневые профили' }[tab], text: r.lines['mask_' + tab] || '' };
if (tab === 'maskArea') return { value: r.maskArea || 0, unit: 'м²', label: 'Укрывка плёнкой', text: r.lines.mask_area || '' };
if (tab === 'molWall') return { value: r.molWall || 0, unit: 'пог. м', label: 'Молдинг на стенах', text: [r.lines.mol_wall, r.lines.mol_wallProf].filter(Boolean).join('\n') };
if (tab === 'molWallOut' || tab === 'molWallIn') {
const cms = ((r.mol && r.mol[tab === 'molWallIn' ? 'cmIn' : 'cmOut']) || []).filter(cm => cm > 0);
const lbl = (tab === 'molWallIn' ? 'Молдинг: внутренние рамки' : 'Молдинг: наружные рамки и линии') + (cms.length === 1 ? ' ' + molCmTxt(cms[0]) : '');
return { value: r[tab] || 0, unit: 'пог. м', label: lbl, text: r.lines.mol_wallProf || '' };
}
if (tab === 'corners' || tab === 'cornersOut' || tab === 'cornersIn') {
const cmin = r.cornersMin ? MIN_NOTE : '';
if (tab === 'cornersOut') return { value: r.cornersOut, unit: 'пог. м', label: 'Углы наружные', text: (r.lines.cornersOut || '') + cmin };
if (tab === 'cornersIn') return { value: r.cornersIn, unit: 'пог. м', label: 'Углы внутренние', text: (r.lines.cornersIn || '') + cmin };
return { value: r.corners, unit: 'пог. м', label: 'Углы', text: [r.lines.cornersOut, r.lines.cornersIn, r.lines.cornersTotal].filter(Boolean).join('\n') + cmin };
}
if (tab === 'parts') return { value: r.parts, unit: 'м²', label: 'Участки стен', text: r.lines.parts || '' };
if (tab === 'partStrips') return { value: r.partStrips || 0, unit: 'пог. м', label: 'Узкие полосы у участков', text: r.lines.partStrips || '' };
if (tab === 'wallsMinus') {
return { value: r.parts > 0 ? r.wallsMinusParts : 0, unit: 'м²', label: 'Стены без участков',
text: [r.lines.walls, r.lines.openings, r.lines.net, r.lines.covers, r.lines.wallsCovered, r.lines.parts, r.lines.wallsMinusParts, r.lines.partStrips].filter(Boolean).join('\n') };
}
if (tab === 'ceiling') return { value: r.ceiling, unit: 'м²', label: 'Потолок', text: r.lines.ceiling || '' };
if (tab === 'ceilingNet') return { value: r.ceilingNet, unit: 'м²', label: 'Потолок без ниш и коробов', text: [r.lines.ceiling, r.lines.ceilEls, r.lines.ceilingNet].filter(Boolean).join('\n') };
if (tab === 'ceilNiche') return { value: r.ceilNiche, unit: 'пог. м', label: 'Закарнизные ниши', text: (r.ceilEls || []).filter(e => e.type === 'niche').map(e => e.line).join('\n') };
if (tab === 'ceilBox') return { value: r.ceilBox, unit: 'пог. м', label: 'Короба, длина', text: (r.ceilEls || []).filter(e => e.type === 'box').map(e => e.line).join('\n') };
if (tab === 'ceilLight') return { value: r.ceilLight, unit: 'пог. м', label: 'Подсветка', text: (r.ceilEls || []).filter(e => e.light).map(e => e.line).join('\n') };
if (tab === 'ceilFin') return { value: r.ceilFin, unit: 'пог. м', label: 'Ниши и короба: обработка', text: (r.ceilEls || []).filter(e => e.finLin > 0).map(e => e.line).join('\n') + (r.ceilFinMin ? MIN_NOTE : '') };
if (tab === 'ceilFinArea') return { value: r.ceilFinArea, unit: 'м²', label: 'Ниши и короба: обработка, м²', text: (r.ceilEls || []).filter(e => e.finArea > 0).map(e => e.line).join('\n') };
if (tab === 'radFin') return { value: r.radFin || 0, unit: 'пог. м', label: 'Ниши в стенах: обработка', text: (r.radNiches || []).filter(e => e.finLin > 0).map(e => e.line).join('\n') + (r.radFinMin ? MIN_NOTE : '') };
if (tab === 'radFinArea') return { value: r.radFinArea || 0, unit: 'м²', label: 'Ниши в стенах: обработка, м²', text: (r.radNiches || []).filter(e => e.finArea > 0).map(e => e.line).join('\n') };
if (tab === 'stairSide') return { value: r.stairSide || 0, unit: 'м²', label: 'Лестница: торец', text: r.lines.stairs || '' };
if (tab === 'stairUnder') return { value: r.stairUnder || 0, unit: 'м²', label: 'Лестница: низ марша', text: r.lines.stairs || '' };
if (tab === 'stairPlinth') return { value: r.stairPlinth || 0, unit: 'пог. м', label: 'Лестница: плинтус на ступенях', text: r.lines.stairs || '' };
if (tab === 'stairTile') return { value: r.stairTile || 0, unit: 'м²', label: 'Лестница: плитка на ступени', text: r.lines.stairs || '' };
if (tab === 'stairSteps') return { value: r.stairSteps || 0, unit: 'шт.', label: 'Лестница: ступени', text: r.lines.stairs || '' };
if (tab === 'slopes') return { value: r.slopesLen, unit: 'пог. м', label: 'Откосы', text: r.lines.slopesLen || '' };
if (tab === 'narrow') return { value: r.narrow, unit: 'пог. м', label: 'Узкие поверхности', text: [r.lines.narrowWalls, r.lines.narrow, r.lines.openStrips, r.lines.narrowTotal].filter(Boolean).join('\n') };
return { value: 0, unit: '', label: '', text: '' };
}

/* ---------- черновик замера ---------- */
function measureDraftKey() { return 'measureDraft:' + (currentUser || ''); }
function saveMeasureDraft() {
measureDirty = true;
if (measureTarget.kind === 'room') { if (typeof updateRoomSaveBtn === 'function') updateRoomSaveBtn(); return; }
try { localStorage.setItem(measureDraftKey(), JSON.stringify({ measure, measureTab, measureDirty })); } catch (e) { /* пусто */ }
}
function loadMeasureDraft() {
try {
const d = JSON.parse(localStorage.getItem(measureDraftKey()) || 'null');
if (d && d.measure && Array.isArray(d.measure.walls)) {
measure = d.measure; measureTab = d.measureTab || 'walls'; measureDirty = !!d.measureDirty;
return true;
}
} catch (e) { /* пусто */ }
return false;
}
function isMeasureEmpty(m) {
const r = computeMeasure(m);
return !(r.perimeter || r.openingsArea || r.ceiling || r.narrow || r.parts || mNum(m.height));
}

/* ---------- открыть / закрыть ---------- */
function openMeasure(target = { kind: 'none' }) {
measureTarget = target || { kind: 'none' };
const roomMode = measureTarget.kind === 'room';
document.getElementById('mpNewBtn').style.display = roomMode ? 'none' : '';
document.getElementById('mpSaveBtn').style.display = roomMode ? 'none' : '';
document.getElementById('mpRoomSaveBtn').style.display = roomMode ? '' : 'none';
// у помещения объект берётся из счёта — отдельный выбор не нужен
document.getElementById('mpObject').style.display = roomMode ? 'none' : '';
if (roomMode) {
if (typeof rulerResetHistory === 'function') rulerResetHistory();
// Замер помещения правится отдельно от обычного черновика замера
const room = measureTarget.roomId ? findObjectRoom(measureTarget.objectId, measureTarget.roomId) : null;
measure = room ? JSON.parse(JSON.stringify(room.measure)) : newMeasure(measureTarget.objectId);
measureTab = 'walls';
measureDirty = false;
document.getElementById('measurePanel').classList.add('open');
document.body.classList.add('measure-open');
fillMeasureObjectSelect();
document.getElementById('mpRoom').value = measure.room || '';
// у существующего помещения стартовое состояние — «сохранено»
roomSavedJson = room ? roomStateJson() : null;
updateRoomSaveBtn();
renderMeasure();
if (!room) setTimeout(() => document.getElementById('mpRoom').focus(), 50);
return;
}
if (!measure && !loadMeasureDraft()) measure = newMeasure();
const calcSelect = document.getElementById('invoiceObjectSelect');
const calcObj = calcSelect && calcSelect.value && calcSelect.value !== '__new__' ? calcSelect.value : '';
const wantObj = target.objectId || calcObj || '';
if (target.fresh && (!isMeasureEmpty(measure) && measureDirty) &&
!confirm('Начать новый замер? Текущий несохранённый замер пропадёт.')) {
// оставляем текущий
} else if (target.fresh) {
if (typeof rulerResetHistory === 'function') rulerResetHistory();
measure = newMeasure(wantObj); measureTab = 'walls'; measureDirty = false;
}
if (!measure.objectId && wantObj) measure.objectId = wantObj;
document.getElementById('measurePanel').classList.add('open');
document.body.classList.add('measure-open');
fillMeasureObjectSelect();
document.getElementById('mpRoom').value = measure.room || '';
renderMeasure();
}

function closeMeasure() {
if (typeof rulerBatchReset === 'function') rulerBatchReset();
if (cpFull) { cpFull = false; document.body.classList.remove('cp-full-open'); }
if (cnFull) { cnFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof molFull !== 'undefined' && molFull) { molFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof tileFull !== 'undefined' && tileFull) { tileFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof maskFull !== 'undefined' && maskFull) { maskFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof rlFull !== 'undefined' && rlFull) { rlFull = false; document.body.classList.remove('rl-full-open'); }
cpZoom = 1; cpPan = { x: 0, y: 0 }; cpRot = 0;
if (typeof rulerTarget !== 'undefined') { rulerTarget = null; rulerUndo = []; rulerRedo = []; rlWallDraft = null; rulerPick = null; if (typeof rlEditBase !== "undefined") rlEditBase = null; rlZoom = 1; rlPan = { x: 0, y: 0 }; rlUnderlayAdjust = false; rlLastFit = null; }
document.getElementById('measurePanel').classList.remove('ruler-open');
document.getElementById('measurePanel').classList.remove('open');
document.body.classList.remove('measure-open');
if (measureTarget.kind === 'room') {
// следующий обычный замер подхватит свой черновик
measure = null;
measureTarget = { kind: 'none' };
}
// замер открывали с плана квартиры — возвращаемся на план
if (typeof flatAfterMeasure === 'function') flatAfterMeasure();
}

function startNewMeasure() {
if (!isMeasureEmpty(measure) && measureDirty && !confirm('Начать новый замер? Текущий несохранённый замер пропадёт.')) return;
if (typeof rulerResetHistory === 'function') rulerResetHistory();
measure = newMeasure(measure.objectId);
measureTab = 'walls';
measureDirty = false;
try { localStorage.removeItem(measureDraftKey()); } catch (e) { /* пусто */ }
document.getElementById('mpRoom').value = '';
fillMeasureObjectSelect();
renderMeasure();
}

function fillMeasureObjectSelect() {
const sel = document.getElementById('mpObject');
const objs = (typeof getVisibleObjects === 'function' ? getVisibleObjects() : []).filter(o => !o.archived || o.id === measure.objectId);
sel.innerHTML = `<option value="">Без объекта (на этом телефоне)</option>` +
objs.map(o => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.name)}</option>`).join('');
sel.value = objs.some(o => o.id === measure.objectId) ? measure.objectId : '';
}

function measureTargetUnit() {
const t = measureTarget;
if (t.kind === 'service') { const s = document.getElementById(`select_unit_${t.idx}`); return s ? s.value : ''; }
if (t.kind === 'custom') { const s = document.getElementById('customItemUnit'); return s ? s.value : ''; }
if (t.kind === 'cart') { const it = invoiceCart[t.idx]; return it ? it.unit : ''; }
return '';
}

function measureTargetName() {
const t = measureTarget;
if (t.kind === 'service') { const s = (cloudData.services || [])[t.idx]; return s ? s.name : ''; }
if (t.kind === 'cart') { const it = invoiceCart[t.idx]; return it ? it.name : ''; }
if (t.kind === 'custom') { const n = document.getElementById('customItemName'); return (n && n.value.trim()) || 'своя позиция'; }
return '';
}

/* ---------- отрисовка ---------- */
function mIn(path, value, placeholder, extra = '') {
const m = /class-extra="([^"]*)"/.exec(extra);
const cls = m ? ' ' + m[1] : '';
extra = extra.replace(/class-extra="[^"]*"/, '');
return `<input class="mp-in${cls}" type="text" inputmode="decimal" autocomplete="off" data-path="${path}" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(placeholder)}" ${extra}>`;
}

function renderMeasure() {
document.querySelectorAll('#measurePanel .mp-tabs .chip').forEach(c => c.classList.toggle('active', c.dataset.tab === measureTab));
const body = document.getElementById('mpBody');
const m = measure;
let html = '';
const batch = typeof rulerBatchActive === 'function' && rulerBatchActive();
document.getElementById('measurePanel').classList.toggle('rl-batch-open', !!batch);
if (batch) html = rulerBatchHtml();
else if (measureTab === 'walls') {
html += rulerSectionHtml() + `<section class="mp-sec">
<div class="mp-sec-title">Окна и двери</div>
<div class="mp-mode" role="group" aria-label="Как считать стены">
<button type="button" class="${m.wallMode !== 'gross' ? 'on' : ''}" onclick="setWallMode('net')">Минус проёмы<small>+ откосы отдельно</small></button>
<button type="button" class="${m.wallMode === 'gross' ? 'on' : ''}" onclick="setWallMode('gross')">Без вычета проёмов<small>+ пог. м у проёмов</small></button>
</div>
${m.wallMode === 'gross' ? '<div class="mp-hint">Площадь стен — целиком. Где от проёма до угла, потолка, пола или соседнего проёма меньше 1 м, добавляются пог. м вдоль проёма (в «Узкие»). Нужна привязка проёмов к стенам.</div>' : ''}
<div class="mp-hint">«+» добавляет проём с размерами предыдущего — поправьте, если отличается.</div>
${m.openings.map((o, i) => `<div class="mp-open">
<div class="mp-open-top">
<button type="button" class="mp-type" onclick="toggleOpeningType(${i})" aria-label="Сменить тип проёма">${o.type === 'door' ? 'Дверь' : o.type === 'balcony' ? 'Балк. блок' : 'Окно'} ▾</button>
<span class="mp-open-area" id="mpOpenArea${i}"></span>
${typeof o.wall === 'number' ? `<button type="button" class="mp-tofocus" onclick="measureFocusOn('openings', ${i})" aria-label="Править на чертеже">↑ К плану</button>` : ''}
<button type="button" class="mp-del" onclick="removeMeasureRow('openings', ${i})" aria-label="Убрать проём">✕</button>
</div>
<div class="mp-dims">
<label>${o.type === 'balcony' ? 'Окно, ширина ↔' : 'Ширина ↔'}${mIn(`openings.${i}.w`, o.w, '1,4')}</label><span class="mp-x">×</span>
${o.type === 'balcony' && (hasSill(o) || !String(o.h || '').trim())
? `<label>Окно от пола ↕${mIn(`openings.${i}.sill`, o.sill, '0,9')}</label><span class="mp-x">·</span>`
: `<label>Высота ↕${mIn(`openings.${i}.h`, o.h, o.type === 'door' ? '2,1' : '1,5')}</label><span class="mp-x">×</span>`}
<label>Шт.${mIn(`openings.${i}.n`, o.n, '1', 'inputmode="numeric"')}</label>
</div>
${o.type === 'balcony' ? `<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>Дверь, ширина ↔${mIn(`openings.${i}.dw`, o.dw, '0,8')}</label><span class="mp-x">×</span>
<label>Дверь, высота до верха ↕${mIn(`openings.${i}.dh`, o.dh, '2,1')}</label>
</div>
${hasSill(o) ? `<div class="mp-hint" style="margin:6px 0 0;">Окно по высоте: <b>${mFmt(winH(o))} м</b> — до верха двери</div>` : ''}` : ''}
${m.walls.length ? `<div class="mp-place">
<label>На плане
<select onchange="setOpeningWall(${i}, this.value)">
<option value="">не показывать</option>
${m.walls.map((w, wi) => `<option value="${wi}" ${o.wall === wi ? 'selected' : ''}>стена ${wi + 1}${mNum(w) ? ' · ' + mFmt(mNum(w)) + ' м' : ''}</option>`).join('')}
</select></label>
${typeof o.wall === 'number' ? `<label>От угла ${o.from === 'end' ? 'Б' : 'А'}, м${mIn(`openings.${i}.off`, o.off, 'по центру')}</label>` : ''}
</div>` : ''}
</div>`).join('')}
${rlShape(m)
? `<div class="mp-add-loose-row">${m.openings.length ? '' : 'Окна и двери ставятся кнопками под чертежом. '}Без привязки к стене:
<button type="button" class="mp-add-loose" onclick="addOpening('window')">+ окно</button>
<button type="button" class="mp-add-loose" onclick="addOpening('door')">+ дверь</button></div>`
: `<div class="mp-add-row">
<button type="button" class="mp-add" onclick="addOpening('window')">+ Окно</button>
<button type="button" class="mp-add" onclick="addOpening('door')">+ Дверь</button>
</div>`}
<div class="mp-calc" id="mpCalcOpenings"></div>
${m.openings.length ? `<button type="button" class="mp-link-btn" onclick="setMeasureTab('slopes')">Посчитать откосы этих проёмов →</button>` : ''}
</section>
<section class="mp-sec">
<div class="mp-sec-title">Участки стен</div>
<div class="mp-hint">Часть стены под отдельную работу: плитка, фартук, мебельная или 3D-панель, акцентная стена. Укажите стену — участок встанет на развёртку, а окна и двери внутри него вычтутся. Длина пусто — вся стена, высота пусто — до потолка. Стены при этом не меняются — при выборе работы будут и «Участки», и «Стены без участков».</div>
${(m.parts || []).map((pt, i) => { const pw = partWall(m, pt); return `<div class="mp-open" data-card="parts.${i}">
<div class="mp-open-top">
<input class="mp-name-in" type="text" data-path="parts.${i}.name" value="${escapeHtml(pt.name || '')}" placeholder="У-${i + 1}: плитка, фартук, панель…" autocomplete="off">
<span class="mp-open-area" id="mpPartArea${i}"></span>
<button type="button" class="mp-tofocus" onclick="measureFocusOn('parts', ${i})" aria-label="Править под чертежом">↑ К плану</button>
<button type="button" class="mp-del" onclick="removeMeasureRow('parts', ${i})" aria-label="Убрать участок">✕</button>
</div>
${m.walls.some(w => mNum(w) > 0) ? `<div class="mp-place"><label>На стене
<select onchange="setPartWall(${i}, this.value)">
<option value="">без привязки</option>
${m.walls.map((w, k) => mNum(w) > 0 ? `<option value="${k}" ${pw === k ? 'selected' : ''}>стена ${k + 1} · ${mFmt(mNum(w))} м</option>` : '').join('')}
</select></label>
${pw != null ? `<label>От угла <button type="button" class="mp-ce-corner" onclick="togglePartFrom(${i})" aria-label="Сменить угол">${pt.from === 'end' ? 'Б' : 'А'} ⇄</button>${mIn(`parts.${i}.off`, pt.off, 'по центру')}</label>` : ''}
</div>` : ''}
<div class="mp-dims" style="margin-top:6px;">
<label>Длина ↔${mIn(`parts.${i}.l`, pt.l, pw != null ? 'вся стена' : '3,2+4,1')}</label><span class="mp-x">×</span>
<label>Высота ↕${mIn(`parts.${i}.h`, pt.h, pw != null ? 'до потолка' : '1,5')}</label><span class="mp-x">·</span>
${pw != null ? `<label>Низ от пола ↑${mIn(`parts.${i}.y0`, pt.y0, '0')}</label>` : '<span></span>'}
</div>
</div>`; }).join('')}
<div class="mp-add-row"><button type="button" class="mp-add" onclick="addMeasureRow('parts')">+ Участок стены</button></div>
<div class="mp-calc" id="mpCalcParts"></div>
</section>
${radNichesSectionHtml(m)}
${coversSectionHtml(m)}`;
} else if (measureTab === 'ceiling') {
html += `<section class="mp-sec">
<div class="mp-sec-title">Потолок</div>
<div class="mp-ceil-auto" id="mpCeilAuto"></div>
<div class="mp-hint">Сложный потолок — каждый прямоугольный участок отдельной строкой.</div>
${m.ceiling.map((c, i) => `<div class="mp-row">${mIn(`ceiling.${i}.l`, c.l, 'длина')}<span class="mp-x">×</span>${mIn(`ceiling.${i}.w`, c.w, 'ширина')}<span class="mp-row-res" id="mpCeilRes${i}"></span>${m.ceiling.length > 1 ? `<button type="button" class="mp-del" onclick="removeMeasureRow('ceiling', ${i})" aria-label="Убрать участок">✕</button>` : ''}</div>`).join('')}
<div class="mp-add-row"><button type="button" class="mp-add" onclick="addMeasureRow('ceiling')">+ Участок</button></div>
<div class="mp-calc" id="mpCalcCeiling"></div>
<button type="button" class="mp-link-btn" onclick="openFlatPrintForMeasure('ceiling')">Печать плана потолка (PDF) →</button>
</section>
${ceilElsSectionHtml(m)}`;
} else if (measureTab === 'slopes') {
// проём годится, если у него есть размеры; у балконного блока высота окна может считаться из подоконника
const valid = m.openings.map((o, i) => ({ o, i })).filter(({ o }) => o.type === 'balcony'
? mNum(o.w) > 0 && winH(o) > 0 && mNum(o.dw) > 0 && mNum(o.dh) > 0
: mNum(o.w) > 0 && mNum(o.h) > 0);
if (!valid.length) {
html += `<section class="mp-sec"><div class="mp-empty">Откосы считаются по окнам и дверям.<br>Сначала добавьте их на вкладке «Стены».</div>
<button type="button" class="mp-link-btn" onclick="setMeasureTab('walls')">← К окнам и дверям</button></section>`;
} else {
html += `<section class="mp-sec">
<div class="mp-sec-title">Какие проёмы с откосами</div>
<div class="mp-hint">Каждый откос отдельно. Отметьте, какие стороны обрабатываются: если окно стоит впритык к стене или потолку, откоса с той стороны нет — такие стороны выключены сами (для проёмов, поставленных на стену). Откос короче метра считается за 1 пог. м.</div>
${valid.map(({ o, i }) => {
const n = mCount(o.n);
let title, pieces;
if (o.type === 'balcony') {
const h = winH(o), dw = mNum(o.dw), dh = mNum(o.dh), w = mNum(o.w);
title = `Балконный блок: окно ${mFmt(w)}×${mFmt(h)} + дверь ${mFmt(dw)}×${mFmt(dh)}`;
// откосы общие: стойка у двери, стойка у окна, кусок под окном до пола, общий верх
pieces = [dh, h, Math.max(0, dh - h), w + dw].filter(v => v > 0.0005);
} else {
title = `${opCode(o, i)} ${o.type === 'door' ? 'Дверь' : 'Окно'} ширина ${mFmt(mNum(o.w))}, высота ${mFmt(mNum(o.h))}${typeof o.wall === 'number' ? ` · стена ${o.wall + 1}` : ''}`;
}
const sides = slopeSides(m, o);
pieces = sides.filter(x => x.on).map(x => x.len);
const text = pieces.length ? pieces.map(v => v < 1 ? '1*' : mFmt(v)).join(' + ') : '—';
const sum = pieces.reduce((a, v) => a + minLen(v), 0) * n;
const onAll = o.slopes !== false;
return `<div class="mp-open">
<label class="mp-check" style="margin:0;"><input type="checkbox" ${onAll ? 'checked' : ''} onchange="setOpeningSlopes(${i}, this.checked)">
<span>${title}${n !== 1 ? `, ${mFmt(n)} шт.` : ''}<br>
откосы: ${text}${n !== 1 ? ` × ${mFmt(n)}` : ''} = <b>${onAll ? mFmt(sum) : 0} пог. м</b></span></label>
${onAll ? `<div class="mp-ce-walls mp-ce-faces"><span class="mp-ce-walls-label">Обрабатываем:</span>
${sides.map(x => `<button type="button" class="mp-ce-wall${x.on ? ' on' : ''}" onclick="toggleSlopeSide(${i}, '${x.key}')" aria-pressed="${x.on}">${x.label} ${mFmt(x.len)}${x.touch ? ' · впритык' : ''}</button>`).join('')}
</div>` : ''}
</div>`;
}).join('')}
<div class="mp-calc" id="mpCalcSlopes"></div>
</section>`;
}
} else if (measureTab === 'narrow') {
html += `<section class="mp-sec">
<div class="mp-sec-title">Узкие поверхности</div>
<div class="mp-hint">Всё, что у́же метра хотя бы по одной стороне, — погонные метры. Длины складываются, кусок короче метра — за 1 пог. м.</div>
${m.narrow.map((v, i) => `<div class="mp-row"><span class="mp-row-label">${i + 1}.</span>${mIn('narrow.' + i, v, '0,00')}<span class="mp-unit">м</span>${m.narrow.length > 1 ? `<button type="button" class="mp-del" onclick="removeMeasureRow('narrow', ${i})" aria-label="Убрать">✕</button>` : ''}</div>`).join('')}
<div class="mp-add-row"><button type="button" class="mp-add" onclick="addMeasureRow('narrow')">+ Добавить</button></div>
<div class="mp-calc" id="mpCalcNarrow"></div>
</section>`;
} else if (measureTab === 'corners') {
html += cornersTabHtml(m);
} else if (measureTab === 'molding') {
html += typeof moldingTabHtml === 'function' ? moldingTabHtml(m) : '';
} else if (measureTab === 'tile') {
html += typeof tileTabHtml === 'function' ? tileTabHtml(m) : '';
} else if (measureTab === 'mask') {
html += typeof maskTabHtml === 'function' ? maskTabHtml(m) : '';
} else if (measureTab === 'stairs') {
html += typeof stairsTabHtml === 'function' ? stairsTabHtml(m) : '';
} else if (measureTab === 'history') {
html += renderMeasureHistoryHtml();
}
body.innerHTML = `<div class="mp-body-inner">${html}</div>`;
placeMeasureFocus();
updateMeasureOutputs();
}

function updateMeasureOutputs() {
if (typeof renderRulerSketch === 'function' && measureTab === 'walls') renderRulerSketch();
const r = computeMeasure(measure);
const set = (id, v) => { const el = document.getElementById(id); if (el) el.innerHTML = v; };
set('mpCalcWalls', [r.lines.walls, r.lines.narrowWalls].filter(Boolean).map(escapeHtml).join('<br>'));
set('mpCalcOpenings', [r.lines.openings, r.lines.net, r.lines.openStrips, r.lines.openStripsLoose].filter(Boolean).map(escapeHtml).join('<br>').replace(/\n/g, '<br>'));
set('mpCalcCorners', [r.lines.cornersOut, r.lines.cornersIn, r.lines.cornersTotal].filter(Boolean).map(escapeHtml).join('<br>') + (r.cornersMin ? '<br>* меньше 1 м — считается как 1 пог. м' : ''));
set('mpCalcCeiling', r.lines.ceiling ? escapeHtml(r.lines.ceiling) : '');
set('mpCeilAuto', r.ceilingAuto
? `Комната сошлась — площадь потолка посчитана по контуру стен: <b>${mFmt(r.ceiling)} м²</b>. Если потолок сложный (короба, уровни), введите участки ниже — тогда посчитается по ним.`
: '');
set('mpCalcParts', [r.lines.parts, r.lines.wallsMinusParts, r.lines.partStrips].filter(Boolean).map(escapeHtml).join('<br>'));
set('mpCalcCovers', [r.lines.covers ? r.lines.covers.replace(/; /g, '\n') : '', r.lines.wallsCovered].filter(Boolean).map(escapeHtml).join('<br>').replace(/\n/g, '<br>'));
(measure.covers || []).forEach((el, i) => {
const e = (r.covers || []).find(x => x.idx === i);
// стены за боками шкафа: кнопки появляются, когда шкаф стоит в углу и задана глубина
const sd = document.getElementById('mpCoverSides' + i);
if (sd) {
const sides = e ? e.sides : [];
sd.style.display = sides.length ? '' : 'none';
sd.innerHTML = sides.length ? `<span class="mp-ce-walls-label">За боком не обрабатываем:</span>` + sides.map(x => `<button type="button" class="mp-ce-wall${x.on ? ' on' : ''}" onclick="toggleCoverSide(${i}, '${x.key}')" aria-pressed="${x.on}">угол ${x.c} · стена ${x.wall + 1}</button>`).join('') : '';
}
set('mpCoverRes' + i, e ? (e.area > 0 ? `${mFmt(e.area)} м²` : e.narrow && e.full ? `↕ ${mFmt(e.h)}` : '—') : '');
});
set('mpCalcRad', r.lines.radNiches ? escapeHtml(r.lines.radNiches).replace(/\n/g, '<br>') : '');
(measure.radNiches || []).forEach((el, i) => {
const e = (r.radNiches || []).find(x => x.idx === i);
set('mpRadRes' + i, e ? `${mFmt(e.w)}×${mFmt(e.h)}` : '');
set('mpRadFin' + i, !e ? (radUnder(el) ? (radOp(measure, el) ? 'Ниша не помещается — проверьте подоконник от пола, отступы и высоту' : 'Выберите окно') : 'Укажите ширину и высоту ниши') : e.fin.length ? `Обработка: ${escapeHtml(e.fin.join(' + '))} = <b>${[e.finLin ? `${mFmt(e.finLin)} пог. м` : '', e.finArea ? `${mFmt(e.finArea)} м²` : ''].filter(Boolean).join(' + ')}</b>` : (e.d ? 'Обработка не считается — стороны не отмечены' : 'Укажите глубину — посчитаются стороны ниши'));
});
set('mpCalcCeilEls', [r.lines.ceilEls, r.lines.ceilingNet].filter(Boolean).map(escapeHtml).join('<br>').replace(/\n/g, '<br>'));
(measure.ceilEls || []).forEach((el, i) => {
const e = (r.ceilEls || []).find(x => x.idx === i);
set('mpCeilElRes' + i, e ? `${mFmt(e.len)} пог. м` : '');
set('mpCeilElFin' + i, e && e.fin.length ? `Обработка: ${escapeHtml(e.fin.join(' + '))} = <b>${[e.finLin ? `${mFmt(e.finLin)} пог. м` : '', e.finArea ? `${mFmt(e.finArea)} м²` : ''].filter(Boolean).join(' + ')}</b>` : (e ? 'Обработка не считается — стороны не отмечены' : ''));
const op = ceilElOp(measure, el);
if (op) {
const ext = Math.max(0, evalMeasureExpr(el.ext) || 0);
set('mpCeilElOver' + i, `Стена ${op.wall + 1}: проём ${mFmt(openingWidth(op))} + вынос 2 × ${mFmt(ext)}${e ? ` = <b>${mFmt(e.len)} м</b>` : ''}${e && Math.abs(e.len - (openingWidth(op) + 2 * ext)) > 0.001 ? ' (упирается в угол)' : ''}`);
}
});
if (measureTab === 'ceiling') renderCeilPlan();
if (measureTab === 'corners') renderCnViews(r);
if (measureTab === 'molding' && typeof updateMoldingOutputs === 'function') updateMoldingOutputs(r);
if (measureTab === 'tile' && typeof updateTileOutputs === 'function') updateTileOutputs(r);
if (measureTab === 'mask' && typeof updateMaskOutputs === 'function') updateMaskOutputs(r);
if (measureTab === 'stairs' && typeof updateStairsOutputs === 'function') updateStairsOutputs(r);
(measure.parts || []).forEach((pt, i) => {
const e = (r.partsList || []).find(x => x.idx === i);
set('mpPartArea' + i, e ? `${mFmt(e.area)} м²` : '');
});
set('mpCalcSlopes', r.lines.slopesLen ? escapeHtml(r.lines.slopesLen) : '');
set('mpCalcNarrow', [r.lines.narrowWalls, r.lines.narrow, r.lines.openStrips, r.lines.narrowTotal].filter(Boolean).map(escapeHtml).join('<br>').replace(/\n/g, '<br>'));
measure.openings.forEach((o, i) => {
const w = mNum(o.w), n = mCount(o.n);
// у балконного блока площадь — окно + дверь
const area = o.type === 'balcony' ? w * winH(o) + mNum(o.dw) * mNum(o.dh) : w * mNum(o.h);
set('mpOpenArea' + i, area > 0 && n ? `${mFmt(area * n)} м²` : '');
});
measure.ceiling.forEach((c, i) => {
const l = mNum(c.l), w = mNum(c.w);
set('mpCeilRes' + i, l && w ? `= ${mFmt(l * w)}` : '');
});
// подсветка нераспознанных значений
document.querySelectorAll('#mpBody .mp-in').forEach(el => {
el.classList.toggle('mp-bad', el.value.trim() !== '' && !isFinite(evalMeasureExpr(el.value)));
});
renderMeasureFooter(r);
}

function renderMeasureFooter(r) {
const foot = document.getElementById('mpFoot');
if (measureTab === 'history') { foot.classList.add('hidden'); return; }
foot.classList.remove('hidden');
const wallsPicks = measureWallsPicks(r);
if (measureTab === 'walls' && !wallsPicks.includes(measureWallsPick)) measureWallsPick = 'walls';
const ceilHasEls = r.ceilNiche > 0 || r.ceilBox > 0;
if (measureTab === 'ceiling' && !ceilHasEls) measureCeilPick = 'ceiling';
const effTab = measureEffTab(r);
const v = measureValueForTab(r, effTab);
let main = '', sub = '', pick = '';
if (measureTab === 'walls' && wallsPicks.length > 1 && measureTarget.kind !== 'room') {
const opt = (key, label, val, unit = '') => wallsPicks.includes(key) ? `<button type="button" class="${measureWallsPick === key ? 'active' : ''}" onclick="setWallsPick('${key}')">${label}<br><b>${mFmt(val)}</b>${unit ? ' ' + unit : ''}</button>` : '';
pick = `<div class="mp-pick">${opt('walls', 'Стены', r.wallsCalc)}${opt('parts', 'Участки', r.parts)}${opt('wallsMinus', 'Стены − участки', r.wallsMinusParts)}${opt('partStrips', 'Полосы у участков', r.partStrips, 'пог. м')}${opt('radFin', 'Ниши в стенах', r.radFin, 'пог. м')}${opt('radFinArea', 'Ниши в стенах', r.radFinArea, 'м²')}</div>`;
} else if (measureTab === 'ceiling' && ceilHasEls && measureTarget.kind !== 'room') {
const opt = (key, label, val, unit) => `<button type="button" class="${measureCeilPick === key ? 'active' : ''}" onclick="setCeilPick('${key}')">${label}<br><b>${mFmt(val)}</b> ${unit}</button>`;
pick = `<div class="mp-pick">${opt('ceiling', 'Потолок', r.ceiling, 'м²')}${r.ceilingNet > 0 ? opt('ceilingNet', 'Без ниш/коробов', r.ceilingNet, 'м²') : ''}${r.ceilNiche > 0 ? opt('ceilNiche', 'Ниши', r.ceilNiche, 'пог. м') : ''}${r.ceilBox > 0 ? opt('ceilBox', 'Короба', r.ceilBox, 'пог. м') : ''}${r.ceilFin > 0 ? opt('ceilFin', 'Обработка', r.ceilFin, 'пог. м') : ''}${r.ceilFinArea > 0 ? opt('ceilFinArea', 'Обработка', r.ceilFinArea, 'м²') : ''}${r.ceilLight > 0 ? opt('ceilLight', 'Подсветка', r.ceilLight, 'пог. м') : ''}</div>`;
} else if (measureTab === 'corners' && r.cornersOut > 0 && r.cornersIn > 0 && measureTarget.kind !== 'room') {
const opt = (key, label, val) => `<button type="button" class="${measureCornersPick === key ? 'active' : ''}" onclick="setCornersPick('${key}')">${label}<br><b>${mFmt(val)}</b> пог. м</button>`;
pick = `<div class="mp-pick">${opt('cornersOut', 'Наружные', r.cornersOut)}${opt('cornersIn', 'Внутренние', r.cornersIn)}${opt('corners', 'Все', r.corners)}</div>`;
} else if (measureTab === 'tile' && r.tileWalls > 0 && r.tileFloor > 0 && measureTarget.kind !== 'room') {
const opt = key => `<button type="button" class="${effTab === key ? 'active' : ''}" onclick="setTilePick('${key}')">${{ tileWalls: 'Стены', tileFloor: 'Пол', tileAll: 'Всего' }[key]}<br><b>${mFmt(r[key])}</b> м²</button>`;
pick = `<div class="mp-pick">${opt('tileWalls')}${opt('tileFloor')}${opt('tileAll')}</div>`;
} else if (measureTab === 'mask' && r.maskLen > 0 && r.maskArea > 0 && measureTarget.kind !== 'room') {
const opt = (key, label, unit) => `<button type="button" class="${effTab === key ? 'active' : ''}" onclick="setMaskPick('${key}')">${label}<br><b>${mFmt(r[key === 'mask' ? 'maskLen' : 'maskArea'])}</b> ${unit}</button>`;
pick = `<div class="mp-pick">${opt('mask', 'Периметр', 'пог. м')}${opt('maskArea', 'Плёнка', 'м²')}</div>`;
} else if (measureTab === 'molding' && ['molCornice', 'molPlinth', 'molCeil', 'molWall'].filter(k => r[k] > 0).length > 1 && measureTarget.kind !== 'room') {
const opt = (key, label) => r[key] > 0 ? `<button type="button" class="${effTab === key ? 'active' : ''}" onclick="setMolPick('${key}')">${label}<br><b>${mFmt(r[key])}</b> пог. м</button>` : '';
pick = `<div class="mp-pick">${opt('molCornice', 'Карниз')}${opt('molPlinth', 'Плинтус')}${opt('molCeil', 'Потолок')}${opt('molWall', 'Стены')}</div>`;
} else if (measureTab === 'stairs' && STAIR_KEYS.filter(k => r[k] > 0).length > 1 && measureTarget.kind !== 'room') {
const opt = (key, label, unit) => r[key] > 0 ? `<button type="button" class="${effTab === key ? 'active' : ''}" onclick="setStairPick('${key}')">${label}<br><b>${mFmt(r[key])}</b> ${unit}</button>` : '';
pick = `<div class="mp-pick">${opt('stairSide', 'Торец', 'м²')}${opt('stairUnder', 'Низ', 'м²')}${opt('stairPlinth', 'Плинтус', 'пог. м')}${opt('stairTile', 'Плитка', 'м²')}${opt('stairSteps', 'Ступени', 'шт.')}</div>`;
} else if (measureTab === 'walls') {
sub = r.wallsGrossMode && r.openingsArea > 0
? `Проёмы не вычитаются${r.openStrips > 0 ? ` · у проёмов ${mFmt(r.openStrips)} пог. м (в «Узких»)` : ''}`
: r.openingsArea > 0 ? `Стены ${mFmt(r.wallsGross)} − проёмы ${mFmt(r.openingsArea)} м²` : (r.perimeter ? `Периметр ${mFmt(r.perimeter)} м` : 'Введите высоту и длину стен');
if (r.coversArea > 0) sub += ` · за мебелью ${mFmt(r.coversArea)} м²`;
if (r.parts > 0) sub += ` · участки ${mFmt(r.parts)} м²`;
}
main = `${mFmt(v.value)}${v.unit ? ' ' + v.unit : ''}`;
const target = measureTarget.kind !== 'none' ? measureTargetName() : '';
document.getElementById('mpResult').innerHTML = `
<div class="mp-result-label">${escapeHtml(v.label || 'Результат')}</div>
${pick || `<div class="mp-result-main">${main}</div>`}
${sub ? `<div class="mp-result-sub">${escapeHtml(sub)}</div>` : ''}
${target ? `<div class="mp-target">→ в «${escapeHtml(target)}»</div>` : ''}`;
const btn = document.getElementById('mpPrimaryBtn');
btn.disabled = !(v.value > 0);
btn.textContent = target ? 'Вставить' : 'Скопировать';
if (measureTarget.kind === 'room') {
btn.disabled = false;
btn.textContent = measureTarget.roomId ? 'Сохранить замер' : 'Добавить помещение';
}
}

let measureWallsPick = 'walls';
const STAIR_KEYS = ['stairSide', 'stairUnder', 'stairPlinth', 'stairTile', 'stairSteps'];
// что можно вставить с вкладки «Стены»: стены, участки, обработка ниш в стенах
function measureWallsPicks(r) {
return ['walls', ...(r.parts > 0 ? ['parts', 'wallsMinus'] : []), ...(r.partStrips > 0 ? ['partStrips'] : []), ...(r.radFin > 0 ? ['radFin'] : []), ...(r.radFinArea > 0 ? ['radFinArea'] : [])];
}
function setWallsPick(p) { measureWallsPick = p; updateMeasureOutputs(); }
let measureCeilPick = 'ceiling';
function setCeilPick(p) { measureCeilPick = p; updateMeasureOutputs(); }
let measureCornersPick = 'corners';
function setCornersPick(p) { measureCornersPick = p; updateMeasureOutputs(); }
// Что вставляется с текущей вкладки, если внизу есть выбор
function measureEffTab(r) {
if (measureTab === 'walls') return measureWallsPicks(r).includes(measureWallsPick) ? measureWallsPick : 'walls';
if (measureTab === 'ceiling') return r.ceilNiche > 0 || r.ceilBox > 0 ? measureCeilPick : 'ceiling';
if (measureTab === 'corners') return r.cornersOut > 0 && r.cornersIn > 0 ? measureCornersPick : (r.cornersOut > 0 ? 'cornersOut' : r.cornersIn > 0 ? 'cornersIn' : 'corners');
if (measureTab === 'tile') {
const have = ['tileWalls', 'tileFloor', 'tileAll'].filter(k => r[k] > 0);
const pick = typeof measureTilePick === 'string' ? measureTilePick : 'tileWalls';
return have.includes(pick) && (pick !== 'tileAll' || (r.tileWalls > 0 && r.tileFloor > 0)) ? pick : (r.tileWalls > 0 ? 'tileWalls' : r.tileFloor > 0 ? 'tileFloor' : 'tileWalls');
}
if (measureTab === 'mask') {
const pick = typeof measureMaskPick === 'string' ? measureMaskPick : 'mask';
return pick === 'maskArea' && r.maskArea > 0 ? 'maskArea' : (r.maskLen > 0 || !(r.maskArea > 0) ? 'mask' : 'maskArea');
}
if (measureTab === 'molding') {
const have = ['molCornice', 'molPlinth', 'molCeil', 'molWall'].filter(k => r[k] > 0);
return have.includes(measureMolPick) ? measureMolPick : (have[0] || 'molCornice');
}
if (measureTab === 'stairs') {
const have = STAIR_KEYS.filter(k => r[k] > 0);
return typeof measureStairPick === 'string' && have.includes(measureStairPick) ? measureStairPick : (have[0] || 'stairSide');
}
return measureTab;
}

function setMeasureTab(tab) {
if (tab !== 'walls' && typeof rulerBatchReset === 'function') rulerBatchReset();
if (cpFull) cpToggleFull(false);
if (cnFull) { cnFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof molFull !== 'undefined' && molFull) { molFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof tileFull !== 'undefined' && tileFull) { tileFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof maskFull !== 'undefined' && maskFull) { maskFull = null; document.body.classList.remove('cp-full-open'); }
if (typeof rlFull !== 'undefined' && rlFull) { rlFull = false; document.body.classList.remove('rl-full-open'); }
if (typeof rulerTarget !== 'undefined' && rulerTarget) { rulerTarget = null; rlWallDraft = null; document.getElementById('measurePanel').classList.remove('ruler-open'); }
measureTab = tab;
saveMeasureDraft();
renderMeasure();
document.getElementById('mpBody').scrollTop = 0;
}

// Свайп влево или вправо по замеру — соседняя вкладка (Стены → Потолок → …).
// Не на чертежах (там жесты чертежу), не в полях ввода и не в рядах, которые
// сами листаются вбок; во весь экран и с открытой клавиатурой замера — нет.
(function () {
let sw = null;
const scrollsX = el => {
for (let e = el; e && e.id !== 'mpBody'; e = e.parentElement) {
if (e.scrollWidth > e.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
}
return false;
};
document.addEventListener('touchstart', (e) => {
sw = null;
const body = document.getElementById('mpBody');
const panel = document.getElementById('measurePanel');
if (e.touches.length !== 1 || !body || !body.contains(e.target)) return;
if (e.target.closest('.rl-sketch, .mp-ce-plan, input, textarea, select')) return;
if (panel.classList.contains('ruler-open') || document.body.classList.contains('cp-full-open') || document.body.classList.contains('rl-full-open')) return;
if (scrollsX(e.target)) return;
const t = e.touches[0];
sw = { x: t.clientX, y: t.clientY, t: Date.now() };
}, { passive: true });
document.addEventListener('touchmove', (e) => { if (sw && e.touches.length > 1) sw = null; }, { passive: true });
document.addEventListener('touchcancel', () => { sw = null; }, { passive: true });
document.addEventListener('touchend', (e) => {
if (!sw) return;
const t = e.changedTouches[0];
const dx = t.clientX - sw.x, dy = t.clientY - sw.y, dt = Date.now() - sw.t;
sw = null;
// уверенный горизонтальный жест: не короче 70 px, заметно больше вбок, чем вверх-вниз, и быстро
if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8 || dt > 700) return;
measureSwipeTab(dx < 0 ? 1 : -1);
}, { passive: true });
})();
function measureSwipeTab(dir) {
const tabs = [...document.querySelectorAll('#measurePanel .mp-tabs .chip')].filter(c => c.offsetParent !== null).map(c => c.dataset.tab);
const i = tabs.indexOf(measureTab);
const next = tabs[i + dir];
if (i < 0 || !next) return;
setMeasureTab(next);
const chip = document.querySelector(`#measurePanel .mp-tabs .chip[data-tab="${next}"]`);
if (chip && chip.scrollIntoView) chip.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
// короткий сдвиг — видно, в какую сторону перешли
const body = document.getElementById('mpBody');
body.classList.remove('mp-swipe-l', 'mp-swipe-r');
void body.offsetWidth;
body.classList.add(dir > 0 ? 'mp-swipe-l' : 'mp-swipe-r');
clearTimeout(measureSwipeTab.t);
measureSwipeTab.t = setTimeout(() => body.classList.remove('mp-swipe-l', 'mp-swipe-r'), 260);
}


/* ---------- ввод ---------- */
function setMeasurePath(path, value) {
const parts = path.split('.');
let obj = measure;
for (let i = 0; i < parts.length - 1; i++) {
const k = isNaN(parts[i]) ? parts[i] : Number(parts[i]);
if (obj[k] === undefined) obj[k] = isNaN(parts[i + 1]) ? {} : [];
obj = obj[k];
}
const last = parts[parts.length - 1];
obj[isNaN(last) ? last : Number(last)] = value;
}

document.addEventListener('input', (e) => {
const el = e.target;
if (!el.closest || !el.closest('#mpBody') || !el.dataset.path) return;
setMeasurePath(el.dataset.path, el.value);
saveMeasureDraft();
updateMeasureOutputs();
});
// При касании поле выделяется целиком — можно сразу печатать новое значение
document.addEventListener('focusin', (e) => {
const el = e.target;
if (!el.classList || !el.classList.contains('mp-in')) return;
const valueOnFocus = el.value;
try { el.select(); } catch (err) { /* пусто */ }
// На телефоне выделение иногда сбрасывается касанием — повторяем, но
// только если человек ещё ничего не начал печатать.
setTimeout(() => {
if (document.activeElement === el && el.value === valueOnFocus) { try { el.select(); } catch (err) { /* пусто */ } }
}, 0);
});
// «Ввод» на клавиатуре — к следующему полю
document.addEventListener('keydown', (e) => {
const el = e.target;
if (e.key !== 'Enter' || !el.classList || !el.classList.contains('mp-in')) return;
e.preventDefault();
const all = [...document.querySelectorAll('#mpBody .mp-in')];
const next = all[all.indexOf(el) + 1];
if (next) next.focus(); else el.blur();
});

function focusMeasurePath(path) {
const el = document.querySelector(`#mpBody [data-path="${path}"]`);
if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); }
}

function addMeasureRow(kind) {
if (kind === 'walls') {
measure.walls.push('');
if (!Array.isArray(measure.wallHeights)) measure.wallHeights = [];
measure.wallHeights[measure.walls.length - 1] = '';
}
if (kind === 'parts') {
if (!Array.isArray(measure.parts)) measure.parts = [];
const prev = measure.parts[measure.parts.length - 1];
// высота — как у предыдущего участка (обычно одинаковая)
// на стену, которая сейчас на развёртке (как ниши и мебель)
const lens = (measure.walls || []).map(mNum);
const cur = typeof rlElevWall === 'number' && lens[rlElevWall] > 0 ? rlElevWall : lens.findIndex(v => v > 0);
measure.parts.push({ name: prev ? prev.name || '' : '', l: '', h: prev ? prev.h : '', y0: '', off: '', from: 'start', ...(cur >= 0 ? { wall: cur } : {}) });
}
if (kind === 'ceiling') measure.ceiling.push({ l: '', w: '' });
if (kind === 'narrow') measure.narrow.push('');
saveMeasureDraft();
renderMeasure();
const last = measure[kind].length - 1;
// курсор — в первое поле новой строки (у потолка это длина)
focusMeasurePath(kind === 'ceiling' ? `ceiling.${last}.l` : kind === 'parts' ? `parts.${last}.${measure.parts[last].name ? 'l' : 'name'}` : `${kind}.${last}`);
}

function removeMeasureRow(kind, i) {
if (measureFocus && measureFocus.kind === kind) measureFocus = null;
measure[kind].splice(i, 1);
if (kind === 'openings') remapCeilElOpsAfterRemove(measure, i);
if (kind === 'walls' && Array.isArray(measure.wallHeights)) measure.wallHeights.splice(i, 1);
if (kind !== 'openings' && kind !== 'parts' && kind !== 'ceilEls' && kind !== 'radNiches' && kind !== 'covers' && kind !== 'blocks' && kind !== 'stairs' && measure[kind].length === 0) measure[kind].push(kind === 'ceiling' ? { l: '', w: '' } : '');
saveMeasureDraft();
renderMeasure();
}

// Новый проём — с размерами предыдущего проёма того же типа
function addOpening(type) {
const prev = [...measure.openings].reverse().find(o => o.type === type);
measure.openings.push(prev ? { ...prev } : { type, w: '', h: '', n: '1', slopes: true });
saveMeasureDraft();
renderMeasure();
const i = measure.openings.length - 1;
const el = document.querySelector(`#mpBody .mp-in[data-path="openings.${i}.w"]`);
if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); }
}

function setOpeningWall(i, v) {
const o = measure.openings[i];
if (!o) return;
if (v === '') { delete o.wall; delete o.off; } else o.wall = Number(v);
saveMeasureDraft();
renderMeasure();
}

function toggleOpeningType(i) {
const o = measure.openings[i];
o.type = o.type === 'window' || !o.type ? 'door' : o.type === 'door' ? 'balcony' : 'window';
if (o.type === 'balcony') { if (o.dw === undefined) o.dw = ''; if (o.dh === undefined) o.dh = ''; }
saveMeasureDraft();
renderMeasure();
}

function toggleSlopeSide(i, key) {
const o = measure.openings[i];
if (!o) return;
const x = slopeSides(measure, o).find(q => q.key === key);
if (!x) return;
o.sl = { ...(o.sl || {}), [key]: !x.on };
saveMeasureDraft();
renderMeasure();
}
function setOpeningSlopes(i, on) {
measure.openings[i].slopes = on;
saveMeasureDraft();
renderMeasure();
}

/* ---------- ниши в стенах: ввод ---------- */
function radNichesSectionHtml(m) {
const list = Array.isArray(m.radNiches) ? m.radNiches : [];
const ops = (m.openings || []).map((o, oi) => ({ o, oi })).filter(({ o }) => radOpOk(o));
const walls = Array.isArray(m.walls) ? m.walls : [];
const hasWalls = walls.some(w => mNum(w) > 0);
return `<section class="mp-sec">
<div class="mp-sec-title">Ниши в стенах</div>
<div class="mp-hint">Под окном (для батареи) — по центру окна, от подоконника вниз; в стене (под ТВ, полки) — где угодно на стене. Стена в нише уже входит в площадь стен, отдельно считаются боковины, верх и низ. Рёбра ниш — на вкладке «Углы».</div>
${list.map((el, i) => {
const under = radUnder(el);
const wi = radWall(m, el);
return `<div class="mp-open" data-card="radNiches.${i}">
<div class="mp-open-top">
<button type="button" class="mp-type" onclick="toggleRadKind(${i})" aria-label="Сменить: под окном или в стене">${radCode(list, i)} ${under ? 'Под окном' : 'В стене'} ▾</button>
<span class="mp-open-area" id="mpRadRes${i}"></span>
<button type="button" class="mp-tofocus" onclick="measureFocusOn('radNiches', ${i})" aria-label="Править под чертежом">↑ К плану</button>
<button type="button" class="mp-del" onclick="removeMeasureRow('radNiches', ${i})" aria-label="Убрать нишу">✕</button>
</div>
${under ? `<div class="mp-place"><label>Под окном
<select onchange="setRadOp(${i}, this.value)">
${radOp(m, el) ? '' : '<option value="" selected>выберите окно</option>'}
${ops.map(({ o, oi }) => `<option value="${oi}" ${el.underOp === oi ? 'selected' : ''}>${opCode(o, oi)} ${o.type === 'balcony' ? 'балк. блок' : 'окно'} ${mFmt(openingWidth(o))}${typeof o.wall === 'number' ? ' · стена ' + (o.wall + 1) : ''}</option>`).join('')}
</select></label></div>` : walls.length && hasWalls ? `<div class="mp-place"><label>На стене
<select onchange="setRadWall(${i}, this.value)">
<option value="">без привязки</option>
${walls.map((w, k) => mNum(w) > 0 ? `<option value="${k}" ${wi === k ? 'selected' : ''}>стена ${k + 1} · ${mFmt(mNum(w))} м</option>` : '').join('')}
</select></label>
${wi != null ? `<label>От угла <button type="button" class="mp-ce-corner" onclick="toggleRadFrom(${i})" aria-label="Сменить угол">${el.from === 'end' ? 'Б' : 'А'} ⇄</button>${mIn(`radNiches.${i}.off`, el.off, 'по центру')}</label>` : ''}
</div>` : ''}
<div class="mp-dims" style="margin-top:6px;">
<label>Ширина ↔${mIn(`radNiches.${i}.w`, el.w, under ? 'как окно' : '1,2')}</label><span class="mp-x">×</span>
<label>Высота ↕${mIn(`radNiches.${i}.h`, el.h, under ? 'по отступам' : '0,8')}</label><span class="mp-x">×</span>
<label>Глубина${mIn(`radNiches.${i}.d`, el.d, '0,1')}</label>
</div>
<div class="mp-dims mp-dims-2" style="margin-top:6px;">
${under ? `<label>Отступ от подоконника ↓${mIn(`radNiches.${i}.gap`, el.gap, '0')}</label><span class="mp-x">·</span>` : ''}
<label>Низ от пола ↑${mIn(`radNiches.${i}.y0`, el.y0, '0')}</label>${under ? '' : '<span></span><span></span>'}
</div>
${under ? '<div class="mp-hint" style="margin:4px 0 0;">Достаточно двух из трёх: высота и отступы. Пусто — от подоконника до пола.</div>' : ''}
<div class="mp-ce-walls mp-ce-faces"><span class="mp-ce-walls-label">Обрабатываем:</span>
${RAD_FACES.filter(f => f.key !== 'bottom' || radRaised(m, el)).map(f => `<button type="button" class="mp-ce-wall${radFaceOn(el, f) ? ' on' : ''}" onclick="toggleRadFace(${i}, '${f.key}')" aria-pressed="${radFaceOn(el, f)}">${f.label}</button>`).join('')}
</div>
<div class="mp-hint" style="margin:4px 0 0;" id="mpRadFin${i}"></div>
</div>`;
}).join('')}
<div class="mp-add-row">
${ops.length ? '<button type="button" class="mp-add" onclick="addRadNiches()">+ Ниши под окнами</button>' : ''}
<button type="button" class="mp-add" onclick="addRadWallNiche()">+ Ниша в стене</button>
</div>
<div class="mp-calc" id="mpCalcRad"></div>
</section>`;
}
// размеры — как у предыдущей ниши того же вида
const radPrev = under => [...(measure.radNiches || [])].reverse().find(e => radUnder(e) === under);
const radCopy = p => p ? { w: p.w || '', h: p.h || '', d: p.d || '', y0: p.y0 || '', ...(p.gap != null ? { gap: p.gap } : {}), ...(p.sides ? { sides: { ...p.sides } } : {}) } : { w: '', h: '', d: '' };
// По нише под каждым окном, у которого её ещё нет
function addRadNiches() {
if (!Array.isArray(measure.radNiches)) measure.radNiches = [];
const prev = radPrev(true);
const taken = new Set(measure.radNiches.filter(radUnder).map(e => e.underOp));
let added = 0;
(measure.openings || []).forEach((o, oi) => {
if (!radOpOk(o) || taken.has(oi)) return;
measure.radNiches.push({ underOp: oi, ...radCopy(prev) });
added++;
});
if (!added) { showAddToast('Под всеми окнами ниши уже есть'); return; }
const first = measure.radNiches.length - added;
saveMeasureDraft();
renderMeasure();
showAddToast(added === 1 ? 'Ниша под окном добавлена — укажите глубину' : `Добавлено ниш под окнами: ${added} — укажите глубину`);
focusMeasurePath(`radNiches.${first}.${prev && prev.d ? 'w' : 'd'}`);
}
// Ниша в стене — на стене, которая сейчас на развёртке
function addRadWallNiche() {
if (!Array.isArray(measure.radNiches)) measure.radNiches = [];
const lens = (measure.walls || []).map(mNum);
const cur = typeof rlElevWall === 'number' && lens[rlElevWall] > 0 ? rlElevWall : lens.findIndex(v => v > 0);
const prev = radPrev(false);
measure.radNiches.push({ ...radCopy(prev), ...(cur >= 0 ? { wall: cur } : {}), off: '', from: 'start' });
saveMeasureDraft();
renderMeasure();
focusMeasurePath(`radNiches.${measure.radNiches.length - 1}.w`);
}
function toggleRadKind(i) {
const el = (measure.radNiches || [])[i];
if (!el) return;
if (radUnder(el)) {
const o = radOp(measure, el);
delete el.underOp; delete el.gap;
if (o && typeof o.wall === 'number') el.wall = o.wall;
} else {
const oi = (measure.openings || []).findIndex(radOpOk);
if (oi < 0) { showAddToast('Окон нет — добавьте окно на вкладке «Стены»'); return; }
el.underOp = oi; delete el.wall; delete el.off;
}
saveMeasureDraft();
renderMeasure();
}
function setRadOp(i, v) {
const el = (measure.radNiches || [])[i];
if (!el || v === '') return;
el.underOp = Number(v);
saveMeasureDraft();
renderMeasure();
}
function setRadWall(i, v) {
const el = (measure.radNiches || [])[i];
if (!el) return;
if (v === '') delete el.wall; else el.wall = Number(v);
saveMeasureDraft();
renderMeasure();
}
function toggleRadFrom(i) {
const el = (measure.radNiches || [])[i];
if (!el) return;
el.from = el.from === 'end' ? 'start' : 'end';
saveMeasureDraft();
renderMeasure();
}
function toggleRadFace(i, key) {
const el = (measure.radNiches || [])[i];
const f = RAD_FACES.find(x => x.key === key);
if (!el || !f) return;
el.sides = { ...(el.sides || {}), [key]: !radFaceOn(el, f) };
saveMeasureDraft();
renderMeasure();
}

/* ---------- «+ Добавить» и правка элемента прямо под чертежом ---------- */
// Выбранная ниша, мебель или участок стены переносится карточкой сразу под
// чертёж — правишь и тут же видишь, как меняется план или развёртка.
let measureFocus = null; // { kind: 'covers' | 'radNiches' | 'parts', idx }
// Список «что добавить»: wall — стена, к которой добавляем (из клавиатуры стены)
function measureAddMenuHtml(wall, cls = '') {
const m = measure;
const hasWin = (m.openings || []).some(o => typeof radOpOk === 'function' && radOpOk(o));
const w = Number.isInteger(wall) ? wall : 'null';
return `<select class="rl-add-sel ${cls}" aria-label="Добавить" onchange="measureAddFromMenu(this.value, ${w}); this.value = ''">
<option value="">+ Добавить${Number.isInteger(wall) ? ` на стену ${wall + 1}` : ''} ▾</option>
<optgroup label="Проёмы">
<option value="window">Окно</option>
<option value="door">Дверь</option>
<option value="balcony">Балконный блок</option>
</optgroup>
<optgroup label="На стене">
<option value="radWall">Ниша в стене (ТВ, полки)</option>
${hasWin ? '<option value="radUnder">Ниши под окнами (батареи)</option>' : ''}
<option value="cover">Закрыто мебелью (шкаф, кухня)</option>
<option value="part">Участок стены (плитка, фартук)</option>
</optgroup>
</select>`;
}
function measureAddFromMenu(kind, wall) {
if (!kind) return;
if (kind === 'window' || kind === 'door' || kind === 'balcony') {
if (Number.isInteger(wall)) {
if (!rulerTarget || (rulerTarget.kind !== 'wall' && rulerTarget.kind !== 'wallH')) rulerTarget = { kind: 'wall', idx: wall };
rulerAddOpening(kind);
} else rulerStartOpening(kind);
return;
}
// остальное правится карточкой под чертежом — клавиатуру убираем
if (Number.isInteger(wall)) rlElevWall = wall;
if (rulerTarget) rulerClose();
const len = k => (Array.isArray(measure[k]) ? measure[k].length : 0);
if (kind === 'radWall') { measureFocus = { kind: 'radNiches', idx: len('radNiches') }; rlView = 'elev'; addRadWallNiche(); }
else if (kind === 'radUnder') { measureFocus = { kind: 'radNiches', idx: len('radNiches') }; rlView = 'elev'; addRadNiches(); }
else if (kind === 'cover') { measureFocus = { kind: 'covers', idx: len('covers') }; addCover(); }
else if (kind === 'part') { if (!Array.isArray(measure.parts)) measure.parts = []; measureFocus = { kind: 'parts', idx: len('parts') }; rlView = 'elev'; addMeasureRow('parts'); }
if (measureFocus && !(measure[measureFocus.kind] || [])[measureFocus.idx]) measureFocus = null;
measureFocusScroll();
}
// «↑ К плану» у карточки: перенести её под чертёж (проём — открыть на чертеже)
function measureFocusOn(kind, idx) {
const el = (measure[kind] || [])[idx];
if (!el) return;
if (kind === 'openings') {
measureFocus = null;
if (typeof el.wall === 'number') { rlView = 'plan'; rulerEdit('op', idx, 'w'); }
measureFocusScroll();
return;
}
if (rulerTarget) rulerClose();
measureFocus = { kind, idx };
let wall = null;
if ((kind === 'covers' || kind === 'parts') && Number.isInteger(el.wall)) wall = el.wall;
if (kind === 'parts' && wall != null) rlView = 'elev';
if (kind === 'radNiches') {
rlView = 'elev';
if (Number.isInteger(el.wall)) wall = el.wall;
else if (radUnder(el)) { const o = radOp(measure, el); if (o && typeof o.wall === 'number') wall = o.wall; }
}
if (wall != null) rlElevWall = wall;
renderMeasure();
measureFocusScroll();
}
function measureFocusClose() {
measureFocus = null;
renderMeasure();
}
function measureFocusScroll() {
setTimeout(() => {
const sk = document.getElementById('rlSketch');
if (sk) sk.scrollIntoView({ block: 'start', behavior: 'smooth' });
}, 30);
}
function measureFocusTitle(f) {
if (f.kind === 'covers') return `Мебель ${coverCode(f.idx)}`;
if (f.kind === 'radNiches') return `Ниша ${radCode(measure.radNiches, f.idx)}`;
if (f.kind === 'parts') return `Участок стены ${f.idx + 1}`;
return '';
}
// после отрисовки: карточку выбранного элемента — в место под чертежом
function placeMeasureFocus() {
const slot = document.getElementById('rlFocusSlot');
if (!slot) return;
slot.innerHTML = '';
slot.style.display = 'none';
const f = measureFocus;
if (!f || measureTab !== 'walls') return;
if (!(measure[f.kind] || [])[f.idx]) { measureFocus = null; return; }
const card = document.querySelector(`#mpBody [data-card="${f.kind}.${f.idx}"]`);
if (!card) return;
const ph = document.createElement('div');
ph.className = 'mp-focus-ph';
ph.innerHTML = `${escapeHtml(measureFocusTitle(f))} — правится под чертежом <button type="button" onclick="measureFocusScroll()">↑ К плану</button>`;
card.parentNode.insertBefore(ph, card);
slot.innerHTML = `<div class="rl-focus-head"><span>${escapeHtml(measureFocusTitle(f))}</span><button type="button" onclick="measureFocusClose()">Готово ✓</button></div>`;
slot.appendChild(card);
slot.style.display = '';
}

/* ---------- закрыто мебелью: ввод ---------- */
function coversSectionHtml(m) {
const list = Array.isArray(m.covers) ? m.covers : [];
const walls = Array.isArray(m.walls) ? m.walls : [];
const hasWalls = walls.some(w => mNum(w) > 0);
return `<section class="mp-sec">
<div class="mp-sec-title">Закрыто мебелью</div>
<div class="mp-hint">Шкафы, кухня, мебельные панели: за ними стену не обрабатываем — площадь вычитается из стен. Ширина пусто — вся стена, высота пусто — до потолка. Если над шкафом стену делаем, укажите высоту шкафа; навесной — низ от пола. С глубиной шкаф в углу закрывает боком соседнюю стену — отметьте, обрабатываем её за боком или нет.</div>
${list.map((el, i) => {
const wi = coverWall(m, el);
return `<div class="mp-open" data-card="covers.${i}">
<div class="mp-open-top">
<input class="mp-name-in" type="text" data-path="covers.${i}.name" value="${escapeHtml(el.name || '')}" placeholder="${coverCode(i)}: шкаф, кухня, панель…" autocomplete="off">
<span class="mp-open-area" id="mpCoverRes${i}"></span>
<button type="button" class="mp-tofocus" onclick="measureFocusOn('covers', ${i})" aria-label="Править под чертежом">↑ К плану</button>
<button type="button" class="mp-del" onclick="removeMeasureRow('covers', ${i})" aria-label="Убрать">✕</button>
</div>
${hasWalls ? `<div class="mp-place"><label>На стене
<select onchange="setCoverWall(${i}, this.value)">
<option value="">без привязки</option>
${walls.map((w, k) => mNum(w) > 0 ? `<option value="${k}" ${wi === k ? 'selected' : ''}>стена ${k + 1} · ${mFmt(mNum(w))} м</option>` : '').join('')}
</select></label>
${wi != null ? `<label>От угла <button type="button" class="mp-ce-corner" onclick="toggleCoverFrom(${i})" aria-label="Сменить угол">${el.from === 'end' ? 'Б' : 'А'} ⇄</button>${mIn(`covers.${i}.off`, el.off, 'по центру')}</label>` : ''}
</div>` : ''}
<div class="mp-dims" style="margin-top:6px;">
<label>Ширина ↔${mIn(`covers.${i}.w`, el.w, wi != null ? 'вся стена' : '1,2')}</label><span class="mp-x">×</span>
<label>Высота ↕${mIn(`covers.${i}.h`, el.h, 'до потолка')}</label><span class="mp-x">×</span>
<label>Глубина${mIn(`covers.${i}.d`, el.d, '0,6')}</label>
</div>
<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>Низ от пола ↑${mIn(`covers.${i}.y0`, el.y0, '0')}</label><span></span><span></span>
</div>
<div class="mp-ce-walls mp-ce-faces" id="mpCoverSides${i}"></div>
</div>`;
}).join('')}
<div class="mp-add-row"><button type="button" class="mp-add" onclick="addCover()">+ Закрыто мебелью</button></div>
<div class="mp-calc" id="mpCalcCovers"></div>
</section>`;
}
// Новый участок — на стене, которая сейчас на развёртке, с размерами предыдущего
function addCover() {
if (!Array.isArray(measure.covers)) measure.covers = [];
const lens = (measure.walls || []).map(mNum);
const cur = typeof rlElevWall === 'number' && lens[rlElevWall] > 0 ? rlElevWall : lens.findIndex(v => v > 0);
const prev = measure.covers[measure.covers.length - 1];
measure.covers.push({ name: prev ? prev.name || '' : '', w: '', h: prev ? prev.h || '' : '', y0: '', off: '', from: 'start', ...(cur >= 0 ? { wall: cur } : {}) });
saveMeasureDraft();
renderMeasure();
focusMeasurePath(`covers.${measure.covers.length - 1}.w`);
}
function setPartWall(i, v) {
const p = (measure.parts || [])[i];
if (!p) return;
if (v === '') delete p.wall; else p.wall = Number(v);
saveMeasureDraft();
renderMeasure();
}
function togglePartFrom(i) {
const p = (measure.parts || [])[i];
if (!p) return;
p.from = p.from === 'end' ? 'start' : 'end';
saveMeasureDraft();
renderMeasure();
}
function toggleCoverSide(i, key) {
const el = (measure.covers || [])[i];
if (!el) return;
el['side' + key] = !coverSideOn(el, key);
saveMeasureDraft();
updateMeasureOutputs();
}
function setCoverWall(i, v) {
const el = (measure.covers || [])[i];
if (!el) return;
if (v === '') delete el.wall; else el.wall = Number(v);
saveMeasureDraft();
renderMeasure();
}
function toggleCoverFrom(i) {
const el = (measure.covers || [])[i];
if (!el) return;
el.from = el.from === 'end' ? 'start' : 'end';
saveMeasureDraft();
renderMeasure();
}

/* ---------- ниши и короба: ввод и мини-чертёж ---------- */
let ceilElActive = -1;   // ниша/короб, который правится касанием чертежа
function ceilElsSectionHtml(m) {
const els = Array.isArray(m.ceilEls) ? m.ceilEls : [];
const walls = Array.isArray(m.walls) ? m.walls : [];
const hasWalls = walls.some(w => mNum(w) > 0);
if (!(ceilElActive >= 0 && ceilElActive < els.length)) ceilElActive = els.length - 1;
return `<section class="mp-sec">
<div class="mp-sec-title">Ниши и короба</div>
<div class="mp-hint">Закарнизная ниша или короб из ГКЛ вдоль стен: отметьте стены, укажите ширину от стены и высоту. Попадут на чертёж и в обмерный план.</div>
${hasWalls && els.length ? `<div class="mp-ce-plan rl-sketch${cpFull ? ' full' : ''}" id="mpCeilPlan"></div>
<div class="mp-hint mp-ce-plan-hint">Касание стены на чертеже добавляет её к выделенному элементу или убирает; касание полосы — выделяет элемент.</div>` : ''}
${els.map((el, i) => {
const isBox = el.type === 'box';
const sel = new Set(Array.isArray(el.walls) ? el.walls : []);
const all = hasWalls && walls.every((w, wi) => !(mNum(w) > 0) || sel.has(wi));
const op = ceilElOp(m, el);
const one = !op && sel.size === 1 ? [...sel][0] : -1;
// проёмы, над которыми можно поставить нишу: окна и балконные блоки на стенах
const ops = (m.openings || []).map((o, oi) => ({ o, oi })).filter(({ o }) => o.type !== 'door' && typeof o.wall === 'number' && openingWidth(o) > 0);
return `<div class="mp-open mp-ce-card${i === ceilElActive ? ' active' : ''}" data-ce="${i}">
<div class="mp-open-top">
<button type="button" class="mp-type" onclick="toggleCeilElType(${i})" aria-label="Сменить: ниша или короб">${escapeHtml(ceilElCode(els, i))} ${isBox ? 'Короб' : 'Ниша'} ▾</button>
<span class="mp-open-area" id="mpCeilElRes${i}"></span>
<button type="button" class="mp-del" onclick="removeMeasureRow('ceilEls', ${i})" aria-label="Убрать">✕</button>
</div>
${!isBox && ops.length ? `<div class="mp-place mp-ce-over"><label>Над проёмом
<select onchange="setCeilElOver(${i}, this.value)">
<option value="">нет — по стенам</option>
${ops.map(({ o, oi }) => `<option value="${oi}" ${el.overOp === oi ? 'selected' : ''}>${opCode(o, oi)} ${o.type === 'balcony' ? 'балк. блок' : 'окно'} ${mFmt(openingWidth(o))} · стена ${o.wall + 1}</option>`).join('')}
</select></label></div>` : ''}
${hasWalls && !op ? `<div class="mp-ce-walls"><span class="mp-ce-walls-label">Стены:</span>
${walls.map((w, wi) => mNum(w) > 0 ? `<button type="button" class="mp-ce-wall${sel.has(wi) ? ' on' : ''}" onclick="toggleCeilElWall(${i}, ${wi})" aria-pressed="${sel.has(wi)}">${wi + 1}</button>` : '').join('')}
<button type="button" class="mp-ce-wall mp-ce-all${all ? ' on' : ''}" onclick="setCeilElAllWalls(${i})">все</button>
</div>` : ''}
<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>Ширина от стены ↔${mIn(`ceilEls.${i}.w`, el.w, isBox ? '0,3' : '0,2')}</label><span class="mp-x">×</span>
<label>${isBox ? 'Высота короба ↕' : 'Глубина ниши ↕'}${mIn(`ceilEls.${i}.h`, el.h, isBox ? '0,15' : '0,1')}</label>
</div>
${one >= 0 ? `<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>От угла <button type="button" class="mp-ce-corner" onclick="toggleCeilElFrom(${i})" aria-label="Сменить угол">${el.from === 'end' ? 'Б' : 'А'} ⇄</button>${mIn(`ceilEls.${i}.off`, el.off, '0')}</label><span class="mp-x"></span>
<label>Длина по стене ↔${mIn(`ceilEls.${i}.span`, el.span, 'до угла')}</label>
</div>
<div class="mp-hint" style="margin:4px 0 0;">Не на всю стену — укажите отступ от угла и длину. Углы А и Б отмечены на чертеже. Пусто — от угла до угла.</div>` : ''}
${op ? `<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>Вынос за проём ↔${mIn(`ceilEls.${i}.ext`, el.ext, '0,2')}</label><span></span>
<span class="mp-hint" style="margin:0;align-self:center;">с каждой стороны</span>
</div>
<div class="mp-hint" style="margin:4px 0 0;" id="mpCeilElOver${i}"></div>` : ''}
${!op && !sel.size ? `<div class="mp-dims mp-dims-2" style="margin-top:6px;">
<label>Длина, м${mIn(`ceilEls.${i}.len`, el.len, '3,2+4,1')}</label><span></span><span class="mp-hint" style="margin:0;align-self:center;">${hasWalls ? 'или отметьте стены' : 'без чертежа — длиной'}</span>
</div>` : ''}
<div class="mp-ce-walls mp-ce-faces"><span class="mp-ce-walls-label">Обрабатываем:</span>
${CEIL_FACES[isBox ? 'box' : 'niche'].filter(f => f.key !== 'ends' || ceilElPartial(el)).map(f => `<button type="button" class="mp-ce-wall${ceilFaceOn(el, f) ? ' on' : ''}" onclick="toggleCeilElFace(${i}, '${f.key}')" aria-pressed="${ceilFaceOn(el, f)}">${f.label}</button>`).join('')}
</div>
<div class="mp-hint" style="margin:4px 0 0;" id="mpCeilElFin${i}"></div>
<label class="mp-check mp-ce-light"><input type="checkbox" ${el.light ? 'checked' : ''} onchange="setCeilElLight(${i}, this.checked)"><span>С подсветкой${isBox ? ' (по внутренней кромке)' : ''}</span></label>
</div>`;
}).join('')}
<div class="mp-add-row">
<button type="button" class="mp-add" onclick="addCeilEl('niche')">+ Закарнизная ниша</button>
<button type="button" class="mp-add" onclick="addCeilEl('box')">+ Короб</button>
</div>
${(m.openings || []).some(o => o.type !== 'door' && typeof o.wall === 'number' && openingWidth(o) > 0) ? `<div class="mp-add-row"><button type="button" class="mp-add" onclick="addNichesOverWindows()">+ Ниши над окнами</button></div>` : ''}
<div class="mp-calc" id="mpCalcCeilEls"></div>
</section>`;
}

function addCeilEl(type) {
if (!Array.isArray(measure.ceilEls)) measure.ceilEls = [];
const prev = [...measure.ceilEls].reverse().find(e => e.type === type);
let walls = [];
let g = null;
try { g = rulerGeometry(measure); } catch (e) { g = null; }
if (g && g.segs.some(q => q.len > 0)) {
if (type === 'box') {
// короб — обычно по всему периметру
walls = g.segs.filter(q => q.len > 0).map(q => q.i);
} else {
// ниша — у стены с окном (если окна расставлены), иначе у самой длинной
const win = (measure.openings || []).find(o => o.type !== 'door' && typeof o.wall === 'number' && g.segs[o.wall] && g.segs[o.wall].len > 0);
const longest = g.segs.filter(q => q.len > 0).sort((a, b) => b.len - a.len)[0];
walls = [win ? win.wall : longest.i];
}
}
measure.ceilEls.push({ type, walls, w: prev ? prev.w : '', h: prev ? prev.h : '', len: '' });
ceilElActive = measure.ceilEls.length - 1;
saveMeasureDraft();
renderMeasure();
const i = measure.ceilEls.length - 1;
focusMeasurePath(`ceilEls.${i}.w`);
}

function toggleCeilElType(i) {
const el = measure.ceilEls[i];
if (!el) return;
el.type = el.type === 'box' ? 'niche' : 'box';
saveMeasureDraft();
renderMeasure();
}

function toggleCeilElWall(i, wi) {
const el = measure.ceilEls[i];
if (!el) return;
ceilElActive = i;
if (Number.isInteger(el.overOp)) { const op = ceilElOp(measure, el); delete el.overOp; el.walls = op ? [op.wall] : (el.walls || []); }
const set = new Set(Array.isArray(el.walls) ? el.walls : []);
if (set.has(wi)) set.delete(wi); else set.add(wi);
el.walls = [...set].sort((a, b) => a - b);
saveMeasureDraft();
renderMeasure();
}

function setCeilElAllWalls(i) {
const el = measure.ceilEls[i];
if (!el) return;
const idx = measure.walls.map((w, wi) => mNum(w) > 0 ? wi : -1).filter(wi => wi >= 0);
const all = idx.every(wi => (el.walls || []).includes(wi));
el.walls = all ? [] : idx;
saveMeasureDraft();
renderMeasure();
}

// Номера стен в нишах и коробах после перестройки стен: map[старый] = новый (или -1)
function remapCeilElWalls(m, map) {
if (typeof remapMoldingWalls === 'function') remapMoldingWalls(m, map);
if (typeof remapTileWalls === 'function') remapTileWalls(m, map);
if (typeof remapMaskWalls === 'function') remapMaskWalls(m, map);
// ниши в стенах на стене (не под окном): новый номер стены; стены нет — без привязки
(Array.isArray(m.radNiches) ? m.radNiches : []).forEach(el => {
if (radUnder(el) || !Number.isInteger(el.wall)) return;
const k = map[el.wall];
if (Number.isInteger(k) && k >= 0) el.wall = k; else delete el.wall;
});
[...(Array.isArray(m.covers) ? m.covers : []), ...(Array.isArray(m.parts) ? m.parts : []), ...(Array.isArray(m.blocks) ? m.blocks : []), ...(Array.isArray(m.stairs) ? m.stairs : [])].forEach(el => {
if (!Number.isInteger(el.wall)) return;
const k = map[el.wall];
if (Number.isInteger(k) && k >= 0) el.wall = k; else delete el.wall;
});
(Array.isArray(m.ceilEls) ? m.ceilEls : []).forEach(el => {
if (!Array.isArray(el.walls)) return;
el.walls = [...new Set(el.walls.map(i => map[i]).filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
});
}

function toggleCeilElFrom(i) {
const el = measure.ceilEls[i];
if (!el) return;
el.from = el.from === 'end' ? 'start' : 'end';
ceilElActive = i;
saveMeasureDraft();
renderMeasure();
}

// Ниша над проёмом: стена и длина — от проёма, вводится только вынос
function setCeilElOver(i, v) {
const el = measure.ceilEls[i];
if (!el) return;
if (v === '') {
// отвязали — остаётся на той же стене, на всю стену
const op = ceilElOp(measure, el);
delete el.overOp;
if (op) el.walls = [op.wall];
} else {
el.overOp = Number(v);
const op = ceilElOp(measure, el);
if (op) el.walls = [op.wall];
}
ceilElActive = i;
saveMeasureDraft();
renderMeasure();
if (v !== '') focusMeasurePath(`ceilEls.${i}.ext`);
}

// По нише над каждым окном и балконным блоком, у которых её ещё нет
function addNichesOverWindows() {
if (!Array.isArray(measure.ceilEls)) measure.ceilEls = [];
const prev = [...measure.ceilEls].reverse().find(e => e.type !== 'box');
const taken = new Set(measure.ceilEls.filter(e => Number.isInteger(e.overOp)).map(e => e.overOp));
let added = 0;
(measure.openings || []).forEach((o, oi) => {
if (o.type === 'door' || typeof o.wall !== 'number' || !(openingWidth(o) > 0) || taken.has(oi)) return;
measure.ceilEls.push({ type: 'niche', walls: [o.wall], overOp: oi, w: prev ? prev.w : '', h: prev ? prev.h : '', ext: prev && prev.ext != null ? prev.ext : '', light: prev ? !!prev.light : false });
added++;
});
if (!added) { showAddToast('Над всеми окнами ниши уже есть'); return; }
ceilElActive = measure.ceilEls.length - added;
saveMeasureDraft();
renderMeasure();
showAddToast(added === 1 ? 'Ниша над окном добавлена — укажите вынос' : `Добавлено ниш над окнами: ${added} — укажите вынос`);
focusMeasurePath(`ceilEls.${ceilElActive}.${prev && prev.w ? 'ext' : 'w'}`);
}

function toggleCeilElFace(i, key) {
const el = measure.ceilEls[i];
if (!el) return;
const f = CEIL_FACES[el.type === 'box' ? 'box' : 'niche'].find(x => x.key === key);
if (!f) return;
el.sides = { ...(el.sides || {}), [key]: !ceilFaceOn(el, f) };
ceilElActive = i;
saveMeasureDraft();
renderMeasure();
}

function setCeilElLight(i, on) {
const el = measure.ceilEls[i];
if (!el) return;
el.light = !!on;
saveMeasureDraft();
updateMeasureOutputs();
}

// Проём убрали: ниши над ним остаются на стене, ниши под ним убираются, номера других проёмов сдвигаются
function remapCeilElOpsAfterRemove(m, removed) {
if (Array.isArray(m.radNiches)) {
m.radNiches = m.radNiches.filter(el => !radUnder(el) || el.underOp !== removed);
m.radNiches.forEach(el => { if (radUnder(el) && el.underOp > removed) el.underOp -= 1; });
}
(Array.isArray(m.ceilEls) ? m.ceilEls : []).forEach(el => {
if (!Number.isInteger(el.overOp)) return;
if (el.overOp === removed) delete el.overOp;
else if (el.overOp > removed) el.overOp -= 1;
});
}

// Выделить элемент без перерисовки полей (чтобы не сбивать ввод)
function setCeilElActive(i) {
if (i === ceilElActive || !measure || !(measure.ceilEls || [])[i]) return;
ceilElActive = i;
document.querySelectorAll('#mpBody .mp-ce-card').forEach(c => c.classList.toggle('active', Number(c.dataset.ce) === i));
updateMeasureOutputs();
}
document.addEventListener('focusin', (e) => {
const card = e.target && e.target.closest ? e.target.closest('#mpBody .mp-ce-card') : null;
if (card) setCeilElActive(Number(card.dataset.ce));
});

// Касание стены на чертеже — добавить её к выделенному элементу или убрать
function ceilPlanWallTap(wi) {
if (cpDragged) { cpDragged = false; return; }
const els = measure.ceilEls || [];
if (!els[ceilElActive]) return;
toggleCeilElWall(ceilElActive, wi);
}
// Касание полосы: чужая — выделить элемент, своя — убрать эту стену из элемента
function ceilPlanStripTap(idx, wi) {
if (cpDragged) { cpDragged = false; return; }
if (idx !== ceilElActive) {
ceilElActive = idx;
renderMeasure();
const card = document.querySelector(`#mpBody .mp-ce-card[data-ce="${idx}"]`);
if (card) card.scrollIntoView({ block: 'nearest' });
return;
}
toggleCeilElWall(idx, wi);
}

/* ---------- чертёж потолка: приближение, перемещение, поворот, весь экран ---------- */
let cpZoom = 1, cpPan = { x: 0, y: 0 }, cpRot = 0, cpFull = false, cpDragged = false, cpLastHtml = '';
const CP_W = 340;
function cpSize(box) {
// во весь экран — по пропорциям экрана, иначе обычная рамка
if (cpFull && box && box.clientWidth > 0 && box.clientHeight > 0) return { W: CP_W, H: Math.round(CP_W * box.clientHeight / box.clientWidth) };
return { W: CP_W, H: 270 };
}
function renderCeilPlan() {
const box = document.getElementById('mpCeilPlan');
if (!box || !measure) { if (cpFull) { cpFull = false; document.body.classList.remove('cp-full-open'); } return; }
const r = computeMeasure(measure);
const { W, H } = cpSize(box);
const svg = ceilPlanSvg(measure, r, W, H);
const moved = Math.abs(cpZoom - 1) > 0.01 || Math.abs(cpPan.x) > 1 || Math.abs(cpPan.y) > 1;
const els = measure.ceilEls || [];
const act = (r.ceilEls || []).find(e => e.idx === ceilElActive);
const cap = cpFull ? `<div class="cp-caption">${act ? `Выделено: <b>${escapeHtml(act.code)}</b> ${act.type === 'box' ? 'короб' : 'ниша'} · касание стены добавляет или убирает её` : (els.length ? 'Коснитесь полосы, чтобы выделить нишу или короб' : '')}</div>` : '';
box.innerHTML = `${svg}<div class="rl-zoom cp-zoom">
<button type="button" onclick="cpZoomBy(1.6)" aria-label="Приблизить">+</button>
<button type="button" onclick="cpZoomBy(1 / 1.6)" aria-label="Отдалить">−</button>
<button type="button" onclick="cpRotate()" aria-label="Повернуть на 90°">⟳</button>
${moved ? '<button type="button" onclick="cpReset()" aria-label="Весь чертёж">⤢</button>' : ''}
<button type="button" onclick="cpToggleFull()" aria-label="${cpFull ? 'Закрыть' : 'Во весь экран'}">${cpFull ? '✕' : '⛶'}</button>
</div>${cap}`;
cpBindPanZoom(box);
}
function cpZoomBy(f) { cpZoom = Math.min(6, Math.max(0.5, cpZoom * f)); renderCeilPlan(); }
function cpReset() { cpZoom = 1; cpPan = { x: 0, y: 0 }; renderCeilPlan(); }
function cpRotate() { cpRot = (cpRot + 90) % 360; cpPan = { x: 0, y: 0 }; renderCeilPlan(); }
function cpToggleFull(on) {
cpFull = typeof on === 'boolean' ? on : !cpFull;
const box = document.getElementById('mpCeilPlan');
if (box) box.classList.toggle('full', cpFull);
document.body.classList.toggle('cp-full-open', cpFull);
renderCeilPlan();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cpFull) cpToggleFull(false); });
window.addEventListener('resize', () => { if (cpFull) renderCeilPlan(); });

// Чертежи в обычном виде не мешают листать страницу: одним пальцем по чертежу
// листается страница, двигать и приближать — двумя пальцами (или во весь экран,
// там один палец двигает). Колесо мыши листает страницу; приближает — с Ctrl
// (так же шлёт щипок тачпада) или во весь экран.
const pzFull = box => box.classList.contains('full');
const pzOneFingerPan = (box, e) => e.pointerType !== 'touch' || pzFull(box);
const pzWheelZoom = (box, e) => e.ctrlKey || pzFull(box);
let pzHintAt = 0;
function pzHint(dx, dy) {
// подсказка — только когда тянут вбок (вверх-вниз страница и так листается)
if (Math.abs(dx) <= Math.abs(dy) || Date.now() - pzHintAt < 4000) return;
pzHintAt = Date.now();
if (typeof showAddToast === 'function') showAddToast('Двумя пальцами — двигать и приближать чертёж');
}
// Два пальца или весь экран — страницу не листаем, жест забирает чертёж.
// own() — ещё случаи, когда один палец нужен чертежу (тащим окно по стене).
function pzGuardTouch(box, own) {
box.addEventListener('touchmove', (e) => {
if (e.cancelable && (e.touches.length >= 2 || pzFull(box) || (own && own()))) e.preventDefault();
}, { passive: false });
}
// Центр двух пальцев
const pzMid = pts => { const a = [...pts.values()]; return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 }; };

// Два пальца — двигаем и масштабируем, во весь экран — и одним пальцем.
// Касания стен и полос после перетаскивания не срабатывают.
function cpBindPanZoom(box) {
if (box.dataset.pz) return;
box.dataset.pz = '1';
const pts = new Map();
let start = null;
const unit = () => (CP_W / cpZoom) / (box.clientWidth || CP_W);
box.addEventListener('pointerdown', (e) => {
if (e.target.closest('.cp-zoom')) return;
if (e.isPrimary) pts.clear();
pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
start = { pan: { ...cpPan }, zoom: cpZoom, pts: new Map(pts), moved: false };
cpDragged = false;
});
box.addEventListener('pointermove', (e) => {
if (!pts.has(e.pointerId) || !start) return;
pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
if (pts.size === 1 && start.pts.size === 1) {
const p0 = start.pts.get(e.pointerId); if (!p0) return;
const dx = e.clientX - p0.x, dy = e.clientY - p0.y;
if (!start.moved && Math.hypot(dx, dy) < 6) return;
if (!pzOneFingerPan(box, e)) { pzHint(dx, dy); return; }
if (!start.moved) { try { box.setPointerCapture(e.pointerId); } catch (err) { /* пусто */ } }
start.moved = true; cpDragged = true;
cpPan = { x: start.pan.x - dx * unit(), y: start.pan.y - dy * unit() };
renderCeilPlan();
} else if (pts.size === 2) {
if (start.pts.size !== 2) { start = { pan: { ...cpPan }, zoom: cpZoom, pts: new Map(pts), moved: true }; return; }
const a = [...pts.values()], b = [...start.pts.values()];
const d1 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), d0 = Math.hypot(b[0].x - b[1].x, b[0].y - b[1].y) || 1;
cpZoom = Math.min(6, Math.max(0.5, start.zoom * d1 / d0));
// и двигаем за центром пальцев
const c1 = pzMid(pts), c0 = pzMid(start.pts);
cpPan = { x: start.pan.x - (c1.x - c0.x) * unit(), y: start.pan.y - (c1.y - c0.y) * unit() };
start.moved = true; cpDragged = true;
renderCeilPlan();
}
});
const end = (e) => {
pts.delete(e.pointerId);
if (!pts.size) start = null;
else start = { pan: { ...cpPan }, zoom: cpZoom, pts: new Map(pts), moved: true };
};
box.addEventListener('pointerup', end);
box.addEventListener('pointercancel', end);
box.addEventListener('wheel', (e) => {
if (!pzWheelZoom(box, e)) return;
e.preventDefault();
cpZoom = Math.min(6, Math.max(0.5, cpZoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
renderCeilPlan();
}, { passive: false });
pzGuardTouch(box);
}

// Чертёж на вкладке «Потолок»: стены с длинами, ниши и короба с размерами,
// у выделенного элемента — углы А/Б и отступ от угла.
// Поворот — на 90°, подписи остаются читаемыми; масштаб не меняет размер подписей.
function ceilPlanSvg(m, r, W = CP_W, H = 270) {
let g;
try { g = rulerGeometry(m); } catch (e) { return ''; }
if (!g || !g.segs.length) return '';
const P0 = 44;
const R = cpRot;
const rot = ([x, y]) => R === 90 ? [-y, x] : R === 180 ? [-x, -y] : R === 270 ? [y, -x] : [x, y];
const raw = [[0, 0], ...g.segs.map(q => [q.x2, q.y2])].map(rot);
const xs = raw.map(p => p[0]), ys = raw.map(p => p[1]);
const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
const k = Math.min((W - 2 * P0) / Math.max(maxX - minX, 0.5), (H - 2 * P0) / Math.max(maxY - minY, 0.5));
const ox = (W - (maxX - minX) * k) / 2 - minX * k, oy = (H - (maxY - minY) * k) / 2 - minY * k;
const z = cpZoom, vx = (W - W / z) / 2 + cpPan.x, vy = (H - H / z) / 2 + cpPan.y;
// точка комнаты (м) → экран; направление стены → экран
const P = (x, y) => { const [rx, ry] = rot([x, y]); return [(ox + rx * k - vx) * z, (oy + ry * k - vy) * z]; };
const D = q => rot([q.dx, q.dy]);
const kz = k * z;                                  // пикселей на метр
const o = g.orient || 1;
const path = list => 'M' + list.map(([x, y]) => P(x, y).join(' ')).join('L');
const angOf = d => { let a = Math.atan2(d[1], d[0]) * 180 / Math.PI; if (a > 90) a -= 180; if (a <= -90) a += 180; return a; };
const els = Array.isArray(m.ceilEls) ? m.ceilEls : [];
const act = els[ceilElActive] ? ceilElActive : -1;
let out = '', top = '', hits = '';
if (g.closed) out += `<path d="${path([[0, 0], ...g.segs.map(q => [q.x2, q.y2])])}Z" fill="#f6f7f9"/>`;
g.segs.forEach(q => {
if (q.len > 0) hits += `<path d="${path([[q.x1, q.y1], [q.x2, q.y2]])}" stroke="transparent" stroke-width="24" style="cursor:pointer" onclick="ceilPlanWallTap(${q.i})"><title>Стена ${q.i + 1}</title></path>`;
});
const list = (r.ceilEls || []).slice().sort((a, b) => (a.idx === act) - (b.idx === act)); // выделенный — сверху
list.forEach(e => {
const box = e.type === 'box', on = e.idx === act;
const fill = box ? (on ? '#ffd166' : '#ffe7a3') : (on ? '#9cc3f5' : '#cfe3ff');
const ink = box ? '#7a5a00' : '#1f4f8f';
e.strips.forEach(p => {
out += `<path d="${path(p.poly)}Z" fill="${fill}" ${on ? `stroke="${ink}" stroke-width="1"` : 'stroke="none"'}/>`;
out += `<path d="${path(ceilStripEdgePts(p))}" fill="none" stroke="${ink}" stroke-width="1.4" stroke-dasharray="5 3"/>`;
if (e.light) out += `<path d="${path(ceilLightPts(p))}" fill="none" stroke="#ff8c00" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.1 5"/>`;
hits += `<path d="${path(p.poly)}Z" fill="transparent" stroke="transparent" stroke-width="8" style="cursor:pointer" onclick="ceilPlanStripTap(${e.idx}, ${p.i})"><title>${escapeHtml(e.code)}</title></path>`;
});
// подпись: код, ширина, длина — у самой длинной полосы, внутри комнаты
const p = e.strips.slice().sort((a, b) => b.innerLen - a.innerLen)[0];
if (!p) return;
const d = D(p.q), nx = -d[1] * o, ny = d[0] * o;
const [mx, my] = P((p.inner[0][0] + p.inner[1][0]) / 2, (p.inner[0][1] + p.inner[1][1]) / 2);
const tx = mx + nx * 11, ty = my + ny * 11, ang = angOf(d);
const txt = `${e.code} · ${mFmt(e.w)}${p.span ? ` · L ${mFmt(e.len)}` : ''}${e.light ? ' · свет' : ''}`;
top += `<text x="${tx}" y="${ty}" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="700" fill="${ink}" transform="rotate(${ang} ${tx} ${ty})" paint-order="stroke" stroke="#ffffff" stroke-width="3">${escapeHtml(txt)}</text>`;
});
// стены, их номера и длины — снаружи
g.segs.forEach(q => {
out += `<path d="${path([[q.x1, q.y1], [q.x2, q.y2]])}" stroke="#14181f" stroke-width="3.5" stroke-linecap="square" ${q.empty ? 'stroke-dasharray="5 5" opacity=".35"' : ''}/>`;
if (!(q.len > 0)) return;
const d = D(q), [ax, ay] = P(q.x1, q.y1), [bx, by] = P(q.x2, q.y2);
const mx = (ax + bx) / 2 + d[1] * o * 16, my = (ay + by) / 2 - d[0] * o * 16;
const t = `${q.i + 1}: ${mFmt(q.len)}`, wpx = t.length * 6.2 + 8;
const used = act >= 0 && (els[act].walls || []).includes(q.i);
top += `<rect x="${mx - wpx / 2}" y="${my - 8}" width="${wpx}" height="16" rx="3" fill="${used ? '#14181f' : '#ffffff'}" stroke="#14181f" stroke-width="1"/>`;
top += `<text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="${used ? '#ffffff' : '#14181f'}">${escapeHtml(t)}</text>`;
});
// у выделенного элемента на одной стене — углы А/Б и отступ от угла
const ae = (r.ceilEls || []).find(e => e.idx === act);
const one = act >= 0 && !ceilElOp(m, els[act]) && Array.isArray(els[act].walls) && els[act].walls.length === 1 ? g.segs[els[act].walls[0]] : null;
if (one && one.len > 0) {
const q = one, d = D(q), nx = -d[1] * o, ny = d[0] * o;
const fromEnd = els[act].from === 'end';
[[q.x1, q.y1, 'А', !fromEnd], [q.x2, q.y2, 'Б', fromEnd]].forEach(([px, py, letter, on]) => {
const [sx, sy] = P(px, py), cx = sx + nx * 14, cy = sy + ny * 14;
top += `<circle cx="${cx}" cy="${cy}" r="9" fill="${on ? '#ffc83d' : '#ffffff'}" stroke="#14181f" stroke-width="1.3"/>`;
top += `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#14181f">${letter}</text>`;
});
const p = ae && ae.strips[0];
if (p && p.span) {
const off = fromEnd ? q.len - p.span[1] : p.span[0];
if (off > 0.0005) {
const c0 = fromEnd ? q.len : 0, c1 = fromEnd ? p.span[1] : p.span[0];
const wn = mNum(els[act].w) + 16 / kz;      // за кромкой полосы
const wnx = -q.dy * o, wny = q.dx * o;
const [sx, sy] = P(q.x1 + q.dx * c0 + wnx * wn, q.y1 + q.dy * c0 + wny * wn);
const [ex, ey] = P(q.x1 + q.dx * c1 + wnx * wn, q.y1 + q.dy * c1 + wny * wn);
top += `<path d="M${sx} ${sy}L${ex} ${ey}" stroke="#e8a900" stroke-width="2.5"/>`;
top += `<text x="${(sx + ex) / 2 + nx * 11}" y="${(sy + ey) / 2 + ny * 11 + 4}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#14181f" paint-order="stroke" stroke="#ffffff" stroke-width="3">${mFmt(off)}</text>`;
}
}
}
return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Потолок: ниши и короба" font-family="inherit">${out}${top}${hits}</svg>`;
}

/* ---------- режим стен и вкладка «Углы» ---------- */
function setWallMode(mode) {
measure.wallMode = mode === 'gross' ? 'gross' : 'net';
saveMeasureDraft();
renderMeasure();
}

function toggleCorner(key) {
const it = (computeMeasure(measure).cornerItems || []).find(x => x.key === key);
if (!it) return;
if (!measure.corners || typeof measure.corners !== 'object') measure.corners = {};
measure.corners[key] = !it.on;
saveMeasureDraft();
// Вкладку не перестраиваем: приближение чертежей и прокрутка остаются на месте,
// обновляются только подсветка на чертежах, кнопка этого угла и итоги
if (measureTab === 'corners' && document.getElementById('mpCalcCorners')) {
document.querySelectorAll(`#mpBody [data-ck="${key}"]`).forEach(b => {
b.classList.toggle('on', !it.on);
b.setAttribute('aria-pressed', String(!it.on));
});
updateMeasureOutputs();
return;
}
renderMeasure();
}

// Подсказки для глаз: план и развёртка, на которых отмеченные углы подсвечены,
// а касание угла, проёма или стыка его переключает
let cnElevWall = 0;
const CN_IN = '#1d6fd6', CN_OUT = '#e07b00';
function cornersPlanSvg(m, r, W = 340, H = 250, vw = { z: 1, x: 0, y: 0 }) {
let g;
try { g = rulerGeometry(m); } catch (e) { return ''; }
if (!g || !g.segs.length || !g.segs.some(q => q.len > 0)) return '';
const items = new Map((r.cornerItems || []).map(it => [it.key, it]));
const P = 40;
const xs = [0, ...g.segs.map(q => q.x2)], ys = [0, ...g.segs.map(q => q.y2)];
const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
// приближение растягивает только комнату: значки и подписи — прежнего размера
const k0 = Math.min((W - 2 * P) / Math.max(maxX - minX, 0.5), (H - 2 * P) / Math.max(maxY - minY, 0.5));
const ox0 = (W - (maxX - minX) * k0) / 2 - minX * k0, oy0 = (H - (maxY - minY) * k0) / 2 - minY * k0;
const z = vw.z, vx = (W - W / z) / 2 + vw.x, vy = (H - H / z) / 2 + vw.y;
const k = k0 * z, ox = (ox0 - vx) * z, oy = (oy0 - vy) * z;
const X = v => ox + v * k, Y = v => oy + v * k;
const o = g.orient || 1, n = g.segs.length;
let s = '', top = '', hits = '';
const pts = [[0, 0], ...g.segs.map(q => [q.x2, q.y2])];
if (g.closed) s += `<path d="M${pts.map(p => `${X(p[0])} ${Y(p[1])}`).join('L')}Z" fill="#f6f7f9"/>`;
// стыки с потолком и полом — линии вдоль стен внутри комнаты
const jc = items.get('jc'), jf = items.get('jf');
g.segs.forEach(q => {
if (!(q.len > 0)) return;
const nx = -q.dy * o, ny = q.dx * o;
const line = (off, col, dash) => `<path d="M${X(q.x1) + nx * off} ${Y(q.y1) + ny * off}L${X(q.x2) + nx * off} ${Y(q.y2) + ny * off}" stroke="${col}" stroke-width="2" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
if (jc && jc.on) s += line(5, CN_IN, '');
if (jf && jf.on) s += line(9, CN_IN, '4 3');
});
// стены
g.segs.forEach(q => {
s += `<path d="M${X(q.x1)} ${Y(q.y1)}L${X(q.x2)} ${Y(q.y2)}" stroke="${q.i === cnElevWall ? '#14181f' : '#3d4652'}" stroke-width="${q.i === cnElevWall ? 5 : 3.5}" stroke-linecap="square" ${q.empty ? 'stroke-dasharray="5 5" opacity=".35"' : ''}/>`;
if (!(q.len > 0)) return;
const mx = (X(q.x1) + X(q.x2)) / 2 + q.dy * o * 15, my = (Y(q.y1) + Y(q.y2)) / 2 - q.dx * o * 15;
const on = q.i === cnElevWall;
top += `<circle cx="${mx}" cy="${my}" r="8.5" fill="${on ? '#14181f' : '#ffffff'}" stroke="#14181f" stroke-width="1"/><text x="${mx}" y="${my + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="${on ? '#ffffff' : '#14181f'}">${q.i + 1}</text>`;
hits += `<path d="M${X(q.x1)} ${Y(q.y1)}L${X(q.x2)} ${Y(q.y2)}" stroke="transparent" stroke-width="18" style="cursor:pointer" onclick="cnTapWall(${q.i})"><title>Стена ${q.i + 1} — развёртка ниже</title></path>`;
});
// проёмы: подсвечен — отмечены наружные углы откосов
(m.openings || []).forEach((op, oi) => {
if (typeof op.wall !== 'number' || !g.segs[op.wall] || !(openingWidth(op) > 0)) return;
const q = g.segs[op.wall];
const L = q.len > 0 ? q.len : Math.hypot(q.x2 - q.x1, q.y2 - q.y1);
const [a0, a1] = openingSpan(op, L);
const it = items.get('so' + oi);
const on = it && it.on;
const ax = X(q.x1 + q.dx * a0), ay = Y(q.y1 + q.dy * a0), bx = X(q.x1 + q.dx * a1), by = Y(q.y1 + q.dy * a1);
s += `<path d="M${ax} ${ay}L${bx} ${by}" stroke="#ffffff" stroke-width="6"/>`;
s += `<path d="M${ax} ${ay}L${bx} ${by}" stroke="${on ? CN_OUT : '#9aa3ad'}" stroke-width="${on ? 4 : 2}" ${op.type === 'door' ? 'stroke-dasharray="3 2"' : ''}/>`;
const nx = -q.dy * o, ny = q.dx * o;
const tx = (ax + bx) / 2 + nx * 12, ty = (ay + by) / 2 + ny * 12;
top += `<text x="${tx}" y="${ty + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="${on ? CN_OUT : '#5a6470'}" paint-order="stroke" stroke="#ffffff" stroke-width="3">${opCode(op, oi)}</text>`;
if (it) hits += `<path d="M${ax} ${ay}L${bx} ${by}" stroke="transparent" stroke-width="20" style="cursor:pointer" onclick="cnTap('so${oi}')"><title>${opCode(op, oi)}: наружные углы откосов</title></path>`;
});
// рёбра ниш и коробов
(r.ceilEls || []).forEach(e => {
const it = items.get('eo' + e.idx);
e.strips.forEach(p => {
const [a, b] = p.inner;
s += `<path d="M${X(a[0])} ${Y(a[1])}L${X(b[0])} ${Y(b[1])}" stroke="${it && it.on ? CN_OUT : '#c4cad1'}" stroke-width="${it && it.on ? 2.5 : 1.2}" stroke-dasharray="5 3"/>`;
if (it) hits += `<path d="M${X(a[0])} ${Y(a[1])}L${X(b[0])} ${Y(b[1])}" stroke="transparent" stroke-width="14" style="cursor:pointer" onclick="cnTap('eo${e.idx}')"><title>${e.code}: наружное ребро</title></path>`;
});
});
// углы комнаты: кружок — внутренний, ромб — наружный; закрашен — отмечен
g.segs.forEach((q, i) => {
const it = items.get('wc' + i);
if (!it) return;
const j = i + 1 < n ? i + 1 : 0, q2 = g.segs[j];
const n1 = [-q.dy * o, q.dx * o], n2 = [-q2.dy * o, q2.dx * o];
let bx = n1[0] + n2[0], by = n1[1] + n2[1];
const bl = Math.hypot(bx, by) || 1;
bx /= bl; by /= bl;
const sgn = it.kind === 'out' ? -1 : 1;             // у наружного угла метка снаружи комнаты
const cx = X(q.x2) + bx * 15 * sgn, cy = Y(q.y2) + by * 15 * sgn;
const col = it.kind === 'out' ? CN_OUT : CN_IN;
const mark = it.kind === 'out'
? `<rect x="${cx - 7}" y="${cy - 7}" width="14" height="14" transform="rotate(45 ${cx} ${cy})" fill="${it.on ? col : '#ffffff'}" stroke="${col}" stroke-width="1.6"/>`
: `<circle cx="${cx}" cy="${cy}" r="8" fill="${it.on ? col : '#ffffff'}" stroke="${col}" stroke-width="1.6"/>`;
top += mark + `<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" font-size="8.5" font-weight="700" fill="${it.on ? '#ffffff' : col}">${it.on ? '✓' : ''}</text>`;
hits += `<circle cx="${cx}" cy="${cy}" r="15" fill="transparent" style="cursor:pointer" onclick="cnTap('wc${i}')"><title>Угол ${it.label} (${it.kind === 'out' ? 'наружный' : 'внутренний'})</title></circle>`;
});
return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Углы на плане" font-family="inherit">${s}${top}${hits}</svg>`;
}

function cornersElevSvg(m, r, wi, W = 340, H = 250, vw = { z: 1, x: 0, y: 0 }) {
let g;
try { g = rulerGeometry(m); } catch (e) { g = null; }
const L = mNum((m.walls || [])[wi]), Hh = wallHeightOf(m, wi);
if (!(L > 0) || !(Hh > 0)) return `<div class="mp-hint" style="padding:18px 8px;text-align:center;">${!(L > 0) ? 'Введите длину стены на вкладке «Стены»' : 'Введите высоту стен на вкладке «Стены»'}</div>`;
const items = new Map((r.cornerItems || []).map(it => [it.key, it]));
const n = (m.walls || []).length;
const left = 40, right = 40, topM = 30, bottom = 40;
const k0 = Math.min((W - left - right) / L, (H - topM - bottom) / Hh);
const x00 = left + ((W - left - right) - L * k0) / 2, yF0 = topM + ((H - topM - bottom) - Hh * k0) / 2 + Hh * k0;
const z = vw.z, vx = (W - W / z) / 2 + vw.x, vy = (H - H / z) / 2 + vw.y;
const k = k0 * z, x0 = (x00 - vx) * z, yF = (yF0 - vy) * z;
const flip = g && (g.orient || 1) < 0;
const XA = a => flip ? x0 + (L - a) * k : x0 + a * k;
const Yh = h => yF - h * k;
let s = `<rect x="${x0}" y="${Yh(Hh)}" width="${L * k}" height="${Hh * k}" fill="#ffffff" stroke="#3d4652" stroke-width="1.4"/>`;
let hits = '';
// стыки: вверху с потолком, внизу с полом (без дверей)
const jc = items.get('jc'), jf = items.get('jf');
if (jc) {
s += `<path d="M${x0} ${Yh(Hh)}H${x0 + L * k}" stroke="${jc.on ? CN_IN : '#c4cad1'}" stroke-width="${jc.on ? 4 : 2}"/>`;
hits += `<rect x="${x0}" y="${Yh(Hh) - 9}" width="${L * k}" height="18" fill="transparent" style="cursor:pointer" onclick="cnTap('jc')"><title>Стык стена — потолок</title></rect>`;
}
if (jf) {
const doors = (m.openings || []).filter(o => o.wall === wi && (o.type === 'door' || o.type === 'balcony') && openingWidth(o) > 0)
.map(o => { const [a0, a1] = openingSpan(o, L); return o.type === 'balcony' ? balconyParts(o, a0, a1).door : [a0, a1]; }).sort((a, b) => a[0] - b[0]);
let x = 0;
const seg = (a, b) => { if (b - a > 0.005) s += `<path d="M${XA(a)} ${yF}H${XA(b)}" stroke="${jf.on ? CN_IN : '#c4cad1'}" stroke-width="${jf.on ? 4 : 2}"/>`; };
doors.forEach(([a0, a1]) => { seg(x, a0); x = Math.max(x, a1); });
seg(x, L);
hits += `<rect x="${x0}" y="${yF - 9}" width="${L * k}" height="18" fill="transparent" style="cursor:pointer" onclick="cnTap('jf')"><title>Стык стена — пол</title></rect>`;
}
// края стены — углы комнаты
const cornerAt = (a, key) => {
const it = items.get(key);
if (!it) return;
const col = it.kind === 'out' ? CN_OUT : CN_IN;
const x = XA(a);
s += `<path d="M${x} ${Yh(Hh)}V${yF}" stroke="${it.on ? col : '#c4cad1'}" stroke-width="${it.on ? 5 : 2}"/>`;
const lx = x + (x < x0 + L * k / 2 ? -16 : 16);
s += `<text x="${lx}" y="${(Yh(Hh) + yF) / 2}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${it.on ? col : '#8a929c'}" transform="rotate(-90 ${lx} ${(Yh(Hh) + yF) / 2})">${it.kind === 'out' ? 'наруж.' : 'внутр.'} ${it.label}</text>`;
hits += `<rect x="${x - 14}" y="${Yh(Hh)}" width="28" height="${Hh * k}" fill="transparent" style="cursor:pointer" onclick="cnTap('${key}')"><title>Угол ${it.label}</title></rect>`;
};
const prevI = wi > 0 ? wi - 1 : (g && g.closed ? n - 1 : -1);
if (prevI >= 0) cornerAt(0, 'wc' + prevI);
cornerAt(L, 'wc' + wi);
// проёмы: снаружи — углы откосов (откос — стена), внутри — примыкание к раме
(m.openings || []).forEach((op, oi) => {
if (op.wall !== wi || !(openingWidth(op) > 0)) return;
const [a0, a1] = openingSpan(op, L);
const v = openingVert(op, Hh);
const y0 = op.type === 'balcony' ? 0 : v.y0;
const xL = Math.min(XA(a0), XA(a1)), xR = Math.max(XA(a0), XA(a1));
const so = items.get('so' + oi), si = items.get('si' + oi);
s += `<rect x="${xL}" y="${Yh(v.y1)}" width="${xR - xL}" height="${(v.y1 - y0) * k}" fill="${op.type === 'door' ? '#fff7dc' : '#eef4ff'}" stroke="none"/>`;
// наружный контур: стороны и верх (у окна низ — подоконник)
s += `<path d="M${xL} ${Yh(y0)}V${Yh(v.y1)}H${xR}V${Yh(y0)}" fill="none" stroke="${so && so.on ? CN_OUT : '#9aa3ad'}" stroke-width="${so && so.on ? 4 : 1.6}"/>`;
const ins = Math.min(5, (xR - xL) / 6);
if (si) s += `<path d="M${xL + ins} ${Yh(y0)}V${Yh(v.y1) + ins}H${xR - ins}V${Yh(y0)}" fill="none" stroke="${si.on ? CN_IN : '#d5dae0'}" stroke-width="${si.on ? 3 : 1}" stroke-dasharray="${si.on ? '' : '3 3'}"/>`;
s += `<text x="${(xL + xR) / 2}" y="${Yh((y0 + v.y1) / 2) + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#14181f">${opCode(op, oi)}</text>`;
if (so) hits += `<path d="M${xL} ${Yh(y0)}V${Yh(v.y1)}H${xR}V${Yh(y0)}" fill="none" stroke="transparent" stroke-width="12" style="cursor:pointer" onclick="cnTap('so${oi}')"><title>${opCode(op, oi)}: наружные углы откосов</title></path>`;
if (si) hits += `<rect x="${xL + 8}" y="${Yh(v.y1) + 8}" width="${Math.max(0, xR - xL - 16)}" height="${Math.max(0, (v.y1 - y0) * k - 8)}" fill="transparent" style="cursor:pointer" onclick="cnTap('si${oi}')"><title>${opCode(op, oi)}: примыкание к раме</title></rect>`;
});
// углы А и Б и длина
[[0, 'А'], [L, 'Б']].forEach(([a, letter]) => {
s += `<circle cx="${XA(a)}" cy="${Yh(Hh) - 13}" r="8" fill="#ffffff" stroke="#14181f" stroke-width="1"/><text x="${XA(a)}" y="${Yh(Hh) - 9.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#14181f">${letter}</text>`;
});
s += `<text x="${x0 + L * k / 2}" y="${yF + 18}" text-anchor="middle" font-size="12" font-weight="700" fill="#14181f">стена ${wi + 1} · ${mFmt(L)} × ${mFmt(Hh)} м</text>`;
return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Углы на развёртке стены ${wi + 1}" font-family="inherit">${s}${hits}</svg>`;
}
/* приближение, перемещение и весь экран для плана и развёртки углов */
const cnViews = { plan: { z: 1, x: 0, y: 0 }, elev: { z: 1, x: 0, y: 0 } };
let cnFull = null, cnDragged = false;
function cnSize(box, which) {
const base = which === 'plan' ? 250 : 250;
if (cnFull === which && box && box.clientWidth > 0 && box.clientHeight > 0) return { W: 340, H: Math.round(340 * box.clientHeight / box.clientWidth) };
return { W: 340, H: base };
}
function renderCnViews(r) {
if (!measure) return;
r = r || computeMeasure(measure);
[['plan', 'mpCnPlan'], ['elev', 'mpCnElev']].forEach(([which, id]) => {
const box = document.getElementById(id);
if (!box) return;
const { W, H } = cnSize(box, which);
const vw = cnViews[which];
const svg = which === 'plan' ? cornersPlanSvg(measure, r, W, H, vw) : cornersElevSvg(measure, r, cnElevWall, W, H, vw);
const moved = Math.abs(vw.z - 1) > 0.01 || Math.abs(vw.x) > 1 || Math.abs(vw.y) > 1;
const full = cnFull === which;
box.innerHTML = `${svg}<div class="rl-zoom cp-zoom">
<button type="button" onclick="cnZoom('${which}', 1.6)" aria-label="Приблизить">+</button>
<button type="button" onclick="cnZoom('${which}', 1 / 1.6)" aria-label="Отдалить">−</button>
${moved ? `<button type="button" onclick="cnReset('${which}')" aria-label="Весь чертёж">⤢</button>` : ''}
<button type="button" onclick="cnToggleFull('${which}')" aria-label="${full ? 'Закрыть' : 'Во весь экран'}">${full ? '✕' : '⛶'}</button>
</div>${full ? `<div class="cp-caption">Наружные <b>${mFmt(r.cornersOut || 0)}</b> · внутренние <b>${mFmt(r.cornersIn || 0)}</b> пог. м${which === 'elev' ? ` · стена ${cnElevWall + 1} <button type="button" class="cn-cap-btn" onclick="cnStep(-1)">‹</button><button type="button" class="cn-cap-btn" onclick="cnStep(1)">›</button>` : ''}</div>` : ''}`;
cnBindPanZoom(box, which);
});
}
function cnZoom(which, f) { const v = cnViews[which]; v.z = Math.min(8, Math.max(0.5, v.z * f)); renderCnViews(); }
function cnReset(which) { cnViews[which] = { z: 1, x: 0, y: 0 }; renderCnViews(); }
function cnToggleFull(which) {
cnFull = cnFull === which ? null : which;
document.body.classList.toggle('cp-full-open', !!cnFull);
['plan', 'elev'].forEach(w => { const b = document.getElementById(w === 'plan' ? 'mpCnPlan' : 'mpCnElev'); if (b) b.classList.toggle('full', cnFull === w); });
renderCnViews();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cnFull) cnToggleFull(cnFull); });
window.addEventListener('resize', () => { if (cnFull) renderCnViews(); });
// касания на чертеже: после перетаскивания не срабатывают
function cnTap(key) { if (cnDragged) { cnDragged = false; return; } toggleCorner(key); }
function cnTapWall(i) { if (cnDragged) { cnDragged = false; return; } cnShowWall(i); }
// Перетаскивание, два пальца и колёсико для чертежа в окошке шириной 340 условных единиц.
// getView() — текущий вид { z, x, y } (объект может заменяться), rerender — перерисовать,
// setDragged(true) — касание стало перетаскиванием (касания по чертежу тогда не срабатывают).
function bindPanZoom(box, getView, rerender, setDragged, zoomBy) {
if (box.dataset.pz) return;
box.dataset.pz = '1';
const pts = new Map();
let start = null;
const unit = () => (340 / getView().z) / (box.clientWidth || 340);
const snap = moved => ({ x: getView().x, y: getView().y, z: getView().z, pts: new Map(pts), moved });
box.addEventListener('pointerdown', (e) => {
if (e.target.closest('.cp-zoom') || e.target.closest('.cp-caption')) return;
if (e.isPrimary) pts.clear();
pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
start = snap(false);
setDragged(false);
});
box.addEventListener('pointermove', (e) => {
if (!pts.has(e.pointerId) || !start) return;
pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
const v = getView();
if (pts.size === 1 && start.pts.size === 1) {
const p0 = start.pts.get(e.pointerId); if (!p0) return;
const dx = e.clientX - p0.x, dy = e.clientY - p0.y;
if (!start.moved && Math.hypot(dx, dy) < 6) return;
if (!pzOneFingerPan(box, e)) { pzHint(dx, dy); return; }
if (!start.moved) { try { box.setPointerCapture(e.pointerId); } catch (err) { /* пусто */ } }
start.moved = true; setDragged(true);
v.x = start.x - dx * unit(); v.y = start.y - dy * unit();
rerender();
} else if (pts.size === 2) {
if (start.pts.size !== 2) { start = snap(true); return; }
const a = [...pts.values()], b = [...start.pts.values()];
const d1 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), d0 = Math.hypot(b[0].x - b[1].x, b[0].y - b[1].y) || 1;
v.z = Math.min(8, Math.max(0.5, start.z * d1 / d0));
// и двигаем за центром пальцев
const c1 = pzMid(pts), c0 = pzMid(start.pts);
v.x = start.x - (c1.x - c0.x) * unit(); v.y = start.y - (c1.y - c0.y) * unit();
start.moved = true; setDragged(true);
rerender();
}
});
const end = (e) => { pts.delete(e.pointerId); start = pts.size ? snap(true) : null; };
box.addEventListener('pointerup', end);
box.addEventListener('pointercancel', end);
box.addEventListener('wheel', (e) => { if (!pzWheelZoom(box, e)) return; e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
pzGuardTouch(box);
}
function cnBindPanZoom(box, which) {
bindPanZoom(box, () => cnViews[which], () => renderCnViews(), v => { cnDragged = v; }, f => cnZoom(which, f));
}

function cnShowWall(wi) {
cnElevWall = wi;
cnViews.elev = { z: 1, x: 0, y: 0 };
renderMeasure();
const el = document.getElementById('mpCnElev');
if (el) el.scrollIntoView({ block: 'center' });
}
function cnStep(d) {
const n = (measure.walls || []).length;
if (!n) return;
cnElevWall = (cnElevWall + d + n) % n;
cnViews.elev = { z: 1, x: 0, y: 0 };
renderMeasure();
}

function cornersTabHtml(m) {
const r = computeMeasure(m);
const items = r.cornerItems || [];
const nW = (m.walls || []).length;
if (cnElevWall >= nW) cnElevWall = 0;
const planSvg = cornersPlanSvg(m, r);
const views = planSvg ? `<section class="mp-sec">
<div class="mp-sec-title">На чертеже</div>
<div class="mp-ce-plan rl-sketch${cnFull === 'plan' ? ' full' : ''}" id="mpCnPlan"></div>
<div class="mp-hint"><span style="color:${CN_IN};font-weight:700;">●</span> внутренний угол · <span style="color:${CN_OUT};font-weight:700;">◆</span> наружный · закрашен — считается. Касание угла, проёма или ребра — включить или выключить; касание стены — её развёртка ниже.</div>
<div class="rl-elev-nav"><button type="button" onclick="cnStep(-1)" aria-label="Предыдущая стена">‹</button><span>Стена ${cnElevWall + 1} из ${nW}</span><button type="button" onclick="cnStep(1)" aria-label="Следующая стена">›</button></div>
<div class="mp-ce-plan rl-sketch${cnFull === 'elev' ? ' full' : ''}" id="mpCnElev"></div>
<div class="mp-hint">На развёртке: края стены — углы комнаты, контур проёма — углы откосов (внутри пунктиром — примыкание к раме), сверху и снизу — стыки с потолком и полом. Касание — включить или выключить.</div>
</section>` : '';
const sumOf = it => it.pieces.reduce((a, v) => a + minLen(v), 0);
const chip = it => `<button type="button" class="mp-ce-wall${it.on ? ' on' : ''}" data-ck="${it.key}" onclick="toggleCorner('${it.key}')" aria-pressed="${it.on}" ${it.noLen ? 'title="нет высоты стен"' : ''}>${escapeHtml(it.label)}<small>${it.pieces.length ? mFmt(sumOf(it)) : '—'}</small></button>`;
const row = (label, list) => list.length ? `<div class="mp-ce-walls mp-cn-row"><span class="mp-ce-walls-label">${label}</span>${list.map(chip).join('')}</div>` : '';
const of = (group, kind) => items.filter(it => it.group === group && it.kind === kind);
const sec = (title, hint, body, empty) => `<section class="mp-sec"><div class="mp-sec-title">${title}</div>${hint ? `<div class="mp-hint">${hint}</div>` : ''}${body || `<div class="mp-hint">${empty}</div>`}</section>`;
return `<div class="mp-hint" style="margin-bottom:8px;">Отметьте углы, которые обрабатываются, — длины берутся с других вкладок. Наружные и внутренние считаются отдельно; кусок короче метра — за 1 пог. м.</div>
${views}
${sec('Углы стен', 'По высоте стен; номера — стены, между которыми угол.',
row('Внутренние:', of('walls', 'in')) + row('Наружные:', of('walls', 'out')),
'Нужен чертёж комнаты на вкладке «Стены».')}
${sec('Углы откосов', 'По контуру проёма: сбоку и сверху (у балконного блока — по всему контуру).',
row('Наружные (откос — стена):', of('slopes', 'out')) + row('Примыкание к раме:', of('slopes', 'in')),
'Окон и дверей пока нет — добавьте их на вкладке «Стены».')}
${sec('Стыки', 'По периметру комнаты; стык с полом — без дверных проёмов.',
row('Внутренние:', of('joints', 'in')),
'Нужны длины стен на вкладке «Стены».')}
${of('els', 'out').length ? sec('Ниши и короба', 'Наружное ребро — по кромке; внутренние углы — где ниша или короб примыкают к потолку и стене.',
row('Наружные рёбра:', of('els', 'out')) + row('Внутренние углы:', of('els', 'in')), '') : ''}
${of('rad', 'out').length ? sec('Ниши в стенах', 'Наружные рёбра — по краю ниши: две боковые и сверху (у ниши выше пола — и снизу); внутренние углы — там же в глубине.',
row('Наружные рёбра:', of('rad', 'out')) + row('Внутренние углы:', of('rad', 'in')), '') : ''}
<div class="mp-calc" id="mpCalcCorners"></div>`;
}

/* ---------- история замеров ---------- */
function localMeasuresKey() { return 'measureHistory:' + (currentUser || ''); }
function getLocalMeasures() {
try { const a = JSON.parse(localStorage.getItem(localMeasuresKey()) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function setLocalMeasures(list) {
try { localStorage.setItem(localMeasuresKey(), JSON.stringify(list.slice(0, 50))); } catch (e) { /* пусто */ }
}

function allSavedMeasures() {
const list = getLocalMeasures().map(m => ({ ...m, _where: 'local' }));
(typeof getVisibleObjects === 'function' ? getVisibleObjects() : []).forEach(o => {
(o.measurements || []).forEach(m => list.push({ ...m, _where: 'object', _objectName: o.name }));
});
return list.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
}

function measureSummaryLines(m) {
const r = computeMeasure(m);
return [r.lines.walls, r.lines.narrowWalls, r.lines.openings, r.lines.net, r.lines.covers, r.lines.wallsCovered, r.lines.parts, r.lines.wallsMinusParts, r.lines.partStrips, r.lines.radNiches, r.lines.ceiling, r.lines.ceilEls, r.lines.ceilingNet, r.lines.slopesLen, r.lines.narrow, r.lines.openStrips, r.lines.cornersOut, r.lines.cornersIn, r.lines.mol_cornice, r.lines.mol_plinth, r.lines.mol_ceil, r.lines.mol_wall, r.lines.tile_walls, r.lines.tile_floor, r.lines.stairs].filter(Boolean);
}

function measurePills(m) {
const r = computeMeasure(m);
const p = [];
if (r.wallsGross > 0) p.push(`Стены ${mFmt(r.wallsCalc)} м²`);
if (r.coversArea > 0) p.push(`За мебелью ${mFmt(r.coversArea)} м²`);
if (r.parts > 0) p.push(`Участки ${mFmt(r.parts)} м²`);
if ((r.radNiches || []).length) p.push(`Ниши в стенах ${r.radNiches.length} шт.`);
if (r.stairSteps > 0) p.push(`Лестница ${r.stairSteps} ступ.`);
if (r.ceiling > 0) p.push(`Потолок ${mFmt(r.ceiling)} м²`);
if (r.ceilNiche > 0) p.push(`Ниши ${mFmt(r.ceilNiche)} пог. м`);
if (r.ceilBox > 0) p.push(`Короба ${mFmt(r.ceilBox)} пог. м`);
if (r.ceilFin > 0) p.push(`Обработка ниш/коробов ${mFmt(r.ceilFin)} пог. м`);
if (r.ceilLight > 0) p.push(`Подсветка ${mFmt(r.ceilLight)} пог. м`);
if (r.slopesLen > 0) p.push(`Откосы ${mFmt(r.slopesLen)} пог. м`);
if (r.narrow > 0) p.push(`Узкие ${mFmt(r.narrow)} пог. м`);
if (r.corners > 0) p.push(`Углы ${mFmt(r.corners)} пог. м`);
if (r.molCornice > 0) p.push(`Карниз ${mFmt(r.molCornice)} пог. м`);
if (r.molPlinth > 0) p.push(`Плинтус ${mFmt(r.molPlinth)} пог. м`);
if (r.molCeil + r.molWall > 0) p.push(`Молдинги ${mFmt(r.molCeil + r.molWall)} пог. м`);
if (r.tileAll > 0) p.push(`Плитка ${mFmt(r.tileAll)} м²`);
if (r.maskLen > 0) p.push(`Укрывка ${mFmt(r.maskLen)} пог. м`);
return p;
}

function formatMeasureDate(iso) {
const d = iso ? new Date(iso) : null;
return d && !isNaN(d) ? d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

function renderMeasureHistoryHtml(filterObjectId) {
let list = allSavedMeasures();
if (filterObjectId) list = list.filter(m => m.objectId === filterObjectId && m._where === 'object');
if (!list.length) return `<div class="mp-empty">Сохранённых замеров пока нет.<br>Они появятся здесь после «Сохранить» или «Вставить».</div>`;
return list.map(m => `<details class="mp-hist">
<summary>
<div class="mp-hist-title">${escapeHtml(m.room || 'Без названия')}</div>
<div class="mp-hist-meta">${escapeHtml(formatMeasureDate(m.savedAt))}${m._objectName ? ' · ' + escapeHtml(m._objectName) : ' · на этом телефоне'}${m.author ? ' · ' + escapeHtml(m.author) : ''}</div>
<div class="mp-hist-pills">${measurePills(m).map(p => `<span class="mp-pill">${escapeHtml(p)}</span>`).join('')}</div>
</summary>
<div class="mp-hist-body">${measureSummaryLines(m).map(escapeHtml).join('\n')}
${!isCurrentClient() ? `<div class="mp-hist-actions">
<button type="button" onclick="openSavedMeasure('${escapeHtml(m.id)}')">Открыть</button>
<button type="button" class="danger" onclick="deleteSavedMeasure('${escapeHtml(m.id)}')">Удалить</button>
</div>` : ''}</div>
</details>`).join('');
}

function findSavedMeasure(id) {
return allSavedMeasures().find(m => m.id === id) || null;
}

function openSavedMeasure(id) {
const m = findSavedMeasure(id);
if (!m) return;
if (measureDirty && !isMeasureEmpty(measure) && measure.id !== id &&
!confirm('Открыть сохранённый замер? Текущий несохранённый замер пропадёт.')) return;
const copy = JSON.parse(JSON.stringify(m));
delete copy._where; delete copy._objectName;
if (typeof rulerResetHistory === 'function') rulerResetHistory();
measure = copy;
measureDirty = false;
measureTab = 'walls';
if (!document.getElementById('measurePanel').classList.contains('open')) openMeasure({ kind: 'none' });
document.getElementById('mpRoom').value = measure.room || '';
fillMeasureObjectSelect();
renderMeasure();
}

// Убирает замер отовсюду (из объектов и с телефона). Возвращает true, если менялись объекты.
function removeMeasureEverywhere(id) {
setLocalMeasures(getLocalMeasures().filter(m => m.id !== id));
let changed = false;
(cloudData.objects || []).forEach(o => {
if (Array.isArray(o.measurements) && o.measurements.some(m => m.id === id)) {
o.measurements = o.measurements.filter(m => m.id !== id);
changed = true;
}
});
return changed;
}

async function deleteSavedMeasure(id) {
if (!confirm('Удалить этот замер из истории?')) return;
const objectsChanged = removeMeasureEverywhere(id);
if (objectsChanged) await saveCloudData();
if (document.getElementById('measurePanel').classList.contains('open')) renderMeasure();
if (typeof currentObjectId !== 'undefined' && currentObjectId) renderObjectDetail();
}

async function saveMeasurement(opts = {}) {
if (isMeasureEmpty(measure)) {
if (!opts.silent) alert('Замер пустой — введите размеры.');
return false;
}
measure.room = document.getElementById('mpRoom').value.trim();
const entry = JSON.parse(JSON.stringify(measure));
entry.savedAt = new Date().toISOString();
entry.author = currentUser || '';
const objectsChangedByRemove = removeMeasureEverywhere(entry.id);
const obj = entry.objectId ? (cloudData.objects || []).find(o => o.id === entry.objectId) : null;
let ok = true;
if (obj) {
obj.measurements = [entry, ...(obj.measurements || [])].slice(0, 100);
ok = (await saveCloudData()) !== false;
} else {
entry.objectId = '';
setLocalMeasures([entry, ...getLocalMeasures()]);
if (objectsChangedByRemove) ok = (await saveCloudData()) !== false;
}
if (ok) {
measureDirty = false;
try { localStorage.setItem(measureDraftKey(), JSON.stringify({ measure, measureTab, measureDirty })); } catch (e) { /* пусто */ }
if (!opts.silent) showAddToast(obj ? `Замер сохранён в «${obj.name}»` : 'Замер сохранён на телефоне');
if (typeof currentObjectId !== 'undefined' && currentObjectId) renderObjectDetail();
}
return ok;
}

function saveMeasurementClick() {
if (typeof rulerConfirmPlanSave === 'function' && !rulerConfirmPlanSave(measure)) return;
saveMeasurement();
}

/* ---------- вставить / скопировать ---------- */
function unitForKind(unit) {
if (unit === 'м²') return 'м²';
if (unit === 'пог. м') return 'пог. м';
return '';
}

async function measurePrimaryAction() {
if (measureTarget.kind === 'room') { finishRoomMeasure(); return; }
const r = computeMeasure(measure);
// на вкладке «Стены» — то, что выбрано внизу: стены, участки или стены − участки
const effTab = measureEffTab(r);
const v = measureValueForTab(r, effTab);
if (!(v.value > 0)) return;
const value = Math.round(v.value * 1000) / 1000;
measure.room = document.getElementById('mpRoom').value.trim();
const note = { room: measure.room, text: v.text, value, unit: v.unit, measureId: measure.id };
const t = measureTarget;
if (t.kind === 'none') {
const text = (measure.room ? measure.room + '\n' : '') + v.text;
try { await navigator.clipboard.writeText(String(value).replace('.', ',')); showAddToast(`Скопировано: ${mFmt(value)}`); }
catch (e) { prompt('Результат и расчёт:', text); }
return;
}
if (t.kind === 'cart') {
const item = invoiceCart[t.idx];
if (item) {
item.qty = value;
if (v.unit) item.unit = v.unit;
if (!item.location && measure.room) item.location = measure.room;
item.measure = note;
renderInvoice();
}
} else {
const qty = document.getElementById(t.kind === 'service' ? `input_qty_${t.idx}` : 'customItemQty');
const unitSel = document.getElementById(t.kind === 'service' ? `select_unit_${t.idx}` : 'customItemUnit');
const loc = t.kind === 'service' ? document.getElementById(`input_loc_${t.idx}`) : null;
if (qty) { qty.value = value; qty.dataset.measure = JSON.stringify(note); }
if (unitSel && unitForKind(v.unit) && [...unitSel.options].some(o => o.value === v.unit)) unitSel.value = v.unit;
if (loc && !loc.value.trim() && measure.room) loc.value = measure.room;
}
closeMeasure();
showAddToast(`Вставлено: ${mFmt(value)}${v.unit ? ' ' + v.unit : ''}`);
// Замер, по которому что-то посчитали, сохраняем в историю автоматически
saveMeasurement({ silent: true });
}

/* ---------- как считали — в позиции счёта ---------- */
function measureNoteHtml(item) {
if (!item || !item.measure || !item.measure.text) return '';
const m = item.measure;
return `<details class="measure-note"><summary>Как считали${m.room ? ': ' + escapeHtml(m.room) : ''}</summary><div>${escapeHtml(m.text)}</div></details>`;
}
