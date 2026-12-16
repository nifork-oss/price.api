/* Интерактивная 3D-модель помещений. Использует существующие замеры и координаты плана квартиры. */
(function () {
'use strict';
let renderer, scene, camera, controls, host, resizeObserver;
let threeReady = null;
const WALL = 0.12;
const $ = id => document.getElementById(id);
const geometry = () => window.Calc3DGeometry;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Не удалось загрузить 3D-библиотеку: ' + src));
    document.head.appendChild(script);
  });
}
async function ensureThree() {
  if (window.THREE && window.THREE.OrbitControls) return;
  if (!threeReady) threeReady = (async () => {
    await loadScript('https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js');
    await loadScript('https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js');
    if (!window.THREE || !window.THREE.OrbitControls) throw new Error('3D-библиотека загружена не полностью');
  })().catch(error => { threeReady = null; throw error; });
  return threeReady;
}
function mat(color, roughness = 0.94) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
}
function addBox(parent, length, height, depth, x, y, z, angle, material) {
  if (!(length > 0.001 && height > 0.001 && depth > 0.001)) return;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, height, depth), material);
  mesh.position.set(x, y, z); mesh.rotation.y = angle;
  parent.add(mesh);
}
function wallSegment(parent, a, b, t0, t1, y0, y1, thickness, material) {
  if (t1 - t0 < 0.008 || y1 - y0 < 0.008) return;
  const dx = b[0] - a[0], dz = -(b[1] - a[1]);
  const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
  const t = (t0 + t1) / 2;
  const x = a[0] + ux * t, z = -a[1] + uz * t;
  addBox(parent, t1 - t0, y1 - y0, thickness, x, (y0 + y1) / 2, z, -Math.atan2(uz, ux), material);
}
function addWallOpening(parent, a, b, part, wallH, wallMat, trimMat, glassMat) {
  wallSegment(parent, a, b, part.start, part.end, part.top, wallH, WALL, wallMat);
  if (part.bottom > 0) wallSegment(parent, a, b, part.start, part.end, 0, part.bottom, WALL, wallMat);
  const mid = (part.start + part.end) / 2;
  if (part.type === 'window') {
    wallSegment(parent, a, b, part.start, part.end, part.bottom, part.top, 0.025, glassMat);
    wallSegment(parent, a, b, mid - 0.018, mid + 0.018, part.bottom, part.top, WALL * 1.2, trimMat);
  } else {
    wallSegment(parent, a, b, mid - 0.012, mid + 0.012, 0, part.top, WALL * 1.2, trimMat);
  }
}
function addRoom(parent, item, source) {
  const pts = item.pts || [];
  if (pts.length < 3 || !item.closed) return;
  const shape = new THREE.Shape();
  // SVG/2D-план хранит Y вниз. После поворота ShapeGeometry -90° мир получает Z=-Y.
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const floor = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat(0xe4e1d9));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.012; parent.add(floor);

  const measure = source && source.measure ? source.measure : {};
  const fallbackHeight = geometry().wallHeight(measure, 0);
  const wallMat = mat(0xd0d5dc), trimMat = mat(0x697586);
  const glassMat = new THREE.MeshBasicMaterial({ color: 0x7dbde5, transparent: true, opacity: 0.42, side: THREE.DoubleSide });
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.03) continue;
    const wallH = geometry().wallHeight(measure, i) || fallbackHeight;
    const openings = (item.openings || measure.openings || [])
      .flatMap(opening => geometry().openingSegments(opening, i, len, wallH))
      .sort((x, y) => x.start - y.start);
    let cursor = 0;
    openings.forEach(part => {
      const start = Math.max(cursor, part.start);
      if (start > cursor) wallSegment(parent, a, b, cursor, start, 0, wallH, WALL, wallMat);
      if (part.end > start) addWallOpening(parent, a, b, { ...part, start }, wallH, wallMat, trimMat, glassMat);
      cursor = Math.max(cursor, part.end);
    });
    wallSegment(parent, a, b, cursor, len, 0, wallH, WALL, wallMat);
  }
  if (typeof flatLabelPoint === 'function') {
    const p = flatLabelPoint(pts);
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#202833'; ctx.font = 'bold 42px Arial'; ctx.textAlign = 'center';
    ctx.fillText(String(item.name || 'Помещение').slice(0, 24), 256, 55);
    ctx.font = '32px Arial'; ctx.fillText((Math.round(flatPolyArea(pts) * 10) / 10).toLocaleString('ru-RU') + ' м²', 256, 100);
    const texture = new THREE.CanvasTexture(canvas);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
    label.position.set(p[0], Math.max(...pts.map((_, i) => geometry().wallHeight(measure, i))) + 0.18, -p[1]);
    label.scale.set(2.5, 0.62, 1); parent.add(label);
  }
}
function disposeScene() {
  if (!scene) return;
  scene.traverse(object => {
    if (object.geometry) object.geometry.dispose();
    if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach(material => {
      if (material.map) material.map.dispose();
      material.dispose();
    });
  });
}
function renderScene() { if (renderer && scene && camera) renderer.render(scene, camera); }
function buildScene() {
  disposeScene();
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9edf2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa3ad, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 0.85); sun.position.set(8, 12, 6); scene.add(sun);
  const group = new THREE.Group(); scene.add(group);
  const items = (typeof flatItems === 'function' ? flatItems() : []).filter(item => item.closed && item.pts && item.pts.length >= 3);
  const obj = typeof flatObj === 'function' ? flatObj() : null;
  const rooms = obj && typeof objectRooms === 'function' ? objectRooms(obj) : [];
  items.forEach(item => addRoom(group, item, rooms.find(room => room.id === item.id)));
  const bounds = new THREE.Box3().setFromObject(group);
  if (bounds.isEmpty()) return false;
  const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
  const max = Math.max(size.x, size.z, 3);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(max * 4, max * 4), mat(0xdfe4e9));
  ground.rotation.x = -Math.PI / 2; ground.position.set(center.x, -0.035, center.z); scene.add(ground);
  const grid = new THREE.GridHelper(max * 3, Math.max(10, Math.round(max * 2)), 0x9ba5b1, 0xcbd1d8);
  grid.position.set(center.x, -0.02, center.z); scene.add(grid);
  camera.position.set(center.x + max * 1.1, Math.max(4, max * 0.95), center.z + max * 1.1);
  controls.target.copy(center); controls.update(); renderScene();
  return true;
}
function close3D() {
  if (resizeObserver) resizeObserver.disconnect();
  resizeObserver = null;
  if (renderer) { renderer.dispose(); renderer.domElement.remove(); }
  renderer = scene = camera = controls = null;
  if (host) host.remove();
  host = null;
  // Не снимаем блокировку прокрутки, пока открыта родительская панель 2D-плана.
  const flatPanel = $('flatPanel');
  if (!flatPanel || !flatPanel.classList.contains('open')) document.body.classList.remove('measure-open');
}
async function open3D() {
  const obj = typeof flatObj === 'function' ? flatObj() : null;
  if (!obj) { alert('Сначала выберите объект.'); return; }
  const items = (typeof flatItems === 'function' ? flatItems() : []).filter(item => item.closed && item.pts && item.pts.length >= 3);
  if (!items.length) { alert('Нет замкнутых помещений для 3D-модели. Сначала замкните контур хотя бы одной комнаты в обмерном плане.'); return; }
  try {
    await ensureThree();
    close3D();
    host = document.createElement('div'); host.id = 'interactive3DPanel';
    host.innerHTML = '<div class="v3-head"><b>3D-план · ' + escapeHtml(obj.name || 'Объект') + '</b><div><button type="button" data-view="top">Сверху</button><button type="button" data-view="reset">Обзор</button><button type="button" data-close>✕</button></div></div><div class="v3-stage"></div><div class="v3-hint">Поворот — одним пальцем или мышью · Приближение — двумя пальцами или колёсиком · Перемещение — двумя пальцами или правой кнопкой</div>';
    document.body.appendChild(host); document.body.classList.add('measure-open');
    const stage = host.querySelector('.v3-stage');
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    stage.appendChild(renderer.domElement);
    camera = new THREE.PerspectiveCamera(45, stage.clientWidth / stage.clientHeight, 0.05, 500);
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.addEventListener('change', renderScene);
    if (!buildScene()) {
      close3D();
      alert('В выбранном объекте нет замкнутых контуров для построения 3D.');
      return;
    }
    host.querySelector('[data-close]').onclick = close3D;
    host.querySelector('[data-view="top"]').onclick = () => {
      const target = controls.target;
      camera.position.set(target.x, Math.max(8, camera.position.distanceTo(target)), target.z + 0.01);
      controls.update(); renderScene();
    };
    host.querySelector('[data-view="reset"]').onclick = buildScene;
    resizeObserver = new ResizeObserver(() => {
      if (!renderer || !stage.clientWidth || !stage.clientHeight) return;
      camera.aspect = stage.clientWidth / stage.clientHeight;
      camera.updateProjectionMatrix(); renderer.setSize(stage.clientWidth, stage.clientHeight); renderScene();
    });
    resizeObserver.observe(stage);
  } catch (error) {
    console.error('3D-план:', error);
    close3D();
    alert('Не удалось открыть 3D-план: ' + (error.message || error));
  }
}
function addButton() {
  const body = $('flatBody');
  if (!body || $('open3DPlanBtn')) return;
  const bar = body.querySelector('.flat-main-btns');
  if (!bar) return;
  const button = document.createElement('button');
  button.type = 'button'; button.id = 'open3DPlanBtn'; button.className = 'measure-open-btn';
  button.textContent = '3D-модель'; button.onclick = open3D;
  bar.appendChild(button);
}
function install() {
  if (typeof window.renderFlatPlan !== 'function') return;
  const original = window.renderFlatPlan;
  window.renderFlatPlan = function () { const result = original.apply(this, arguments); addButton(); return result; };
  addButton();
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && host) close3D(); });
}
const style = document.createElement('style');
style.textContent = `
#interactive3DPanel{position:fixed;inset:0;z-index:10020;background:#f4f6f8;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);font-family:inherit}
#interactive3DPanel .v3-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:#fff;border-bottom:1px solid #dfe3e8;min-height:54px}
#interactive3DPanel .v3-head b{font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#interactive3DPanel .v3-head div{display:flex;gap:5px;flex-shrink:0}
#interactive3DPanel button{border:1px solid #cfd5dd;background:#fff;color:#1d2733;border-radius:8px;padding:8px 10px;font:600 12px inherit;font-family:inherit;min-height:36px}
#interactive3DPanel .v3-stage{flex:1;min-height:0;position:relative;overflow:hidden;touch-action:none}
#interactive3DPanel canvas{display:block;width:100%;height:100%;outline:none}
#interactive3DPanel .v3-hint{background:#fff;border-top:1px solid #dfe3e8;padding:9px 12px;color:#5d6878;font-size:12px;line-height:1.4}
#open3DPlanBtn{background:#1d2733;color:#fff;border-color:#1d2733}
@media(max-width:480px){#interactive3DPanel .v3-head{align-items:flex-start;flex-wrap:wrap}#interactive3DPanel .v3-head b{width:100%}#interactive3DPanel .v3-head div{width:100%}#interactive3DPanel .v3-head button{flex:1}}
`;
document.head.appendChild(style);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();
