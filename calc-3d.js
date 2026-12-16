// Кабинет мастера — 3D-модель помещений по плану квартиры: пол, стены, двери, окна, балконные блоки.
// Контуры — из плана квартиры (flatItems), проёмы и высоты — как в «Рулетке» (openingSpan, openingVert, wallHeightOf).
// Оси: x плана → x сцены, y плана (вниз) → z сцены, высота — y сцены; вид сверху совпадает с 2D-планом.
(function () {
'use strict';
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js';
const ORBIT_URL = 'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js';
let renderer, scene, camera, controls, frame, host, resizeObserver, dirty = false;
let threeReady = null;
const WALL = 0.12;
const DOOR_H = 2.0, WIN_H = 1.4;
const $ = (id) => document.getElementById(id);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Не удалось загрузить 3D-библиотеку — нужен интернет'));
    document.head.appendChild(s);
  });
}
function ensureThree() {
  if (window.THREE && window.THREE.OrbitControls) return Promise.resolve();
  if (!threeReady) threeReady = (async () => {
    if (!window.THREE) await loadScript(THREE_URL);
    if (!window.THREE.OrbitControls) await loadScript(ORBIT_URL);
    if (!window.THREE || !window.THREE.OrbitControls) throw new Error('3D-библиотека загружена не полностью');
  })().catch(e => { threeReady = null; throw e; });
  return threeReady;
}

// Куски проёма на стене длиной len и высотой wallH — как в «Рулетке»:
// [{ a0, a1, y0, y1, kind: 'door' | 'window' }]; у балконного блока — дверь и окно рядом
function v3OpeningParts(o, len, wallH) {
  if (!o || !(openingWidth(o) > 0)) return [];
  const [a0, a1] = openingSpan(o, len);
  const v = openingVert(o, wallH);
  const top = y => Math.min(wallH, y);
  if (o.type === 'balcony') {
    const bp = balconyParts(o, a0, a1);
    const dh = v.y1 > 0 ? v.y1 : DOOR_H;
    const wy0 = v.y1 > v.y0 ? v.y0 : Math.max(0, dh - WIN_H);
    return [
      { a0: bp.door[0], a1: bp.door[1], y0: 0, y1: top(dh), kind: 'door' },
      { a0: bp.win[0], a1: bp.win[1], y0: wy0, y1: top(dh), kind: 'window' },
    ].filter(p => p.a1 - p.a0 > 0.02);
  }
  if (o.type === 'door') return [{ a0, a1, y0: 0, y1: top(v.y1 > 0 ? v.y1 : DOOR_H), kind: 'door' }];
  const h = v.y1 - v.y0 > 0 ? v.y1 - v.y0 : WIN_H;
  const y0 = v.y1 - v.y0 > 0 ? v.y0 : Math.max(0, Math.min(0.8, wallH - WIN_H));
  return [{ a0, a1, y0, y1: top(y0 + h), kind: 'window' }];
}

function mat(color, roughness = 0.9) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
}
function addBox(parent, length, height, depth, x, y, z, angle, material) {
  if (!(length > 0.001 && height > 0.001 && depth > 0.001)) return;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, height, depth), material);
  mesh.position.set(x, y, z); mesh.rotation.y = angle; mesh.castShadow = true; mesh.receiveShadow = true;
  parent.add(mesh);
}
// кусок стены от t0 до t1 вдоль стены a→b, от y0 до y1 по высоте
function wallSegment(parent, a, b, t0, t1, y0, y1, thickness, material) {
  if (t1 - t0 < 0.008 || y1 - y0 < 0.008) return;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
  const t = (t0 + t1) / 2;
  addBox(parent, t1 - t0, y1 - y0, thickness, a[0] + ux * t, (y0 + y1) / 2, a[1] + uz * t, -Math.atan2(uz, ux), material);
}
function addRoom(parent, item, source, mats) {
  const pts = item.pts || [];
  if (pts.length < 3 || !item.closed) return;
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], -pts[i][1]);
  shape.closePath();
  const floor = new THREE.Mesh(new THREE.ShapeGeometry(shape), mats.floor);
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.01; floor.receiveShadow = true;
  parent.add(floor);

  const m = source && source.measure ? source.measure : { height: item.h, wallHeights: item.wh };
  const openings = item.openings || m.openings || [];
  let maxH = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.03) continue;
    const H = Math.max(1.8, Math.min(6, wallHeightOf(m, i) || 2.7));
    maxH = Math.max(maxH, H);
    const parts = [];
    openings.forEach(o => { if (o && Number(o.wall) === i) parts.push(...v3OpeningParts(o, len, H)); });
    parts.sort((x, y) => x.a0 - y.a0);
    let cursor = 0;
    parts.forEach(p => {
      const s = Math.max(cursor, p.a0), e = Math.min(len, p.a1);
      if (e - s < 0.02) return;
      wallSegment(parent, a, b, cursor, s, 0, H, WALL, mats.wall);
      wallSegment(parent, a, b, s, e, p.y1, H, WALL, mats.wall);
      if (p.y0 > 0) wallSegment(parent, a, b, s, e, 0, p.y0, WALL, mats.wall);
      if (p.kind === 'window') wallSegment(parent, a, b, s, e, p.y0, p.y1, 0.03, mats.glass);
      else wallSegment(parent, a, b, s + 0.03, e - 0.03, 0, p.y1 - 0.02, 0.04, mats.door);
      cursor = e;
    });
    wallSegment(parent, a, b, cursor, len, 0, H, WALL, mats.wall);
  }
  // подпись над комнатой: название и площадь
  const p = flatLabelPoint(pts);
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = '#202833'; ctx.textAlign = 'center';
  ctx.font = 'bold 42px sans-serif'; ctx.fillText(String(item.name || 'Помещение').slice(0, 24), 256, 55);
  ctx.font = '32px sans-serif'; ctx.fillText((Math.round(flatPolyArea(pts) * 10) / 10).toLocaleString('ru-RU') + ' м²', 256, 100);
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false }));
  label.position.set(p[0], (maxH || 2.7) + 0.3, p[1]); label.scale.set(2.4, 0.6, 1);
  parent.add(label);
}
function disposeScene() {
  if (!scene) return;
  scene.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(mm => { if (mm.map) mm.map.dispose(); mm.dispose(); });
  });
}
function v3Closed() { return (typeof flatItems === 'function' ? flatItems() : []).filter(it => it.closed && (it.pts || []).length >= 3); }
function buildScene() {
  disposeScene();
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9edf2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a929c, 0.75));
  const sun = new THREE.DirectionalLight(0xffffff, 0.55);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  scene.add(sun, sun.target);
  const mats = {
    floor: mat(0xd9cbb0), wall: mat(0xf2efe8), door: mat(0x9a6b45),
    glass: new THREE.MeshStandardMaterial({ color: 0x6fb2e0, transparent: true, opacity: 0.5, roughness: 0.2 }),
  };
  const group = new THREE.Group(); scene.add(group);
  const obj = typeof flatObj === 'function' ? flatObj() : null;
  const rooms = obj ? objectRooms(obj) : [];
  v3Closed().forEach(item => addRoom(group, item, rooms.find(r => r.id === item.id), mats));
  const bounds = new THREE.Box3().setFromObject(group);
  if (!bounds.isEmpty()) {
    const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
    const max = Math.max(size.x, size.z, 3);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(max * 4, max * 4), mat(0xdfe4e9));
    ground.rotation.x = -Math.PI / 2; ground.position.set(center.x, -0.01, center.z); ground.receiveShadow = true; scene.add(ground);
    const grid = new THREE.GridHelper(max * 3, Math.max(10, Math.round(max * 3)), 0xa9b2bd, 0xd2d7dd);
    grid.position.set(center.x, -0.005, center.z); scene.add(grid);
    // тени — по размеру плана
    const sc = sun.shadow.camera; sc.left = sc.bottom = -max; sc.right = sc.top = max; sc.near = 0.5; sc.far = max * 6; sc.updateProjectionMatrix();
    sun.position.set(center.x + max * 0.8, max * 2, center.z + max * 0.6); sun.target.position.copy(center);
    // обзор: сбоку-сверху, весь план в кадре (на узком экране — дальше)
    const fit = max * 1.25 / Math.min(1, camera.aspect);
    camera.position.set(center.x + fit * 0.55, fit * 0.95, center.z + fit * 0.85);
    controls.target.set(center.x, 0, center.z); controls.update();
  }
  dirty = true;
}
function topView() {
  const t = controls.target;
  camera.position.set(t.x, Math.max(6, camera.position.distanceTo(t) * 1.1), t.z + 0.001);
  controls.update(); dirty = true;
}
function close3D() {
  if (frame) cancelAnimationFrame(frame);
  frame = null;
  if (resizeObserver) resizeObserver.disconnect();
  disposeScene();
  if (controls) controls.dispose();
  if (renderer) { renderer.dispose(); renderer.domElement.remove(); }
  renderer = scene = camera = controls = null;
  if (host) host.remove();
  host = null;
  // план квартиры под 3D ещё открыт — страница под ним по-прежнему не прокручивается
  const flat = $('flatPanel');
  if (!(flat && flat.classList.contains('open'))) document.body.classList.remove('measure-open');
}
async function open3D() {
  const obj = typeof flatObj === 'function' ? flatObj() : null;
  if (!obj) { alert('Сначала выберите объект.'); return; }
  if (!v3Closed().length) { alert('Для 3D нужна хотя бы одна замкнутая комната на плане: допишите стены в её замере.'); return; }
  try {
    await ensureThree();
  } catch (e) {
    alert(e.message || 'Не удалось загрузить 3D-библиотеку'); return;
  }
  close3D();
  host = document.createElement('div'); host.id = 'interactive3DPanel';
  host.innerHTML = '<div class="v3-head"><b>3D · ' + escapeHtml(obj.name || 'Объект') + '</b><div><button type="button" data-view="top">Сверху</button><button type="button" data-view="reset">Обзор</button><button type="button" data-close aria-label="Закрыть">✕</button></div></div><div class="v3-stage"></div><div class="v3-hint">Повернуть — одним пальцем · Приблизить — двумя пальцами · Сдвинуть — двумя пальцами</div>';
  document.body.appendChild(host); document.body.classList.add('measure-open');
  const stage = host.querySelector('.v3-stage');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  stage.appendChild(renderer.domElement);
  camera = new THREE.PerspectiveCamera(45, stage.clientWidth / Math.max(1, stage.clientHeight), 0.05, 500);
  controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = Math.PI * 0.495;
  controls.addEventListener('change', () => { dirty = true; });
  buildScene();
  host.querySelector('[data-close]').onclick = close3D;
  host.querySelector('[data-view="top"]').onclick = topView;
  host.querySelector('[data-view="reset"]').onclick = buildScene;
  resizeObserver = new ResizeObserver(() => {
    if (!renderer || !stage.clientWidth || !stage.clientHeight) return;
    camera.aspect = stage.clientWidth / stage.clientHeight; camera.updateProjectionMatrix();
    renderer.setSize(stage.clientWidth, stage.clientHeight); dirty = true;
  });
  resizeObserver.observe(stage);
  // перерисовываем только когда картинка меняется — батарея не тратится впустую
  const animate = () => {
    if (!renderer) return;
    frame = requestAnimationFrame(animate);
    controls.update();
    if (dirty) { dirty = false; renderer.render(scene, camera); }
  };
  animate();
}
function addButton() {
  const body = $('flatBody');
  if (!body || $('open3DPlanBtn')) return;
  const bar = body.querySelector('.flat-main-btns');
  if (!bar) return;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.id = 'open3DPlanBtn'; btn.className = 'measure-open-btn';
  btn.textContent = '3D-модель'; btn.onclick = open3D;
  bar.appendChild(btn);
}
function install() {
  if (typeof window.renderFlatPlan !== 'function') return;
  const original = window.renderFlatPlan;
  window.renderFlatPlan = function () { const result = original.apply(this, arguments); addButton(); return result; };
  addButton();
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && host) close3D(); });
}
window.v3OpeningParts = v3OpeningParts;   // для проверок
window.open3D = open3D;
window.close3D = close3D;
if (!document.head) return;   // проверки в Node — без страницы
const style = document.createElement('style');
style.textContent = `
#interactive3DPanel{position:fixed;inset:0;z-index:10020;background:#f4f6f8;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
#interactive3DPanel .v3-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:#fff;border-bottom:1px solid #dfe3e8;min-height:54px}
#interactive3DPanel .v3-head b{font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#interactive3DPanel .v3-head div{display:flex;gap:5px;flex-shrink:0}
#interactive3DPanel button{border:1px solid #cfd5dd;background:#fff;color:#1d2733;border-radius:8px;padding:8px 10px;font-size:12px;font-weight:600;font-family:inherit;min-height:36px;cursor:pointer}
#interactive3DPanel .v3-stage{flex:1;min-height:0;position:relative;overflow:hidden;touch-action:none}
#interactive3DPanel canvas{display:block;width:100%;height:100%;outline:none}
#interactive3DPanel .v3-hint{background:#fff;border-top:1px solid #dfe3e8;padding:9px 12px;color:#5d6878;font-size:12px;line-height:1.4}
#open3DPlanBtn{background:#1d2733;color:#fff;border-color:#1d2733}
@media(max-width:480px){#interactive3DPanel .v3-head{flex-wrap:wrap}#interactive3DPanel .v3-head b{width:100%}#interactive3DPanel .v3-head div{width:100%}#interactive3DPanel .v3-head button{flex:1}}
`;
document.head.appendChild(style);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();
