// Кабинет мастера — 3D-модель помещений по плану квартиры: пол, стены, двери, окна, балконные блоки.
// Контуры — из плана квартиры (flatItems), проёмы и высоты — как в «Рулетке» (openingSpan, openingVert, wallHeightOf).
// Закарнизные ниши и короба — с вкладки «Потолок» (ceilElStrips): ниша уходит вверх, короб свисает вниз.
// Уровни потолка (measure.ceil3d): поле выше полос на up, карниз по краю поля, зоны ниже (low), углубления (recess).
// Ленты и мелочи у окон (measure.tapes3d, measure.blocks3d) — только для 3D: поклеенные ленты зелёные, оставшиеся оранжевые.
// «Внутри» — вид с высоты глаз: осмотреться пальцем, перейти — касанием пола; потолок виден только снизу.
// Оси: x плана → x сцены, y плана (вниз) → z сцены, высота — y сцены; вид сверху совпадает с 2D-планом.
(function () {
'use strict';
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js';
const ORBIT_URL = 'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js';
let renderer, scene, camera, controls, frame, host, resizeObserver, dirty = false;
let threeReady = null;
let activeModel = null;
let lights = null, wallMaterials = new Set(), roofs = [], doorLeaves = [], tapeLabels = [], paints = [], cornices = [], finishTextures = [];
let inside = false, floors = [], labels = [], yaw = 0, pitch = 0, walk = null, look = null;
const EYE = 1.6;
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
// Номера стен с окнами до плиты в 3D начинаются с 1. Замер не меняется.
function v3OpeningParts(o, len, wallH, levels) {
  if (!o || !(openingWidth(o) > 0)) return [];
  let [a0, a1] = openingSpan(o, len);
  // exact3d — окно до самого угла: «Рулетка» держит проём не шире 90% стены
  if (o.exact3d && o.from !== 'end') { a0 = Math.min(len, v3Num(o.off)); a1 = Math.min(len, a0 + openingWidth(o)); }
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
  if (o.type === 'door') {
    const p = { a0, a1, y0: 0, y1: top(v.y1 > 0 ? v.y1 : DOOR_H), kind: o.pass ? 'pass' : 'door' };
    const r = o.pass ? Math.min(v3Num(o.archRadius), (a1 - a0) / 2, Math.max(0, p.y1 - 0.1)) : 0;
    if (r > 0) p.radius = r;
    if (o.pass && v3Num(o.archTrimMm) > 0) p.trim = Math.min(0.2, v3Num(o.archTrimMm) / 1000);
    return [p];
  }
  const h = v.y1 - v.y0 > 0 ? v.y1 - v.y0 : WIN_H;
  const y0 = v.y1 - v.y0 > 0 ? v.y0 : Math.max(0, Math.min(0.8, wallH - WIN_H));
  return [{ a0, a1, y0, y1: o.type === 'window' && Array.isArray(levels?.windowToSlab) &&
    levels.windowToSlab.includes(Number(o.wall) + 1) ? wallH : top(y0 + h), kind: 'window' }];
}

function mat(color, roughness = 0.9) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
}
const V3_FINISHES = {
  paint: { label:'Покраска', color:'#f8f6f0' },
  decor: { label:'Декоративка', color:'#c7a687' },
  wallpaper: { label:'Обои', color:'#e4cabb' },
  tile: { label:'Плитка', color:'#ffffff' },
  bare: { label:'Без отделки', color:'#a9a29a' },
};

function v3FinishSpec(value) {
  const style=value && V3_FINISHES[value.kind];
  if (!style || !Object.hasOwn(V3_FINISHES,value.kind)) return null;
  const color=/^#[0-9a-f]{6}$/i.test(value.color || '') ? value.color : style.color;
  const pattern=v3TextureKey(value.pattern,{decor:'suede',wallpaper:'linen',tile:'glaze'}[value.kind]);
  return {kind:value.kind,color,...(pattern ? {pattern} : {})};
}

function v3TextureKey(value, fallback) {
  if (typeof V3Texture === 'undefined') return null;
  if (V3Texture.has(value)) return value;
  return V3Texture.has(fallback) ? fallback : null;
}

function v3Map(mats,key) {
  if (!mats.finishMaps) mats.finishMaps=new Map();
  if (!mats.finishMaps.has(key)) {
    const map=V3Texture.map(THREE,key);
    map.anisotropy=Math.min(8,renderer?.capabilities.getMaxAnisotropy() || 1);
    mats.finishMaps.set(key,map);
    finishTextures.push(map);
  }
  return mats.finishMaps.get(key);
}

function v3DecorMaps(mats,key) {
  if (!mats.decorMaps) mats.decorMaps=new Map();
  if (!mats.decorMaps.has(key)) {
    const maps=V3Texture.decorMaps(THREE,key);
    for(const texture of Object.values(maps)) {
      texture.anisotropy=Math.min(8,renderer?.capabilities.getMaxAnisotropy() || 1);
      finishTextures.push(texture);
    }
    mats.decorMaps.set(key,maps);
  }
  return mats.decorMaps.get(key);
}

function v3FloorMaterial(mats,spec) {
  const key=v3TextureKey(spec?.pattern);
  if (!key) return mats.floor;
  if (!mats.floorFinishes) mats.floorFinishes=new Map();
  if (!mats.floorFinishes.has(key)) {
    const material=mat(0xffffff,key.includes('Marble') ? 0.4 : 0.88);
    material.map=v3Map(mats,key);
    mats.floorFinishes.set(key,material);
  }
  return mats.floorFinishes.get(key);
}

function v3WallSections(m,i,s,e) {
  const rows=Array.isArray(m.finish3d?.sections) ? m.finish3d.sections : [];
  const relevant=rows.slice(0,40).filter(r=>r?.wall===i).map(r=>({
    start:Math.max(s,v3Num(r.from)),end:Math.min(e,r.to==null ? e : v3Num(r.to)),finish:v3FinishSpec(r),
  })).filter(r=>r.finish && r.end>r.start);
  const pts=[...new Set([s,e,...relevant.flatMap(r=>[r.start,r.end])])].sort((a,b)=>a-b);
  return pts.slice(1).map((b,j)=>{
    const a=pts[j], mid=(a+b)/2;
    return {start:a,end:b,finish:relevant.find(r=>mid>=r.start && mid<r.end)?.finish || null};
  });
}

function v3WallMaterial(mats,spec) {
  if (!spec) return mats.wall;
  if (!mats.finishes) mats.finishes=new Map();
  const key=spec.kind+':'+spec.color+(spec.pattern ? ':'+spec.pattern : '');
  if (!mats.finishes.has(key)) {
    const material=mat(spec.color,spec.kind==='paint' ? 0.78 : 1);
    if (spec.kind==='decor' && V3Texture.hasDecor(spec.pattern)) {
      Object.assign(material,v3DecorMaps(mats,spec.pattern));
      material.bumpScale=spec.pattern==='suede' ? 0.0025 : 0.0045;
    } else if (spec.pattern) {
      material.map=v3Map(mats,spec.pattern);
    }
    mats.finishes.set(key,material);
    wallMaterials.add(material);
  }
  return mats.finishes.get(key);
}

function v3WallFinish(m,i) {
  const finish=m.finish3d;
  const wall=v3FinishSpec(finish?.wall);
  const lower=v3FinishSpec(finish?.lower);
  const line=lower && typeof molWallLayout==='function' ? molWallLayout(m,i).lines[0] : null;
  return {wall,lower:line ? lower : null,split:line?.y || 0};
}

// Слой на боковых и верхнем откосах, внутрь проёма выступает только на миллиметры.
function v3Reveal(parent,a,b,s,e,lo,hi,material) {
  const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
  const dx=(b[0]-a[0])/length,dz=(b[1]-a[1])/length;
  const angle=-Math.atan2(dz,dx), eps=0.003;
  const box=(x,y,w,h)=>addBox(parent,w,h,WALL,a[0]+dx*x,y,a[1]+dz*x,angle,material);
  box(s+eps/2,(lo+hi)/2,eps,hi-lo);
  box(e-eps/2,(lo+hi)/2,eps,hi-lo);
  box((s+e)/2,hi-eps/2,e-s,eps);
}

function addBox(parent, length, height, depth, x, y, z, angle, material, joins) {
  if (!(length > 0.001 && height > 0.001 && depth > 0.001)) return;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, height, depth), material);
  if (joins) {
    // Продлеваем только наружную грань до биссектрисы угла.
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x0 = pos.getX(i), z0 = pos.getZ(i);
      pos.setX(i, x0 < 0 ? x0 - Math.max(0, z0 * joins[0]) : x0 + Math.max(0, z0 * joins[1]));
    }
    mesh.geometry.computeVertexNormals();
  }
  mesh.position.set(x, y, z); mesh.rotation.y = angle; mesh.castShadow = mesh.receiveShadow = !material.transparent;
  parent.add(mesh);
  return mesh;
}
// кусок стены от t0 до t1 вдоль стены a→b, от y0 до y1 по высоте
function wallSegment(parent, a, b, t0, t1, y0, y1, thickness, material, joins) {
  if (t1 - t0 < 0.008 || y1 - y0 < 0.008) return;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
  const t = (t0 + t1) / 2;
  const h=(y0+y1)/2;
  const mesh=addBox(parent,t1-t0,y1-y0,thickness,a[0]+ux*t,h,a[1]+uz*t,-Math.atan2(uz,ux),material,
    joins && [t0 < 1e-6 ? joins[0] : 0, t1 > len - 1e-6 ? joins[1] : 0]);
  if (mesh && material.map) {
    const {position,uv}=mesh.geometry.attributes;
    for (let i=0;i<uv.count;i++) uv.setXY(i,t+position.getX(i),h+position.getY(i));
  }
}
// Уровни потолка из замера в координатах плана квартиры:
// measure.ceil3d = { up: '0,2', cornice: true, low: [[[x, y], …], …], recess: [{ rect: [x0, y0, x1, y1], r: '0,45', h: '0,07' }] }
// (точки — как на чертеже замера, от его первого угла). Без ceil3d потолок плоский, коробы свисают вниз.
function v3Num(v) { const n = typeof v === 'number' ? v : (typeof mNum === 'function' ? mNum(v) : parseFloat(String(v || '').replace(',', '.'))); return n > 0 ? n : 0; }
function v3RoundRect(x0, y0, x1, y1, r) {
  const out = [], seg = 18;
  r = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  if (!r) return [[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
  const corner = (cx, cy, a0) => { for (let k = 0; k <= seg; k++) { const a = a0 + k / seg * Math.PI / 2; out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
  corner(x1 - r, y0 + r, -Math.PI / 2); corner(x1 - r, y1 - r, 0); corner(x0 + r, y1 - r, Math.PI / 2); corner(x0 + r, y0 + r, Math.PI);
  return out;
}
function v3Levels(room) {
  const c = room && room.measure && room.measure.ceil3d, plan = room && room.plan;
  if (!c || typeof c !== 'object' || !plan) return null;
  const sh = q => Array.isArray(q) && q.length === 2 && isFinite(q[0]) && isFinite(q[1]) ? [Number(q[0]) + plan.x, Number(q[1]) + plan.y] : null;
  const poly = list => { const p = (Array.isArray(list) ? list : []).map(sh); return p.length >= 3 && p.every(Boolean) ? p : null; };
  const recess = (Array.isArray(c.recess) ? c.recess : []).map(e => {
    const h = Math.min(0.5, v3Num(e && e.h) || 0.05);
    const rect = ceilRecessRect(e);
    if (rect) {
      const [x0, y0, x1, y1] = rect;
      const at = d => v3RoundRect(x0 + plan.x - d, y0 + plan.y - d, x1 + plan.x + d, y1 + plan.y + d, v3Num(e.r) && v3Num(e.r) + d);
      const pts = at(0);
      // теневой зазор: наружный лист борта не доходит до верха на gap, внутренний — глубже на толщину листа gapDepth
      const g = Math.min(v3Num(e.gap), h / 2), gap = g > 0 ? { h: g, pts: at(Math.min(0.1, v3Num(e.gapDepth) || 0.0125)) } : null;
      return { pts, h, ...(gap && { gap }), cornice: e.cornice === true, profile: e.corniceMm };
    }
    const p = poly(e && e.pts);
    return p ? { pts: p, h } : null;
  }).filter(Boolean);
  // арки: проём от a до b (по оси простенка), толщина t, верх top, скругление углов r; над аркой — стена до поля
  const arches = (Array.isArray(c.arches) ? c.arches : []).map(e => {
    const line = e?.flush || e;
    const a = sh(line?.a), b = sh(line?.b);
    if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.3) return null;
    return { a, b, flush: !!e.flush, t: v3Num(line.t) || v3Num(e.t) || 0.2, top: v3Num(e.top) || 2.2, r: v3Num(e.r) };
  }).filter(Boolean);
  const noTrim = (Array.isArray(c.noCornice) ? c.noCornice : []).map(poly).filter(Boolean);
  return { noTrim, profile: c.corniceMm, up: Math.min(1, v3Num(c.up)), down: Math.min(1, v3Num(c.down)), cornice: c.cornice !== false, low: (Array.isArray(c.low) ? c.low : []).map(poly).filter(Boolean), recess, arches };
}
// Перемычка над аркой: стена от скруглённого верха проёма до потолка
function v3Arch(parent, ar, ceilY, material) {
  const W = Math.hypot(ar.b[0] - ar.a[0], ar.b[1] - ar.a[1]), top = Math.min(ar.top, ceilY - 0.02);
  if (!(top > 0.5) || ceilY - top < 0.02) return;
  const r = Math.max(0, Math.min(ar.r, W / 2, top - 0.1));
  const sh = v3ProfilePath([[0,ceilY], ...v3ArchHead(W, top, r), [W,ceilY]]);
  v3WallProfile(parent, sh, ar.a, ar.b, ar.t, -ar.t / 2, material, false).castShadow = true;
}

function v3ArchHead(w, top, r) {
  if (!r) return [[0,top],[w,top]];
  const points = [];
  for (const [cx,start] of [[r,Math.PI],[w-r,Math.PI/2]]) {
    for (let k=0;k<=24;k++) {
      const t=start-k*Math.PI/48;
      points.push([cx+Math.cos(t)*r,top-r+Math.sin(t)*r]);
    }
  }
  return points;
}

function v3ProfilePath(points, Type=THREE.Shape) {
  const sh=new Type();
  sh.moveTo(...points[0]); points.slice(1).forEach(p=>sh.lineTo(...p)); sh.closePath();
  return sh;
}

function v3WallProfile(parent, shape, a, b, depth, offset, material, decoration=true) {
  const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
  const X=new THREE.Vector3((b[0]-a[0])/length,0,(b[1]-a[1])/length);
  const Y=new THREE.Vector3(0,1,0), Z=new THREE.Vector3().crossVectors(X,Y);
  const mesh=new THREE.Mesh(new THREE.ExtrudeGeometry(shape,{depth,bevelEnabled:false}),material);
  mesh.matrixAutoUpdate=false;
  mesh.matrix.makeBasis(X,Y,Z).setPosition(a[0]+Z.x*offset,0,a[1]+Z.z*offset);
  mesh.receiveShadow=true;
  mesh.userData.walkThroughTrim=decoration;
  parent.add(mesh);
  return mesh;
}

function v3TrimOffset(sign, depth) { return sign>0 ? WALL/2-0.001 : -WALL/2-depth+0.001; }

function v3GklCutout(item,length,height) {
  const [x,width,bottom,shoulder,neck,top,radius,depth]=
    ['x','width','bottom','shoulder','neck','top','radius','depth'].map(k=>v3Num(item[k]));
  if (!(x>=0.02 && width>neck && neck>0.2 && x+width<length-0.02 &&
      bottom>0 && shoulder>bottom && top>shoulder && top<height-0.02 &&
      radius>0 && radius<=neck/2 && top-radius>shoulder && depth>=0.02 && depth<=0.4)) return null;
  const inset=(width-neck)/2, left=x+inset, right=left+neck;
  const head=v3ArchHead(neck,top,radius).map(([a,b])=>[a+left,b]);
  return {depth,points:[[x,bottom],[x,shoulder],[left,shoulder],...head,[right,shoulder],[x+width,shoulder],[x+width,bottom]]};
}

// Старая ниша прилегает к стене; отдельная перегородка задаётся осью на плане.
function v3GklNiche(m,i,length,height) {
  const item=Array.isArray(m.wall3dNiches) && m.wall3dNiches.find(n=>n?.wall===i);
  if (!item || (m.openings || []).some(o=>o.wall===i && openingWidth(o)>0)) return null;
  return v3GklCutout(item,length,height);
}

function v3GklScreens(room,height) {
  const rows=room?.measure?.wall3dScreens, plan=room?.plan;
  if (!plan || !Array.isArray(rows) || ![plan.x,plan.y].every(Number.isFinite)) return [];
  const point=p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite)
    ? [plan.x+p[0],plan.y+p[1]] : null;
  return rows.slice(0,12).flatMap(item=>{
    const a=point(item?.a),b=point(item?.b);
    if (!a || !b) return [];
    const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const cutout=v3GklCutout(item,length,height);
    return cutout ? [{a,b,length,...cutout}] : [];
  });
}

function v3AddGklScreens(parent,room,height,mats) {
  const wall=v3WallMaterial(mats,v3FinishSpec(room?.measure?.finish3d?.wall));
  for (const screen of v3GklScreens(room,height)) {
    const {a,b,length,depth,points}=screen;
    const shape=v3ProfilePath([[0,0],[length,0],[length,height],[0,height]]);
    shape.holes.push(v3ProfilePath(points,THREE.Path));
    const mesh=v3WallProfile(parent,shape,a,b,depth,-depth/2,wall,false);
    mesh.castShadow=true;
    mesh.userData.gklScreen=true;
  }
}

function v3WallExtras(parent,m,i,a,b,length,height,sign,wall,mats) {
  const rect=(x0,y0,x1,y1)=>[[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
  if (m.finish3d?.showUnfinished && typeof coversCompute==='function') {
    const bare=v3WallMaterial(mats,v3FinishSpec({kind:'bare'}));
    for (const piece of coversCompute(m).pieces.filter(p=>p.wall===i)) {
      const [x0,x1]=piece.span;
      if (x1-x0<=0.005 || piece.top-piece.bottom<=0.005) continue;
      const shape=v3ProfilePath(rect(x0,piece.bottom,x1,piece.top));
      v3WallProfile(parent,shape,a,b,0.004,v3TrimOffset(sign,0.004),bare);
    }
  }
  const niche=v3GklNiche(m,i,length,height);
  if (!niche) return;
  const shape=v3ProfilePath(rect(0,0,length,height));
  shape.holes.push(v3ProfilePath(niche.points,THREE.Path));
  const mesh=v3WallProfile(parent,shape,a,b,niche.depth,v3TrimOffset(sign,niche.depth),wall,false);
  mesh.userData.gklNiche=true;
}

function v3OpeningTrim(parent,a,b,w,h,r,trim,sign,material) {
  if (!(trim>0)) return;
  const outer=v3ArchHead(w+2*trim,h+trim,r ? r+trim : 0).map(([x,y])=>[x-trim,y]);
  const inner=v3ArchHead(w,h,r).reverse();
  const shape=v3ProfilePath([[-trim,0],...outer,[w+trim,0],[w,0],...inner,[0,0]]);
  const depth=0.012;
  v3WallProfile(parent,shape,a,b,depth,v3TrimOffset(sign,depth),material);
}
// Карниз по краю поля: кандидаты — стены, кромки коробов, края зон ниже; остаются куски, за которыми поле
function v3Cornice(parent, roomPts, strips, lv, FIELD, mats, inset=WALL/2, fasciaHeight=0) {
  const boxes = strips.filter(st => st.type === 'box').map(st => st.poly), niches = strips.filter(st => st.type === 'niche').map(st => st.poly);
  // Лицевые грани перемычек продолжают стену над проёмом.
  const archFeet = (lv.arches || []).map(raw => {
    const ar = v3FitArch(raw, roomPts);
    const L = Math.hypot(ar.b[0] - ar.a[0], ar.b[1] - ar.a[1]), nx = -(ar.b[1] - ar.a[1]) / L * (ar.t / 2), nz = (ar.b[0] - ar.a[0]) / L * (ar.t / 2);
    return [[ar.a[0] + nx, ar.a[1] + nz], [ar.b[0] + nx, ar.b[1] + nz], [ar.b[0] - nx, ar.b[1] - nz], [ar.a[0] - nx, ar.a[1] - nz]];
  });
  // Строим границу видимого поля по пересечениям, без дискретизации по 5 см.
  const sub = (a,b) => [a[0]-b[0], a[1]-b[1]];
  const add = (a,b,t=1) => [a[0]+b[0]*t, a[1]+b[1]*t];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
  const cross = (a,b) => a[0]*b[1]-a[1]*b[0];
  const normal = (a,b) => {
    const [x,y] = sub(b,a), l = Math.hypot(x,y) || 1;
    return [-y/l,x/l];
  };
  // Пересечение двух параллельно смещённых прямых. Ограничиваем вылет на острых углах.
  const bisector = (a,b) => {
    const d = Math.max(0.125, 1+dot(a,b));
    return [(a[0]+b[0])/d,(a[1]+b[1])/d];
  };
  const sign = flatArea2(roomPts)>0 ? 1 : -1;
  const walls = roomPts.map((p,i) => {
    const a = roomPts[(i+roomPts.length-1)%roomPts.length], b = roomPts[(i+1)%roomPts.length];
    return add(p,bisector(normal(a,p),normal(p,b)),sign*inset);
  });
  const blocked = [...boxes,...lv.low,...niches,...archFeet,...(lv.noTrim || [])];
  const field = p => inPoly(...p,walls) && !blocked.some(poly => inPoly(...p,poly));
  const edges = [];
  for (const poly of [walls,...blocked]) {
    poly.forEach((a,i) => {
      const b = poly[(i+1)%poly.length], v = sub(b,a);
      if (dot(v,v)>1e-10) edges.push({a,b,v, trim:poly===walls || boxes.includes(poly) || lv.low.includes(poly) || archFeet.includes(poly)});
    });
  }
  const key = p => p.map(v=>Math.round(v*1e5)).join(',');
  const segments = new Map(), joints = new Map();
  for (const {a,b,v,trim} of edges) {
    if (!trim) continue;
    const cuts = [0,1], n = normal(a,b);
    for (const e of edges) {
      const d = cross(v,e.v), r = sub(e.a,a);
      if (Math.abs(d)<1e-9) {
        if (Math.abs(cross(r,v))<1e-9) cuts.push(dot(r,v)/dot(v,v),dot(sub(e.b,a),v)/dot(v,v));
      } else {
        const u = cross(r,v)/d;
        if (u>=-1e-8 && u<=1+1e-8) cuts.push(cross(r,e.v)/d);
      }
    }
    cuts.sort((x,y)=>x-y);
    for (let i=1;i<cuts.length;i++) {
      const lo=cuts[i-1], hi=cuts[i];
      if (lo<0 || hi>1 || hi-lo<1e-8) continue;
      const mid=add(a,v,(lo+hi)/2);
      const left=field(add(mid,n,0.0001)), right=field(add(mid,n,-0.0001));
      if (left===right) continue;
      const ends=[add(a,v,lo),add(a,v,hi)], ids=ends.map(key);
      const id=ids.slice().sort().join('|');
      if (ids[0]===ids[1] || segments.has(id)) continue;
      const inward = left ? n : [-n[0],-n[1]];
      segments.set(id,{ends,ids,inward});
      ids.forEach(k=>{
        if (!joints.has(k)) joints.set(k,[]);
        joints.get(k).push(inward);
      });
    }
  }
  // Оба участка получают общий запил, включая переходы стена–короб и углы низких зон.
  const h = Math.max(fasciaHeight,Math.min(0.5,v3Num(lv.profile?.height)/1000 || 0.17));
  const w = Math.min(0.5,v3Num(lv.profile?.width)/1000 || 0.15);
  const pos = [];
  for (const {ends,ids,inward} of segments.values()) {
    const dirs = ids.map(id=>{
      const ns = joints.get(id);
      return ns.length===2 ? bisector(ns[0],ns[1]) : inward;
    });
    const section = (i,t) => {
      const p=add(ends[i],dirs[i],w*(1-Math.cos(t)));
      return [p[0],FIELD-h*(1-Math.sin(t)),p[1]];
    };
    for (let k=0;k<12;k++) {
      const t=k*Math.PI/24, u=(k+1)*Math.PI/24;
      const A=section(0,t), B=section(1,t), C=section(1,u), D=section(0,u);
      pos.push(...A,...B,...C,...A,...C,...D);
      // Закрываем свободные торцы у ниш и арок.
      if (joints.get(ids[0]).length===1) pos.push(ends[0][0],FIELD,ends[0][1],...D,...A);
      if (joints.get(ids[1]).length===1) pos.push(ends[1][0],FIELD,ends[1][1],...B,...C);
    }
  }
  if (!pos.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const mesh=new THREE.Mesh(g,mats.cornice);
  mesh.userData.walkThroughTrim=true;
  parent.add(mesh); cornices.push(mesh);
}
// дверное полотно, приоткрытое внутрь комнаты (на 80°) — сквозь проём видно соседнюю комнату
function addDoorLeaf(parent, a, b, t0, t1, h, inner, material) {
  const w = t1 - t0;
  if (w < 0.1 || h < 0.1) return;
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
  let nx = -uz, nz = ux;
  if ((inner[0] - a[0]) * nx + (inner[1] - a[1]) * nz < 0) { nx = -nx; nz = -nz; }
  const th = 80 * Math.PI / 180, ddx = ux * Math.cos(th) + nx * Math.sin(th), ddz = uz * Math.cos(th) + nz * Math.sin(th);
  const hx = a[0] + ux * t0 + nx * (WALL / 2), hz = a[1] + uz * t0 + nz * (WALL / 2);
  const leaf = addBox(parent, w, h, 0.04, hx + ddx * w / 2, h / 2, hz + ddz * w / 2, -Math.atan2(ddz, ddx), material);
  if (leaf) doorLeaves.push(leaf);
}
// Полосы ниш и коробов комнаты в координатах плана квартиры:
// [{ type: 'niche' | 'box', h, light, poly: [s0, s1, b, a], cutA, cutB }]
// Скруглённые углы стен — только в 3D: measure.round3d = [{ wall: 8, r: 0.2 }] — угол, с которого начинается стена 8 (с единицы).
// Радиус — по оси стены, не больше почти половины соседних стен. Номера стен не меняются: стены укорочены (cuts), угол — дугой (arcs).
function v3RoundCorners(pts, list) {
  const n = pts.length, cuts = pts.map(() => [0, 0]), arcs = new Map();
  (Array.isArray(list) ? list : []).forEach(e => {
    const i = Number(e?.wall) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= n || arcs.has(i)) return;
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 < 0.05 || l2 < 0.05) return;
    const u = [(b[0] - a[0]) / l1, (b[1] - a[1]) / l1], v = [(c[0] - b[0]) / l2, (c[1] - b[1]) / l2];
    const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]), half = Math.tan(Math.abs(turn) / 2);
    if (Math.abs(turn) < 0.1 || Math.abs(turn) > 2.6) return;
    const t = Math.min(v3Num(e.r) * half, l1 * 0.45, l2 * 0.45), r = t / half, k = Math.sign(turn);
    if (!(t > 0.01)) return;
    const from = [b[0] - u[0] * t, b[1] - u[1] * t], o = [from[0] - u[1] * k * r, from[1] + u[0] * k * r], a0 = Math.atan2(from[1] - o[1], from[0] - o[0]);
    arcs.set(i, Array.from({ length: 13 }, (_, j) => [o[0] + Math.cos(a0 + turn * j / 12) * r, o[1] + Math.sin(a0 + turn * j / 12) * r]));
    cuts[(i + n - 1) % n][1] = t; cuts[i][0] = t;
  });
  return { cuts, arcs, poly: pts.flatMap((p, i) => arcs.get(i) || [p]) };
}
// Ленты из замера: measure.tapes3d = [{ n: 1, done: true, name: 'Холл, угол', p: [[x, y, высота], …] }], у арки вместо p —
// arch: номер арки с нуля и side: ±1 (сторона). Точки — как на чертеже замера, от его первого угла; лежащие на стене
// сдвигаются на её лицевую грань. Возвращает точки в координатах плана квартиры.
function v3Tapes(room, base, moved, levels) {
  const list = room?.measure?.tapes3d, plan = room?.plan;
  if (!Array.isArray(list) || !plan || !base?.length) return [];
  const sign = flatArea2(base) > 0 ? 1 : -1, n = base.length;
  const snap = ([x, y, z]) => {
    const p = [Number(x) + plan.x, Number(y) + plan.y];
    let out = p.slice();
    const corner = base.findIndex(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.03);
    if (corner >= 0) out = moved[corner].slice();
    for (let i = 0; i < n; i++) {
      const a = base[i], b = base[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 0.03) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len / len));
      if (Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) > 0.03) continue;
      out[0] -= dy / len * sign * WALL / 2; out[1] += dx / len * sign * WALL / 2;
    }
    return [out[0], out[1], Number(z)];
  };
  return list.slice(0, 300).map(e => {
    if (!e || typeof e !== 'object') return null;
    let pts = null;
    if (Number.isInteger(e.arch)) {
      const src = levels?.arches?.[e.arch];
      if (!src) return null;
      const ar = v3FitArch(src, moved), W = Math.hypot(ar.b[0] - ar.a[0], ar.b[1] - ar.a[1]);
      const ux = (ar.b[0] - ar.a[0]) / W, uy = (ar.b[1] - ar.a[1]) / W, k = (e.side < 0 ? -1 : 1) * ar.t / 2;
      const at = (d, z) => [ar.a[0] + ux * d - uy * k, ar.a[1] + uy * d + ux * k, z];
      pts = [at(0, 0), ...v3ArchHead(W, ar.top, Math.min(ar.r, W / 2)).map(([d, z]) => at(d, z)), at(W, 0)];
    } else if (Array.isArray(e.p) && e.p.length >= 2 && e.p.every(q => Array.isArray(q) && q.length === 3 && q.every(v => Number.isFinite(Number(v))))) pts = e.p.map(snap);
    return pts ? { n: Number(e.n) || 0, done: !!e.done, name: String(e.name || '').slice(0, 80), pts } : null;
  }).filter(Boolean);
}
function v3AddTapes(parent, tapes, mats, middle) {
  const T = 0.034, up = new THREE.Vector3(0, 1, 0);
  tapes.forEach(t => {
    const V = t.pts.map(([x, y, z]) => new THREE.Vector3(x, z, y));
    for (let i = 1; i < V.length; i++) {
      const d = V[i].clone().sub(V[i - 1]), len = d.length();
      if (len < 0.001) continue;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(T, len + T * 0.6, T), t.done ? mats.tapeDone : mats.tapeLeft);
      mesh.position.copy(V[i - 1]).addScaledVector(d, 0.5);
      mesh.quaternion.setFromUnitVectors(up, d.normalize());
      mesh.userData.walkThroughTrim = true;
      parent.add(mesh);
    }
    if (!t.n) return;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = t.done ? '#137a35' : '#c4470b'; ctx.beginPath(); ctx.arc(32, 32, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(t.n), 32, 34);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false }));
    const k = Math.floor(V.length / 2), at = V.length === 2 ? V[0].clone().lerp(V[1], 0.5 + (t.n % 3 - 1) * 0.08) : V[k].clone();
    // номер чуть отходит от стены к середине комнаты, чтобы не тонул в ней
    const c = middle(at.x, at.z), to = new THREE.Vector3(c[0] - at.x, 0, c[1] - at.z);
    if (to.length() > 0.01) at.addScaledVector(to.normalize(), 0.14);
    if (V.every(q => q.y > 2.7)) at.y -= 0.1;
    label.position.copy(at); label.scale.set(0.15, 0.15, 1); label.visible = false;
    label.userData.tape = t;
    parent.add(label); tapeLabels.push(label);
  });
}
// Выступы, глухие полосы и подоконная часть: measure.blocks3d = [{ rect: [x0, y0, x1, y1], z: [низ, верх], gkl: true }]
function v3AddBlocks(parent, room, mats) {
  const plan = room?.plan, list = room?.measure?.blocks3d;
  if (!plan || !Array.isArray(list)) return;
  list.slice(0, 60).forEach(e => {
    const r = Array.isArray(e?.rect) ? e.rect.map(Number) : [], z = Array.isArray(e?.z) ? e.z.map(Number) : [];
    if (r.length !== 4 || z.length !== 2 || ![...r, ...z].every(Number.isFinite)) return;
    addBox(parent, r[2] - r[0], z[1] - z[0], r[3] - r[1], (r[0] + r[2]) / 2 + plan.x, (z[0] + z[1]) / 2, (r[1] + r[3]) / 2 + plan.y, 0, e.gkl ? mats.gkl : mats.block);
  });
}
// Что посчитано в счетах: measure.paint3d — прозрачная раскраска поверх стен и потолка, только для 3D.
// { s: 'm2' | 'pm', name, … } и одно из: wall — номер стены с единицы (проёмы вырезаются); arc — скруглённый угол round3d
// с этим номером; path: [[x, y], …] и z: [низ, верх] — вертикальная полоса; ceil: [[x, y], …], z и hole — кусок потолка;
// arch и side — стена над аркой. Координаты — как на чертеже замера.
// Прямоугольники стены от t0 до t1 и от z0 до z1 за вычетом проёмов: [[t0, t1, z0, z1], …]
function v3PaintRects(t0, t1, z0, z1, parts) {
  const xs = [...new Set([t0, t1, ...parts.flatMap(p => [p.a0, p.a1])])].filter(x => x >= t0 && x <= t1).sort((a, b) => a - b), out = [];
  for (let i = 1; i < xs.length; i++) {
    const a = xs[i - 1], b = xs[i], mid = (a + b) / 2;
    if (b - a < 0.002) continue;
    let z = z0;
    parts.filter(p => p.a0 < mid && p.a1 > mid).sort((p, q) => p.y0 - q.y0).forEach(p => {
      if (p.y0 - z > 0.002) out.push([a, b, z, Math.min(z1, p.y0)]);
      z = Math.max(z, p.y1);
    });
    if (z1 - z > 0.002) out.push([a, b, z, z1]);
  }
  return out;
}
function v3AddPaint(parent, room, item, pts, round, lv, mats) {
  const list = room?.measure?.paint3d, plan = room?.plan;
  if (!Array.isArray(list) || !plan) return;
  const D = WALL / 2 + 0.006, n = pts.length, sign = flatArea2(pts) > 0 ? 1 : -1;
  const dir = i => { const a = pts[(i + n) % n], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l, l]; };
  const poly = p => Array.isArray(p) && p.length >= 2 && p.every(q => Array.isArray(q) && q.length === 2 && q.every(v => Number.isFinite(Number(v)))) ? p.map(q => [Number(q[0]) + plan.x, Number(q[1]) + plan.y]) : null;
  list.slice(0, 300).forEach(e => {
    if (!e || typeof e !== 'object') return;
    const pos = [], quad = (p, q, z0, z1) => pos.push(p[0], z0, p[1], q[0], z0, q[1], q[0], z1, q[1], p[0], z0, p[1], q[0], z1, q[1], p[0], z1, p[1]);
    let geo = null, y = 0;
    const z = Array.isArray(e.z) ? e.z.map(Number) : [0, wallHeightOf(room.measure, 0) || 2.7];
    if (Number.isInteger(e.wall) && e.wall >= 1 && e.wall <= n) {
      const i = e.wall - 1, [ux, uy, len] = dir(i), turn = k => { const p = dir(k - 1), q = dir(k); return (p[0] * q[1] - p[1] * q[0]) * sign; };
      // внутренний угол укорачивает лицо стены, наружный — удлиняет
      const cut = round.cuts[i], t0 = cut[0] || Math.sign(turn(i)) * D * (Math.abs(turn(i)) > 0.1), t1 = len - (cut[1] || Math.sign(turn(i + 1)) * D * (Math.abs(turn(i + 1)) > 0.1));
      const at = t => [pts[i][0] + ux * t - uy * sign * D, pts[i][1] + uy * t + ux * sign * D];
      const parts = (item.openings || []).filter(o => o && Number(o.wall) === i).flatMap(o => v3OpeningParts(o, len, z[1], lv) || []);
      v3PaintRects(t0, t1, z[0], z[1], parts).forEach(([a, b, z0, z1]) => quad(at(a), at(b), z0, z1));
    } else if (Number.isInteger(e.arc) && round.arcs.has(e.arc - 1)) {
      const arc = round.arcs.get(e.arc - 1), off = arc.map((p, k) => {
        const a = arc[Math.max(0, k - 1)], b = arc[Math.min(arc.length - 1, k + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [p[0] - (b[1] - a[1]) / l * sign * D, p[1] + (b[0] - a[0]) / l * sign * D];
      });
      for (let k = 1; k < off.length; k++) quad(off[k - 1], off[k], z[0], z[1]);
    } else if (Number.isInteger(e.arch) && lv?.arches?.[e.arch]) {
      const ar = v3FitArch(lv.arches[e.arch], pts), W = Math.hypot(ar.b[0] - ar.a[0], ar.b[1] - ar.a[1]);
      const ux = (ar.b[0] - ar.a[0]) / W, uy = (ar.b[1] - ar.a[1]) / W, k = (e.side < 0 ? -1 : 1) * (ar.t / 2 + 0.006);
      const at = d => [ar.a[0] + ux * d - uy * k, ar.a[1] + uy * d + ux * k], head = v3ArchHead(W, ar.top, Math.min(ar.r, W / 2));
      for (let j = 1; j < head.length; j++) {
        const [d0, h0] = head[j - 1], [d1, h1] = head[j], p = at(d0), q = at(d1);
        if (Math.abs(d1 - d0) > 1e-4) pos.push(p[0], h0, p[1], q[0], h1, q[1], q[0], z[1], q[1], p[0], h0, p[1], q[0], z[1], q[1], p[0], z[1], p[1]);
      }
    } else if (poly(e.path) && Array.isArray(e.z)) {
      const p = poly(e.path);
      for (let k = 1; k < p.length; k++) quad(p[k - 1], p[k], z[0], z[1]);
    } else if (poly(e.ceil) && e.ceil.length >= 3 && Number.isFinite(Number(e.z))) {
      const shape = v3Shape(poly(e.ceil)), hole = poly(e.hole);
      if (hole && hole.length >= 3) shape.holes.push(v3Path(hole));
      geo = new THREE.ShapeGeometry(shape); y = Number(e.z);
    }
    if (!geo) {
      if (!pos.length || !pos.every(Number.isFinite)) return;
      geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    }
    const mesh = new THREE.Mesh(geo, e.s === 'pm' ? mats.paintPm : mats.paintM2);
    if (y) { mesh.rotation.x = -Math.PI / 2; mesh.position.y = y; }
    mesh.userData = { walkThroughTrim: true, paint: { name: String(e.name || '').slice(0, 120), pm: e.s === 'pm', plain: e.plain === true } };
    parent.add(mesh); paints.push(mesh);
  });
}
function v3CeilStrips(room) {
  const m = room && room.measure, plan = room && room.plan;
  const els = m && Array.isArray(m.ceilEls) ? m.ceilEls : [];
  if (!els.length || !plan || typeof ceilElStrips !== 'function' || typeof rulerGeometry !== 'function') return [];
  let g;
  try { g = rulerGeometry(m); } catch (e) { return []; }
  if (!g || !g.segs || !g.segs.length) return [];
  const out = [];
  els.forEach(el => {
    const h = mNum(el.h);
    if (!(h > 0) || el.no3d) return;   // no3d — в 3D рисуется уровнями (ceil3d), а в расчёте остаётся
    let list = [];
    try { list = ceilElStrips(m, el, g); } catch (e) { list = []; }
    list.forEach(p => {
      if (!p.poly || p.poly.some(q => !q)) return;
      out.push({ type: el.type === 'box' ? 'box' : 'niche', h: Math.min(1.2, h), light: !!el.light, wall: p.i, n: p.n, w: mNum(el.w),
        poly: p.poly.map(([x, y]) => [x + plan.x, y + plan.y]), cutA: p.cutA, cutB: p.cutB });
    });
  });
  // короб на той же стене, что и ниша, начинается за нишей — иначе закрывает её
  out.filter(b => b.type === 'box').forEach(b => {
    const nw = Math.max(0, ...out.filter(n => n.type === 'niche' && n.wall === b.wall).map(n => n.w));
    if (!(nw > 0) || !(b.w > nw) || !b.n) return;
    const [s0, s1] = b.poly;
    b.poly[0] = [s0[0] + b.n[0] * nw, s0[1] + b.n[1] * nw];
    b.poly[1] = [s1[0] + b.n[0] * nw, s1[1] + b.n[1] * nw];
  });
  return out;
}
function v3Shape(pts) {
  const sh = new THREE.Shape();
  sh.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], -pts[i][1]);
  sh.closePath();
  return sh;
}
function v3Path(pts) {
  const p = new THREE.Path();
  p.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], -pts[i][1]);
  p.closePath();
  return p;
}
// чуть сжать многоугольник к центру — отверстие в потолке не касается контура комнаты
function v3Inset(pts, d) {
  const cx = pts.reduce((a, q) => a + q[0], 0) / pts.length, cy = pts.reduce((a, q) => a + q[1], 0) / pts.length;
  return pts.map(([x, y]) => { const l = Math.hypot(cx - x, cy - y) || 1; return [x + (cx - x) / l * d, y + (cy - y) / l * d]; });
}
// Треки на потолке: measure.tracks3d = [{ p: [[x, y], …], w, flush }] — ломаная в метрах, flush — встроенный заподлицо, только для 3D, на расчёт не влияет
function v3Tracks(room) {
  const list = room?.measure?.tracks3d, plan = room?.plan;
  if (!Array.isArray(list) || !plan) return [];
  return list.slice(0, 20).map(e => {
    const p = Array.isArray(e?.p) ? e.p.map(q => Array.isArray(q) ? [Number(q[0]) + plan.x, Number(q[1]) + plan.y] : [NaN, NaN]) : [];
    return p.length >= 2 && p.every(q => q.every(Number.isFinite)) ? { p, w: Math.min(0.2, v3Num(e.w) || 0.03), flush: e.flush === true } : null;
  }).filter(Boolean);
}
function v3AddTracks(parent, room, y, mats) {
  v3Tracks(room).forEach(({ p, w, flush }) => {
    // встроенный — тонкая полоса сразу под раскраской потолка (она на 7 мм ниже него), накладной выступает на 15 мм
    const h = flush ? 0.001 : 0.015, top = flush ? y - 0.0075 : y;
    for (let i = 1; i < p.length; i++) {
      const [a, b] = [p[i - 1], p[i]], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.01) continue;
      // углы закрыты: каждый кусок длиннее на половину ширины с обеих сторон
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len + w, h, w), mats.track);
      mesh.position.set((a[0] + b[0]) / 2, top - h / 2, (a[1] + b[1]) / 2);
      mesh.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
      mesh.userData.walkThroughTrim = true;
      parent.add(mesh);
    }
  });
}
// Встроенные светильники и вытяжки: measure.fixtures3d = [{ t: 'spot' | 'vent', x, y, z, d }], z — высота потолка в этом месте.
// Только для 3D, на расчёт не влияет
function v3Fixtures(room) {
  const list = room?.measure?.fixtures3d, plan = room?.plan;
  if (!Array.isArray(list) || !plan) return [];
  return list.slice(0, 200).map(e => {
    const vent = e?.t === 'vent', [x, y, z] = [e?.x, e?.y, e?.z].map(v => v == null || v === '' ? NaN : Number(v));
    if (![x, y, z].every(Number.isFinite) || !(z > 1.5) || !(vent || e.t === 'spot')) return null;
    return { vent, x: x + plan.x, y: y + plan.y, z, d: Math.min(0.5, v3Num(e.d) || (vent ? 0.17 : 0.12)) };
  }).filter(Boolean);
}
function v3AddFixtures(parent, room, mats) {
  const disc = (f, d, h, drop, material) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(d / 2, d / 2, h, 28), material);
    mesh.position.set(f.x, f.z - drop - h / 2, f.y);
    mesh.userData.walkThroughTrim = true;
    parent.add(mesh);
  };
  v3Fixtures(room).forEach(f => {
    disc(f, f.d, 0.012, 0, mats.fixture);                          // гипсовый корпус или решётка вытяжки
    if (f.vent) {
      disc(f, f.d * 0.78, 0.001, 0.012, mats.fixtureHole);         // щель вокруг клапана
      disc(f, f.d * 0.56, 0.008, 0.013, mats.fixture);
    } else {
      disc(f, f.d * 0.62, 0.001, 0.012, mats.fixtureHole);         // углубление с лампой
      disc(f, f.d * 0.42, 0.001, 0.013, mats.lamp);
    }
  });
}
// вертикальная полоска от p до q на высоте y0…y1 (кромка ниши, борт короба, торцы)
function v3Strip(parent, p, q, y0, y1, material) {
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  if (len < 0.01) return;
  wallSegment(parent, p, q, 0, len, y0, y1, 0.02, material);
}
// Прямоугольник короба без ниш, попавших внутрь (ниша углом «Г» на соседней стене): куски, вместе дающие остаток.
// Не прямоугольники по осям не трогаем.
function v3PolyMinusNiches(poly, niches) {
  const box = p => {
    const xs = p.map(q => q[0]), ys = p.map(q => q[1]), r = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    return p.length === 4 && p.every(q => [r[0], r[2]].some(x => Math.abs(x - q[0]) < 1e-6) && [r[1], r[3]].some(y => Math.abs(y - q[1]) < 1e-6)) ? r : null;
  };
  const b = box(poly);
  const cut = b ? niches.map(box).filter(n => n && Math.min(n[2], b[2]) - Math.max(n[0], b[0]) > 0.005 && Math.min(n[3], b[3]) - Math.max(n[1], b[1]) > 0.005) : [];
  if (!cut.length) return [poly];
  const line = (lo, hi, i) => [...new Set([lo, hi, ...cut.flatMap(n => [n[i], n[i + 2]])])].filter(v => v >= lo && v <= hi).sort((p, q) => p - q);
  const X = line(b[0], b[2], 0), Y = line(b[1], b[3], 1), out = [];
  for (let i = 1; i < X.length; i++) for (let j = 1; j < Y.length; j++) {
    const x = (X[i - 1] + X[i]) / 2, y = (Y[j - 1] + Y[j]) / 2;
    if (X[i] - X[i - 1] < 1e-6 || Y[j] - Y[j - 1] < 1e-6 || cut.some(n => x > n[0] && x < n[2] && y > n[1] && y < n[3])) continue;
    out.push([[X[i - 1], Y[j - 1]], [X[i], Y[j - 1]], [X[i], Y[j]], [X[i - 1], Y[j]]]);
  }
  return out;
}
// Части отрезка p–q, не попавшие внутрь многоугольников: стенка ниши не перегораживает соседнюю нишу
function v3SegOutside(p, q, polys) {
  const dx = q[0] - p[0], dy = q[1] - p[1], cuts = [0, 1], out = [];
  polys.forEach(poly => poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ey = b[1] - a[1], d = dx * ey - dy * ex;
    if (Math.abs(d) < 1e-9) return;
    const t = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / d;
    if (t > 0 && t < 1) cuts.push(t);
  }));
  cuts.sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i++) {
    const m = (cuts[i - 1] + cuts[i]) / 2;
    if (cuts[i] - cuts[i - 1] < 1e-6 || polys.some(poly => inPoly(p[0] + dx * m, p[1] + dy * m, poly))) continue;
    out.push([[p[0] + dx * cuts[i - 1], p[1] + dy * cuts[i - 1]], [p[0] + dx * cuts[i], p[1] + dy * cuts[i]]]);
  }
  return out;
}
function addCeilEl(parent, st, CH, mats, up = 0, niches = []) {
  const [s0, s1, b, a] = st.poly;
  const flat = (pts, y, material) => {
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(v3Shape(pts)), material);
    mesh.rotation.x = -Math.PI / 2; mesh.position.y = y; parent.add(mesh); return mesh;
  };
  if (st.type === 'niche') {
    const top = Math.max(CH + st.h, CH + up + 0.05), base = CH + up;
    roofs.push(flat(st.poly, top, mats.nicheTop));                               // потолок ниши
    wallSegment(parent, s0, s1, 0, Math.hypot(s1[0] - s0[0], s1[1] - s0[1]), CH - 0.01, top, WALL, mats.wall); // стена в нише
    v3SegOutside(a, b, niches.filter(n => n !== st.poly)).forEach(([p, q]) => v3Strip(parent, p, q, base, top, mats.ceilEdge)); // стенка ниши
    if (st.cutA) v3Strip(parent, s0, a, base, top, mats.ceilEdge);
    if (st.cutB) v3Strip(parent, s1, b, base, top, mats.ceilEdge);
    if (st.light) v3Light(parent, st, top - 0.015, mats);
  } else {
    // с уровнями (ceil3d.up) короб — полоса нижнего уровня: от стен до поля; иначе свисает с потолка
    const bh = up > 0 ? up : st.h, bottom = up > 0 ? CH : CH - st.h;
    v3PolyMinusNiches(st.poly, niches).forEach(poly => {
      const geo = new THREE.ExtrudeGeometry(v3Shape(poly), { depth: bh, bevelEnabled: false });
      const box = new THREE.Mesh(geo, mats.ceilBox);
      box.rotation.x = -Math.PI / 2; box.position.y = bottom; box.receiveShadow = true;
      parent.add(box);
    });
    if (st.light) v3Light(parent, st, bottom - 0.012, mats);
  }
}
// подсветка — светящаяся линия вдоль внутренней кромки
function v3Light(parent, st, y, mats) {
  const [s0, s1, b, a] = st.poly, t = 0.35;
  const p = [a[0] + (s0[0] - a[0]) * t, a[1] + (s0[1] - a[1]) * t], q = [b[0] + (s1[0] - b[0]) * t, b[1] + (s1[1] - b[1]) * t];
  wallSegment(parent, p, q, 0, Math.hypot(q[0] - p[0], q[1] - p[1]), y - 0.01, y, 0.025, mats.light);
}
// Срезы стен в локальной системе сегмента. Ограничиваем вылет на острых углах.
function v3WallJoins(pts, i) {
  const n = pts.length;
  function cut(k) {
    const a = pts[(k+n-1)%n], b = pts[k%n], c = pts[(k+1)%n];
    const x = b[0]-a[0], z = b[1]-a[1], u = c[0]-b[0], v = c[1]-b[1];
    const d = Math.hypot(x,z)*Math.hypot(u,v) + x*u + z*v;
    return d < 1e-9 ? 0 : Math.max(-2, Math.min(2, (z*u - x*v)/d));
  }
  return [cut(i), cut(i+1)];
}

// Если ось арки проходит между торцами простенков, совместить перемычку
// с их лицевыми плоскостями. Отдельно стоящие арки не трогаем.
function v3FitArch(ar, pts) {
  const dx = ar.b[0]-ar.a[0], dz = ar.b[1]-ar.a[1], len = Math.hypot(dx,dz);
  if (len <= WALL) return ar;
  const ux = dx/len, uz = dz/len;
  const attached = p => pts.some((a,i) => {
    const b = pts[(i+1)%pts.length], x = b[0]-a[0], z = b[1]-a[1];
    return Math.abs(x*ux + z*uz) < 0.001 && Math.abs(Math.hypot(x,z)-ar.t) < 0.002 &&
      Math.hypot((a[0]+b[0])/2-p[0], (a[1]+b[1])/2-p[1]) < 0.002;
  });
  if (!attached(ar.a) || !attached(ar.b)) return ar;
  const offset = (p,k) => [p[0]+ux*k, p[1]+uz*k];
  return { ...ar, a: offset(ar.a,WALL/2), b: offset(ar.b,-WALL/2), t: ar.t+WALL };
}

// Декор только для 3D. Номера стен с единицы, размеры в мм от начала стены и от пола.
// Объединяем профили в одну сетку на комнату, чтобы не увеличивать число вызовов отрисовки.
function v3Frames(parent, pts, m, material) {
  const frames = m.ceil3d?.framesMm;
  if (!Array.isArray(frames)) return;
  const pos = [], sign = flatArea2(pts)>0 ? 1 : -1;
  let count = 0;
  for (const f of frames.slice(0,200)) {
    if (!f || !Number.isInteger(f.wall) || f.wall<1 || f.wall>pts.length) continue;
    const i=f.wall-1, a=pts[i], b=pts[(i+1)%pts.length];
    const len=Math.hypot(b[0]-a[0], b[1]-a[1]);
    const [x,y,w,h,r]=[f.x,f.bottom,f.width,f.height,f.radius??0].map(v=>Number(v)/1000);
    const H=wallHeightOf(m,i);
    if (![x,y,w,h,r,len,H].every(Number.isFinite) || x<0 || y<0 || w<0.22 || h<0.22 ||
        x+w>len+1e-5 || y+h>H+1e-5 || r<0 || r>Math.min(w,h)/2) continue;
    if ((m.openings||[]).some(o=>Number(o.wall)===i && v3OpeningParts(o,len,H,m.ceil3d)
        .some(p=>x<p.a1 && x+w>p.a0 && y<p.y1 && y+h>p.y0))) continue;
    const dx=(b[0]-a[0])/len, dz=(b[1]-a[1])/len;
    // У двух соседних стен по 60 мм толщины со стороны комнаты.
    const inset=Math.min(WALL/2+0.002,(len-w)/2);
    const left=Math.max(inset,Math.min(x,len-inset-w));
    const ring = (d,depth) => {
      const lo=left+d, hi=left+w-d, bot=y+d, top=y+h-d;
      const path=r ? v3RoundRect(lo,bot,hi,top,Math.max(0.001,r-d))
                   : [[lo,bot],[hi,bot],[hi,top],[lo,top]];
      const z=sign*(WALL/2+depth);
      return path.map(([u,v])=>[a[0]+u*dx-z*dz,v,a[1]+u*dz+z*dx]);
    };
    // Условное рельефное сечение рамки с двумя валиками, общая ширина 95 мм.
    const profile=[[0,0],[0,13],[5,20],[12,24],[20,20],[28,10],[64,10],[73,21],[80,25],[89,20],[95,12],[95,0]];
    let prev=null;
    for (const [d,z] of profile) {
      const next=ring(d/1000,z/1000);
      if (prev) for (let j=0;j<next.length;j++) {
        const k=(j+1)%next.length;
        pos.push(...prev[j],...prev[k],...next[k],...prev[j],...next[k],...next[j]);
      }
      prev=next;
    }
    count++;
  }
  if (!count) return;
  const geom=new THREE.BufferGeometry();
  geom.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geom.computeVertexNormals();
  const mesh=new THREE.Mesh(geom,material);
  mesh.userData.frameCount=count;
  mesh.receiveShadow=true;
  parent.add(mesh);
}


function v3WallTrimParts(m, i, length) {
  if (typeof molGet !== 'function') return [];
  const d=molGet(m), parts=[];
  if (d.plinth.on && molWalls(d.plinth.walls,m).includes(i)) {
    for (const [x0,x1] of molFreeSpans(length,molPlinthGaps(m,i,length))) {
      parts.push({x0,x1,y0:0.01,y1:0.085,depth:0.015,plinth:true});
    }
  }
  const layout=molWallLayout(m,i);
  const covers=d.wall.length && typeof coversCompute === 'function' ? coversCompute(m).pieces : [];
  for (const line of layout.lines) {
    const w=(line.mw || 30)/1000;
    const gaps=covers.filter(p=>p.wall===i && p.bottom<line.y && p.top>line.y)
      .map(p=>p.span.map(x=>Math.max(0,Math.min(x-line.x0,line.x1-line.x0))));
    for (const [a,b] of molFreeSpans(line.x1-line.x0,gaps)) {
      parts.push({x0:line.x0+a,x1:line.x0+b,y0:line.y-w/2,y1:line.y+w/2,depth:0.01});
    }
  }
  for (const f of layout.frames) {
    for (const p of f.inner ? [f,f.inner] : [f]) {
      const width=(p.mw || 30)/1000;
      const border=Math.min(width,(p.x1-p.x0)/3,(p.y1-p.y0)/3);
      if (border>0.004) parts.push({...p,border,depth:0.01});
    }
  }
  return parts.filter(p=>p.x0>=0 && p.x1<=length+0.005 && p.x1-p.x0>0.005 && p.y1>p.y0);
}

function v3AddWallTrim(parent,pts,runs,lengths,i,sign,material) {
  const count=pts.length, prev=(i+count-1)%count, next=(i+1)%count;
  const [startCut,endCut]=v3WallJoins(pts,i);
  const atStart=p=>p.plinth && p.x0<1e-5;
  const atEnd=(p,wall)=>p.plinth && Math.abs(p.x1-lengths[wall])<1e-5;
  const joinStart=runs[prev].some(p=>atEnd(p,prev));
  const joinEnd=runs[next].some(atStart);
  const rect=(x0,y0,x1,y1)=>[[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
  for (const p of runs[i]) {
    const {x0,y0,x1,y1,border,depth}=p;
    const shape=v3ProfilePath(rect(x0,y0,x1,y1));
    if (border) shape.holes.push(v3ProfilePath(rect(x0+border,y0+border,x1-border,y1-border),THREE.Path));
    const offset=v3TrimOffset(sign,depth);
    const mesh=v3WallProfile(parent,shape,pts[i],pts[next],depth,offset,material);
    const start=joinStart && atStart(p) ? -startCut : 0;
    const end=joinEnd && atEnd(p,i) ? endCut : 0;
    if (!start && !end) continue;
    const pos=mesh.geometry.attributes.position;
    for (let j=0;j<pos.count;j++) {
      const x=pos.getX(j), cut=Math.abs(x-x0)<1e-5 ? start : end;
      pos.setX(j,x+cut*(offset+pos.getZ(j)));
    }
    mesh.geometry.computeVertexNormals();
  }
}

function v3CeilingTrim(parent,room,field,material) {
  const m=room?.measure, plan=room?.plan;
  if (!plan || !m?.molding?.ceil?.length || typeof moldingCompute !== 'function') return;
  const g=molGeom(m), move=p=>p.pts.map(([x,y])=>[x+plan.x,y+plan.y]);
  for (const frame of moldingCompute(m).ceil) {
    for (const [offset,poly] of [[frame.d,frame.poly],[frame.d+frame.ind,frame.inner]]) {
      if (!poly) continue;
      const inside=molOffsetPoly(g,offset+0.03);
      if (!inside) continue;
      const shape=v3Shape(move(poly));
      shape.holes.push(v3Path(move(inside)));
      const mesh=new THREE.Mesh(new THREE.ExtrudeGeometry(shape,{depth:0.012,bevelEnabled:false}),material);
      mesh.rotation.x=-Math.PI/2; mesh.position.y=field-0.011;
      mesh.userData.walkThroughTrim=true;
      parent.add(mesh); roofs.push(mesh);
    }
  }
}

// Выравнивание только в 3D: подгоняем торцы простенков под две грани
// перемычки. При большем расхождении оставляем исходный контур.
function v3FlushArches(points, arches) {
  if (!arches?.some(ar=>ar.flush)) return points;
  const pts=points.map(p=>p.slice()), n=pts.length;
  for (const ar of arches) {
    if (!ar.flush) continue;
    const dx=ar.b[0]-ar.a[0], dz=ar.b[1]-ar.a[1], len=Math.hypot(dx,dz);
    const ux=dx/len, uz=dz/len;
    const changes=new Map();
    for (const p of [ar.a,ar.b]) {
      const along=q=>(q[0]-p[0])*ux+(q[1]-p[1])*uz;
      const across=q=>(q[1]-p[1])*ux-(q[0]-p[0])*uz;
      const i=pts.findIndex((a,k)=>{
        const b=pts[(k+1)%n];
        return Math.abs(along(a))<0.001 && Math.abs(along(b))<0.001 &&
          across(a)*across(b)<0 && [a,b].every(q=>Math.abs(Math.abs(across(q))-ar.t/2)<0.025);
      });
      if (i<0) { changes.clear(); break; }
      for (const [k,j] of [[i,(i+n-1)%n],[(i+1)%n,(i+2)%n]]) {
        const d=across(pts[k]), target=Math.sign(d)*ar.t/2;
        for (const index of [k,j]) {
          const delta=target-across(pts[index]);
          if (Math.abs(delta)<0.025) changes.set(index,[pts[index][0]-uz*delta,pts[index][1]+ux*delta]);
        }
      }
    }
    for (const [k,p] of changes) pts[k]=p;
  }
  return pts;
}

function addRoom(parent, item, source, mats) {
  const lv = v3Levels(source);
  const pts = v3FlushArches(item.pts || [], lv?.arches);
  if (pts.length < 3 || !item.closed) return;
  const round = v3RoundCorners(pts, source?.measure?.round3d);
  const shape = v3Shape(round.poly);
  const floor = new THREE.Mesh(new THREE.ShapeGeometry(shape),v3FloorMaterial(mats,source?.measure?.finish3d?.floor));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.01; floor.receiveShadow = true;
  parent.add(floor); floors.push(floor);

  const m = source && source.measure ? source.measure : { height: item.h, wallHeights: item.wh };
  v3Frames(parent, pts, m, mats.cornice);
  const openings = item.openings || m.openings || [];
  const trimMeasure = openings === m.openings ? m : {...m,openings};
  const sign = flatArea2(pts)>0 ? 1 : -1;
  const wallLengths=pts.map((a,i)=>Math.hypot(pts[(i+1)%pts.length][0]-a[0],pts[(i+1)%pts.length][1]-a[1]));
  const trimRuns=wallLengths.map((len,i)=>len>=0.03 ? v3WallTrimParts(trimMeasure,i,len) : []);
  let maxH = 0, minH = Infinity;
  // в какую сторону от стены — комната: туда открываются двери
  const cx = pts.reduce((sum, q) => sum + q[0], 0) / pts.length, cz = pts.reduce((sum, q) => sum + q[1], 0) / pts.length;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.03) continue;
    const H = Math.max(1.8, Math.min(6, wallHeightOf(m, i) || 2.7));
    maxH = Math.max(maxH, H); minH = Math.min(minH, H);
    const parts = [];
    openings.forEach(o => {
      if (o && Number(o.wall) === i) {
        const finish=v3FinishSpec(o.finish3d);
        parts.push(...v3OpeningParts(o,len,H,m.ceil3d).map(p=>({...p,finish})));
      }
    });
    const finish=v3WallFinish(trimMeasure,i);
    const wall=v3WallMaterial(mats,finish.wall), lower=v3WallMaterial(mats,finish.lower);
    const wallAt=(s,e,lo,hi)=>{
      s=Math.max(s,round.cuts[i][0]); e=Math.min(e,len-round.cuts[i][1]);
      const joins=v3WallJoins(pts,i);
      if (finish.split>lo) wallSegment(parent,a,b,s,e,lo,Math.min(hi,finish.split),WALL,lower,joins);
      for (const section of v3WallSections(trimMeasure,i,s,e)) {
        const material=section.finish ? v3WallMaterial(mats,section.finish) : wall;
        wallSegment(parent,a,b,section.start,section.end,Math.max(lo,finish.split),hi,WALL,material,joins);
      }
    };
    parts.sort((x, y) => x.a0 - y.a0);
    let cursor = 0;
    parts.forEach(p => {
      const s = Math.max(cursor, p.a0), e = Math.min(len, p.a1);
      if (e - s < 0.02) return;
      wallAt(cursor,s,0,H);
      const reveal=p.finish ? v3WallMaterial(mats,p.finish) : null;
      if (p.radius || p.trim) {
        const point=t=>[a[0]+(b[0]-a[0])*t/len,a[1]+(b[1]-a[1])*t/len];
        const from=point(s), to=point(e);
        if (p.radius) v3Arch(parent,{a:from,b:to,r:p.radius,t:WALL,top:p.y1},H,reveal ? [wall,reveal] : wall);
        else wallAt(s,e,p.y1,H);
        v3OpeningTrim(parent,from,to,e-s,p.y1,p.radius||0,p.trim,sign,mats.trim);
      } else wallAt(s,e,p.y1,H);
      if (p.y0 > 0) wallAt(s,e,0,p.y0);
      if (reveal && !p.radius) v3Reveal(parent,a,b,s,e,p.y0,p.y1,reveal);
      if (p.kind === 'window') wallSegment(parent, a, b, s, e, p.y0, p.y1, 0.03, mats.glass);
      else if (p.kind === 'door') addDoorLeaf(parent, a, b, s + 0.03, e - 0.03, p.y1 - 0.02, [cx, cz], mats.door);
      cursor = e;
    });
    wallAt(cursor,len,0,H);
    v3AddWallTrim(parent,pts,trimRuns,wallLengths,i,sign,mats.trim);
    v3WallExtras(parent,trimMeasure,i,a,b,len,H,sign,wall,mats);
  }
  // потолок: виден снизу, изнутри; сверху (в обзоре) прозрачен и тени не даёт
  const CH = Number.isFinite(minH) ? minH : 2.7;
  const strips = v3CeilStrips(source);
  const up = lv ? lv.up : 0, FIELD = CH + up - (lv?.down || 0);
  // поле выше стен: стены под ним — до поля (полосы и зоны ниже их закрывают)
  if (up > 0) for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const H = Math.max(1.8, Math.min(6, wallHeightOf(m, i) || 2.7));
    if (len >= 0.03 && H < FIELD) wallSegment(parent, a, b, round.cuts[i][0], len - round.cuts[i][1], H - 0.01, FIELD, WALL, v3WallMaterial(mats,v3WallFinish(trimMeasure,i).wall), v3WallJoins(pts, i));
  }
  round.arcs.forEach((arc, i) => {
    const at = round.poly.indexOf(arc[0]), H = Math.max(FIELD, Math.max(1.8, Math.min(6, wallHeightOf(m, i) || 2.7)));
    for (let k = 1; k < arc.length; k++) wallSegment(parent, arc[k - 1], arc[k], 0, Math.hypot(arc[k][0] - arc[k - 1][0], arc[k][1] - arc[k - 1][1]), 0, H, WALL,
      v3WallMaterial(mats,v3WallFinish(trimMeasure,i).wall), v3WallJoins(round.poly, (at + k - 1) % round.poly.length));
  });
  // ниши углом «Г» накладываются в углу: пересекающиеся вырезы ломают потолок, поэтому второй — без общей части
  const nichePolys = strips.filter(st => st.type === 'niche').map(st => st.poly);
  nichePolys.forEach((poly, i) => v3PolyMinusNiches(poly, nichePolys.slice(0, i)).forEach(p => shape.holes.push(v3Path(v3Inset(p, 0.001)))));
  if (lv) lv.recess.forEach(r => shape.holes.push(v3Path(r.pts)));
  const ceil = new THREE.Mesh(new THREE.ShapeGeometry(shape), mats.ceil);
  ceil.rotation.x = -Math.PI / 2; ceil.position.y = FIELD;
  parent.add(ceil);
  roofs.push(ceil);
  strips.forEach(st => addCeilEl(parent, st, CH, mats, up, nichePolys));
  if (lv) {
    const solid = (poly, y0, h, material) => {
      const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(v3Shape(poly), { depth: h, bevelEnabled: false }), material);
      mesh.rotation.x = -Math.PI / 2; mesh.position.y = y0; parent.add(mesh);
      if (material === mats.recess || Array.isArray(material)) roofs.push(mesh);
    };
    if (up > 0) lv.low.forEach(poly => solid(poly, CH, up, mats.ceilBox));       // зоны ниже поля (прихожая)
    lv.recess.forEach(r => {
      if (r.gap) {
        // борт без верха, над ним — потолок пошире на глубину зазора с тёмной кромкой
        solid(r.pts, FIELD, r.h - r.gap.h, [mats.none, mats.recess]);
        solid(r.gap.pts, FIELD + r.h - r.gap.h, r.gap.h, [mats.recess, mats.gap]);
        // снизу внутренний лист закрыт наружным: видна тень на потолке в самой канавке
        const ring = v3Shape(r.gap.pts); ring.holes.push(v3Path(r.pts));
        const shadow = new THREE.Mesh(new THREE.ShapeGeometry(ring), mats.gap);
        shadow.rotation.x = -Math.PI / 2; shadow.position.y = FIELD + r.h - 0.001; parent.add(shadow);
      } else solid(r.pts, FIELD, r.h, mats.recess);
      if (r.cornice) v3Cornice(parent,r.pts,[],{profile:r.profile,low:[]},FIELD+r.h,mats,0,r.h);
    });
    if (up > 0 && lv.cornice) {
      const fasciaHeight=lv.low.length || strips.some(st=>st.type==='box') ? FIELD-CH : 0;
      v3Cornice(parent,round.poly,strips,lv,FIELD,mats,WALL/2,fasciaHeight);
    }
    lv.arches.forEach(ar => v3Arch(parent, v3FitArch(ar, pts), FIELD, mats.wall));
  }
  v3CeilingTrim(parent,source,FIELD,mats.trim);
  v3AddGklScreens(parent,source,FIELD,mats);
  v3AddBlocks(parent,source,mats);
  v3AddTracks(parent,source,FIELD,mats);
  v3AddFixtures(parent,source,mats);
  v3AddPaint(parent,source,item,pts,round,lv,mats);
  const mid = flatLabelPoint(pts);
  v3AddTapes(parent,v3Tapes(source,item.pts,pts,lv),mats,(x,z)=>{
    // в длинной комнате — к ближайшему свободному месту, а не к её далёкой середине
    let best = null;
    for (let k=0;k<8;k++) { const a=k*Math.PI/4, q=[x+Math.cos(a)*0.5,z+Math.sin(a)*0.5]; if (!inPoly(q[0],q[1],pts)) continue;
      const free=Math.min(...pts.map((s,i)=>{ const e=pts[(i+1)%pts.length],dx=e[0]-s[0],dz=e[1]-s[1],l=dx*dx+dz*dz||1,t=Math.max(0,Math.min(1,((q[0]-s[0])*dx+(q[1]-s[1])*dz)/l)); return Math.hypot(s[0]+dx*t-q[0],s[1]+dz*t-q[1]); }));
      if (!best || free>best.free+1e-6) best={q,free}; }
    return best ? best.q : mid;
  });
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
  label.userData.room = { pts, h: Number.isFinite(minH) ? minH : 2.7 };
  parent.add(label); labels.push(label);
}
function disposeScene() {
  if (!scene) return;
  floors = []; labels = []; wallMaterials.clear(); roofs = []; doorLeaves = []; tapeLabels = []; paints = []; cornices = [];
  finishTextures.forEach(texture=>texture.dispose()); finishTextures=[];
  scene.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(mm => { if (mm.map) mm.map.dispose(); mm.dispose(); });
  });
}
function v3Closed(items) { return items.filter(it=>it.closed && (it.pts || []).length>=3); }

// Модель из строки-приложения к расчёту. Остальные замеры по ссылке не используются.
function v3InvoiceModel(rec, snapshot) {
  if (!rec || typeof flatItem!=='function') return null;
  const entry=(Array.isArray(rec.items) ? rec.items : []).find(it=>it?.name==='3D-модель квартиры' && it.price===0 && Array.isArray(it.rooms));
  const linked=entry && Array.isArray(rec.rooms) ? rec.rooms : [];
  const ids=new Set((entry?.rooms || []).map(r=>r?.roomId));
  const attached=snapshot && snapshot.id===rec.id && Array.isArray(snapshot.rooms) ? snapshot.rooms : [];
  const source=linked.length ? linked.filter(r=>ids.has(r?.id)) : attached;
  const rooms=source.slice(0,60).filter(r=>{
    const p=r?.measure?.sharePlan3d;
    return p && [p.x,p.y].every(v=>Number.isFinite(v)&&Math.abs(v)<500)
      && Array.isArray(r.measure.walls) && r.measure.walls.length>=3 && r.measure.walls.length<=60;
  }).map(r=>({id:r.id,measure:r.measure,plan:r.measure.sharePlan3d}));
  const items=v3Closed(rooms.map(r=>flatItem(r.id,r.measure.room,r.measure,r.plan)));
  return items.length ? {name:rec.objectName || rec.title || 'Квартира',rooms,items} : null;
}
function buildScene() {
  disposeScene();
  renderer.shadowMap.needsUpdate = true;
  setInside(false);
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9edf2);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a929c, 0.75), amb = new THREE.AmbientLight(0xffffff, 0);
  scene.add(hemi, amb);
  const sun = new THREE.DirectionalLight(0xffffff, 0.55);
  // внутри — мягкий свет «от глаз»: грани ниш и коробов различимы
  const lamp = new THREE.PointLight(0xfff4e0, 0, 0, 1);
  camera.add(lamp); lamp.position.set(0, 0.4, 0); scene.add(camera);
  lights = { hemi, amb, sun, lamp };
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -0.00035; sun.shadow.normalBias = 0.018;
  scene.add(sun, sun.target);
  const mats = {
    floor: mat(0xd9cbb0), wall: mat(0xf2efe8), door: mat(0x9a6b45), trim: mat(0xf9f4e9),
    // потолок освещён снизу слабо — подсвечиваем его сам, чтобы не был серым
    ceil: new THREE.MeshStandardMaterial({ color: 0xfbfbfa, emissive: 0x171715, roughness: 1, side: THREE.BackSide }),
    nicheTop: new THREE.MeshStandardMaterial({ color: 0xcfcac1, roughness: 1, side: THREE.BackSide }),
    ceilEdge: new THREE.MeshStandardMaterial({ color: 0xd9d4ca, roughness: 1 }),
    ceilBox: new THREE.MeshStandardMaterial({ color: 0xdcd6cb, roughness: 1, side: THREE.DoubleSide }),
    recess: new THREE.MeshStandardMaterial({ color: 0xf3efe6, emissive: 0x212120, roughness: 1, side: THREE.BackSide }),
    gap: new THREE.MeshBasicMaterial({ color: 0x4a4640, side: THREE.BackSide }),   // теневой зазор
    track: new THREE.MeshStandardMaterial({ color: 0x1f2225, roughness: 0.6 }),
    fixture: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x55534e, roughness: 0.9 }),
    fixtureHole: new THREE.MeshBasicMaterial({ color: 0x55504a }),
    lamp: new THREE.MeshBasicMaterial({ color: 0xfff1c4 }),
    none: new THREE.MeshBasicMaterial({ visible: false }),
    cornice: new THREE.MeshStandardMaterial({ color: 0xf6f3ec, emissive: 0x141311, roughness: 0.8, side: THREE.DoubleSide }),
    light: new THREE.MeshBasicMaterial({ color: 0xffc04d }),
    tapeDone: new THREE.MeshBasicMaterial({ color: 0x1fa34a }), tapeLeft: new THREE.MeshBasicMaterial({ color: 0xf26a1b }),
    paintM2: new THREE.MeshBasicMaterial({ color: 0x1f66e0, transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false }),
    paintPm: new THREE.MeshBasicMaterial({ color: 0x9a2fd0, transparent: true, opacity: 0.40, side: THREE.DoubleSide, depthWrite: false }),
    block: mat(0xe9e4d9), gkl: mat(0x5b7ea6),
    glass: new THREE.MeshStandardMaterial({ color: 0x6fb2e0, transparent: true, opacity: 0.5, roughness: 0.75 }),
  };
  wallMaterials.add(mats.wall);
  const group = new THREE.Group(); scene.add(group);
  activeModel.items.forEach(item=>addRoom(group,item,activeModel.rooms.find(r=>r.id===item.id),mats));
  const bounds = new THREE.Box3().setFromObject(group);
  if (!bounds.isEmpty()) {
    const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
    const max = Math.max(size.x, size.z, 3);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(max * 4, max * 4), mat(0xdfe4e9));
    ground.rotation.x = -Math.PI / 2; ground.position.set(center.x, -0.01, center.z); ground.receiveShadow = true; scene.add(ground);
    const grid = new THREE.GridHelper(max * 3, Math.max(10, Math.round(max * 3)), 0xa9b2bd, 0xd2d7dd);
    grid.position.set(center.x, -0.005, center.z); scene.add(grid);
    // тени — по размеру плана
    const sc = sun.shadow.camera; const extent = Math.hypot(size.x, size.y, size.z) / 2 + 0.5;
    sc.left = sc.bottom = -extent; sc.right = sc.top = extent; sc.near = 0.5; sc.far = max * 6; sc.updateProjectionMatrix();
    sun.position.set(center.x + max * 2, max * 0.92, center.z + max * 0.5); sun.target.position.copy(center);
    // обзор: сбоку-сверху, весь план в кадре (на узком экране — дальше)
    const fit = max * 1.25 / Math.min(1, camera.aspect);
    camera.position.set(center.x + fit * 0.55, fit * 0.95, center.z + fit * 0.85);
    controls.target.set(center.x, 0, center.z); controls.update();
  }
  dirty = true;
}
// ——— «Внутри»: камера на высоте глаз ———
function setInside(on) {
  // При взгляде вдоль стены торцы иногда проступают сквозь лицевую
  // грань на стыках. Смещаем глубину пропорционально наклону только
  // внутри помещения, не меняя геометрию, тени и вид сверху.
  wallMaterials.forEach(material=>{
    material.polygonOffset=on;
    material.polygonOffsetFactor=0.85;
  });
  inside = on; walk = null; look = null;
  if (controls) controls.enabled = !on;
  labels.forEach(l => { l.visible = !on; });
  tapeLabels.forEach(l => { l.visible = on; });
  doorLeaves.forEach(leaf => { leaf.visible = !on; });
  // внутри — ровный «комнатный» свет: солнце сквозь потолок не слепит пол, потолок не тёмный
  if (lights) {
    // Крыша закрывает прямой свет внутри, но не затеняет открытый план в обзоре.
    roofs.forEach(roof => { roof.castShadow = on; });
    renderer.shadowMap.needsUpdate = true;
    lights.sun.intensity = on ? 0.22 : 0.48;
    lights.hemi.intensity = on ? 0.52 : 0.72; lights.hemi.groundColor.set(on ? 0xd9d3c8 : 0x8a929c);
    lights.amb.intensity = on ? 0.19 : 0; lights.lamp.intensity = on ? 0.18 : 0;
  }
  if (camera) { camera.fov = on ? 70 : 45; camera.updateProjectionMatrix(); }
  if (host) {
    host.querySelector('.v3-hint').textContent = on
      ? 'Осмотреться — ведите пальцем · Перейти — коснитесь пола · ' + (tapeLabels.length ? 'Что за лента — коснитесь номера · ' : '') + (paints.length ? 'Что посчитано — коснитесь стены · ' : '') + 'Выйти — «Обзор»'
      : 'Повернуть — одним пальцем · Приблизить — двумя пальцами · Сдвинуть — двумя пальцами';
    const b = host.querySelector('[data-view="inside"]'); if (b) b.classList.toggle('on', on);
  }
  dirty = true;
}
function placeEye() {
  camera.rotation.order = 'YXZ';
  camera.rotation.set(pitch, yaw, 0);
  dirty = true;
}
// вход: в комнату под центром обзора (или в самую большую), взгляд — в дальний угол
function enterInside() {
  if (!labels.length) return;
  const t = controls.target;
  const room = (labels.find(l => inPoly(t.x, t.z, l.userData.room.pts)) ||
    labels.slice().sort((x, y) => flatPolyArea(y.userData.room.pts) - flatPolyArea(x.userData.room.pts))[0]).userData.room;
  const p = flatLabelPoint(room.pts);
  let far = room.pts[0], fd = 0;
  room.pts.forEach(q => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d > fd) { fd = d; far = q; } });
  setInside(true);
  camera.position.set(p[0], Math.min(EYE, room.h - 0.2), p[1]);
  yaw = Math.atan2(-(far[0] - p[0]), -(far[1] - p[1])); pitch = 0;
  placeEye();
}
function inPoly(x, z, pts) {
  let r = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) r = !r;
  }
  return r;
}
const raycaster = () => new THREE.Raycaster();
function walkTo(clientX, clientY) {
  const r = renderer.domElement.getBoundingClientRect();
  const ray = raycaster();
  ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -(clientY - r.top) / r.height * 2 + 1), camera);
  const hits = ray.intersectObjects(scene.children, true);
  const solid = hits.find(h => h.object.isMesh && h.object.visible && !h.object.userData.walkThroughTrim);
  const tag = hits.find(h => h.object.userData.tape && h.object.visible && (!solid || h.distance <= solid.distance));
  if (tag) {
    const t = tag.object.userData.tape;
    host.querySelector('.v3-hint').textContent = `№ ${t.n} · ${t.name} · ${t.done ? 'поклеено' : 'осталось'}`;
    return;
  }
  const shade = hits.find(h => h.object.userData.paint && h.object.visible && (!solid || h.distance <= solid.distance));
  if (shade) {
    const p = shade.object.userData.paint;
    host.querySelector('.v3-hint').textContent = p.plain ? p.name : `${p.name} · посчитано${p.pm ? ' в пог. м' : ' в м²'}`;
    return;
  }
  const hit = hits.find(h => h.object.isMesh && h.object.visible && !h.object.userData.walkThroughTrim);
  if (!hit || floors.indexOf(hit.object) < 0) return;
  const from = camera.position.clone();
  const dir = new THREE.Vector3(hit.point.x - from.x, 0, hit.point.z - from.z);
  const dist = dir.length();
  if (dist < 0.05) return;
  // Оставляем запас, но не теряем короткий шаг рядом с проёмом.
  const to = from.clone().add(dir.multiplyScalar(1 - Math.min(0.35, dist / 2) / dist));
  walk = { from, to, start: performance.now(), dur: Math.min(1200, 350 + dist * 180) };
}
function step(forward, side) {
  const v = new THREE.Vector3(-Math.sin(yaw) * forward + Math.cos(yaw) * side, 0, -Math.cos(yaw) * forward - Math.sin(yaw) * side);
  camera.position.add(v); dirty = true;
}
function bindInside(el) {
  const ptrs = new Map();
  el.addEventListener('pointerdown', e => {
    ptrs.set(e.pointerId, e);
    if (!inside) return;
    look = ptrs.size === 1 ? { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() } : null;
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
  });
  el.addEventListener('pointermove', e => {
    if (!inside || !look || ptrs.size !== 1) return;
    const k = 2.4 / Math.max(300, el.clientHeight);
    // картинка едет вслед за пальцем, как панорама
    yaw += (e.clientX - look.x) * k; pitch += (e.clientY - look.y) * k;
    pitch = Math.max(-1.35, Math.min(1.35, pitch));
    look.x = e.clientX; look.y = e.clientY; placeEye();
  });
  const up = e => {
    ptrs.delete(e.pointerId);
    if (!inside || !look) return;
    const tap = Math.hypot(e.clientX - look.sx, e.clientY - look.sy) < 8 && performance.now() - look.t < 400;
    look = null;
    if (tap && e.type === 'pointerup') walkTo(e.clientX, e.clientY);
  };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}
function topView() {
  if (inside) setInside(false);
  const t = controls.target;
  camera.position.set(t.x, Math.max(6, camera.position.distanceTo(t) * 1.1), t.z + 0.001);
  controls.update(); dirty = true;
}
// На мобильном при увеличении видимая область может смещаться внутри страницы.
function fit3DViewport() {
  const view=window.visualViewport;
  if (!host || !view || view.width<=0 || view.height<=0) return;
  Object.assign(host.style,{
    inset:'auto', top:view.offsetTop+'px', left:view.offsetLeft+'px',
    width:view.width+'px', height:view.height+'px',
  });
}
function close3D() {
  window.visualViewport?.removeEventListener('resize',fit3DViewport);
  window.visualViewport?.removeEventListener('scroll',fit3DViewport);
  if (frame) cancelAnimationFrame(frame);
  frame = null;
  if (resizeObserver) resizeObserver.disconnect();
  disposeScene();
  if (controls) controls.dispose();
  if (renderer) { renderer.dispose(); renderer.domElement.remove(); }
  renderer = scene = camera = controls = activeModel = null; inside = false; walk = look = null;
  if (host) host.remove();
  host = null;
  // план квартиры под 3D ещё открыт — страница под ним по-прежнему не прокручивается
  const flat = $('flatPanel');
  if (!(flat && flat.classList.contains('open'))) document.body.classList.remove('measure-open');
}
async function open3D(model) {
  if (!model?.items) {
    const obj=typeof flatObj==='function' ? flatObj() : null;
    if (!obj) { alert('Сначала выберите объект.'); return; }
    model={name:obj.name,rooms:objectRooms(obj),items:v3Closed(flatItems())};
  }
  if (!model.items.length) { alert('Для 3D нужна хотя бы одна замкнутая комната на плане.'); return; }
  try {
    await ensureThree();
  } catch (e) {
    alert(e.message || 'Не удалось загрузить 3D-библиотеку'); return;
  }
  close3D();
  activeModel=model;
  host = document.createElement('div'); host.id = 'interactive3DPanel';
  host.innerHTML = '<div class="v3-head"><b>3D · ' + escapeHtml(model.name || 'Объект') + '</b><div><button type="button" data-view="inside">Внутри</button><button type="button" data-view="top">Сверху</button><button type="button" data-view="reset">Обзор</button><button type="button" data-close aria-label="Закрыть">✕</button></div></div><div class="v3-stage"></div><div class="v3-hint">Повернуть — одним пальцем · Приблизить — двумя пальцами · Сдвинуть — двумя пальцами</div>';
  document.body.appendChild(host); document.body.classList.add('measure-open');
  fit3DViewport();
  window.visualViewport?.addEventListener('resize',fit3DViewport);
  window.visualViewport?.addEventListener('scroll',fit3DViewport);
  const stage = host.querySelector('.v3-stage');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Стены и солнце неподвижны. Для поворота камеры пересчёт теней не нужен.
  renderer.shadowMap.autoUpdate = false;
  stage.appendChild(renderer.domElement);
  camera = new THREE.PerspectiveCamera(45, stage.clientWidth / Math.max(1, stage.clientHeight), 0.05, 500);
  controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = Math.PI * 0.495;
  controls.addEventListener('change', () => { dirty = true; });
  buildScene();
  if (model.rooms.some(r=>v3FinishSpec(r.measure?.finish3d?.wall))) {
    const legend=document.createElement('div');
    legend.className='v3-legend';
    legend.setAttribute('aria-label','Отделки');
    for (const [kind,style] of Object.entries(V3_FINISHES)) {
      if (kind==='tile' && !model.rooms.some(r=>r.measure?.finish3d?.sections?.some(s=>s.kind==='tile'))) continue;
      if (kind==='bare' && !model.rooms.some(r=>r.measure?.finish3d?.showUnfinished)) continue;
      const item=document.createElement('span');
      item.className='v3-finish-'+kind;
      item.textContent=style.label;
      legend.appendChild(item);
    }
    host.insertBefore(legend,host.querySelector('.v3-hint'));
  }
  if (paints.length) {
    // с раскраской карнизы скрыты: за ними видно, до какого места сделаны стена и потолок
    cornices.forEach(c => { c.visible = false; });
    const legend = document.createElement('div');
    legend.className = 'v3-legend';
    legend.innerHTML = '<span class="v3-paint-m2">Посчитано, м²</span><span class="v3-paint-pm">Посчитано, пог. м</span><button type="button" class="v3-paint-btn">Скрыть</button>';
    legend.querySelector('button').onclick = e => {
      const on = !paints[0]?.visible;
      paints.forEach(p => { p.visible = on; });
      cornices.forEach(c => { c.visible = !on; });
      e.target.textContent = on ? 'Скрыть' : 'Показать';
    };
    host.insertBefore(legend, host.querySelector('.v3-hint'));
  }
  if (tapeLabels.length) {
    const legend = document.createElement('div');
    legend.className = 'v3-legend';
    legend.innerHTML = '<span class="v3-tape-done">Лента поклеена</span><span class="v3-tape-left">Осталось поклеить</span>';
    host.insertBefore(legend, host.querySelector('.v3-hint'));
  }
  host.querySelector('[data-close]').onclick = close3D;
  host.querySelector('[data-view="top"]').onclick = topView;
  host.querySelector('[data-view="reset"]').onclick = buildScene;
  host.querySelector('[data-view="inside"]').onclick = () => { if (inside) buildScene(); else enterInside(); };
  bindInside(renderer.domElement);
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
    if (inside) {
      if (walk) {
        const k = Math.min(1, (performance.now() - walk.start) / walk.dur), e = k * k * (3 - 2 * k);
        camera.position.lerpVectors(walk.from, walk.to, e); dirty = true;
        if (k >= 1) walk = null;
      }
    } else controls.update();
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
  window.addEventListener('keydown', e => { 
    if (!host) return;
    if (e.key === 'Escape') { close3D(); return; }
    if (!inside) return;
    const mv = { ArrowUp: [0.2, 0], KeyW: [0.2, 0], ArrowDown: [-0.2, 0], KeyS: [-0.2, 0], KeyA: [0, -0.2], KeyD: [0, 0.2] }[e.code];
    if (mv) { e.preventDefault(); step(mv[0], mv[1]); }
    else if (e.code === 'ArrowLeft') { yaw += 0.08; placeEye(); }
    else if (e.code === 'ArrowRight') { yaw -= 0.08; placeEye(); }
  });
}
window.v3GklNiche = v3GklNiche;
window.v3GklScreens = v3GklScreens;
window.v3InvoiceModel = v3InvoiceModel;
window.v3WallFinish = v3WallFinish;
window.v3WallTrimParts = v3WallTrimParts;
window.v3OpeningParts = v3OpeningParts;   // для проверок
window.v3CeilStrips = v3CeilStrips;
window.v3Levels = v3Levels;
window.v3Tracks = v3Tracks;
window.v3Fixtures = v3Fixtures;
window.v3Tapes = v3Tapes;
window.v3PaintRects = v3PaintRects;
window.v3PolyMinusNiches = v3PolyMinusNiches;
window.v3SegOutside = v3SegOutside;
window.v3RoundCorners = v3RoundCorners;
window.v3Debug = () => ({ camera, set: (x, z, y, p) => { camera.position.set(x, EYE, z); yaw = y; pitch = p; placeEye(); } });
window.open3D = open3D;
window.close3D = close3D;
if (!document.head) return;   // проверки в Node — без страницы
const style = document.createElement('style');
style.textContent = `
#interactive3DPanel{color:#202833;position:fixed;inset:0;z-index:10020;background:#f4f6f8;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
#interactive3DPanel .v3-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:#fff;border-bottom:1px solid #dfe3e8;min-height:54px}
#interactive3DPanel .v3-head b{font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#interactive3DPanel .v3-head div{display:flex;gap:5px;flex-shrink:0}
#interactive3DPanel button{border:1px solid #cfd5dd;background:#fff;color:#1d2733;border-radius:8px;padding:8px 10px;font-size:12px;font-weight:600;font-family:inherit;min-height:36px;cursor:pointer}
#interactive3DPanel .v3-legend{display:flex;gap:12px;flex-wrap:wrap;padding:6px 12px;background:#fff;color:#384455;font-size:12px}
#interactive3DPanel .v3-legend span{display:inline-flex;align-items:center;gap:4px}
#interactive3DPanel .v3-legend span::before{content:"";width:13px;height:13px;border:1px solid #827163;border-radius:3px;background:#f8f6f0}
#interactive3DPanel .v3-finish-decor::before{background:repeating-linear-gradient(145deg,#c7a687 0 3px,#b99778 3px 4px)}
#interactive3DPanel .v3-finish-wallpaper::before{background:repeating-linear-gradient(90deg,#e4cabb 0 3px,#c7a897 3px 4px)}
#interactive3DPanel .v3-finish-tile::before{background:repeating-linear-gradient(45deg,#607360 0 3px,#a8986f 3px 4px)}
#interactive3DPanel .v3-legend .v3-paint-m2::before{background:#8fb0ea}
#interactive3DPanel .v3-legend .v3-paint-pm::before{background:#c58be0}
#interactive3DPanel .v3-paint-btn{border:1px solid #cfd6df;border-radius:8px;background:#fff;color:#1d2733;font:inherit;padding:4px 10px}
#interactive3DPanel .v3-legend .v3-tape-done::before{background:#1fa34a}
#interactive3DPanel .v3-legend .v3-tape-left::before{background:#f26a1b}
#interactive3DPanel .v3-stage{flex:1 1 0;min-height:0;position:relative;overflow:hidden;touch-action:none}
#interactive3DPanel canvas{position:absolute;inset:0;display:block;width:100%;height:100%;outline:none}
#interactive3DPanel .v3-hint{background:#fff;border-top:1px solid #dfe3e8;padding:9px 12px;color:#5d6878;font-size:12px;line-height:1.4}
#interactive3DPanel button.on{background:#1d2733;color:#fff;border-color:#1d2733}
#open3DPlanBtn{background:#1d2733;color:#fff;border-color:#1d2733}
@media(max-width:480px){#interactive3DPanel .v3-head{flex-wrap:wrap}#interactive3DPanel .v3-head b{width:100%}#interactive3DPanel .v3-head div{width:100%}#interactive3DPanel .v3-head button{flex:1;min-width:0;padding-inline:4px;overflow-wrap:anywhere}}
`;
document.head.appendChild(style);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();
