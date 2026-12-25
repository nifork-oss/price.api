// Последовательный обмер: схема отдельно от фактических длин и от ручной рулетки.
let rlBatch = null;
const RL_BATCH_LIMIT = 50;
function rulerBatchActive() { return !!rlBatch && rlBatch.room === measure && measureTab === 'walls'; }
let rlBatchWake = null, rlBatchWakePending = false;
function rulerBatchWakeRelease() {
  const lock=rlBatchWake; rlBatchWake=null;
  if (lock) lock.release().catch(()=>{});
}
async function rulerBatchKeepAwake() {
  const d=rlBatch;
  if (!d || !d.running || rlBatchWake || rlBatchWakePending || !navigator.wakeLock || document.hidden) return;
  rlBatchWakePending=true;
  try {
    const lock=await navigator.wakeLock.request('screen');
    if (rlBatch!==d || !d.running) { await lock.release(); return; }
    rlBatchWake=lock;
    lock.addEventListener('release',()=>{ if (rlBatchWake===lock) rlBatchWake=null; });
  } catch(e) { /* На части телефонов недоступно; предупреждение остаётся на экране. */ }
  finally { rlBatchWakePending=false; }
}
document.addEventListener('visibilitychange',()=>{ if (!document.hidden) rulerBatchKeepAwake(); });
function rulerBatchReset() { rlBatch = null; rulerBatchWakeRelease(); }
function rulerBatchScrollTop() {
  const el=document.getElementById('mpBody'); if (el) el.scrollTop=0;
}
function rulerBatchExisting() {
  const m = measure;
  return m.shape === 'free' && m.walls.length >= 3 && Array.isArray(m.turns) && m.turns.length >= m.walls.length - 1
    ? m.walls.slice(1).map((_, i) => rlTurnDeg(m, i, m.turns, 'free')) : null;
}
function rulerBatchCanCreate() {
  return (!measure.walls.some(w => mNum(w) > 0) &&
    !(measure.openings || []).some(o => o.wall != null) &&
    !(measure.wallHeights || []).some(w => mNum(w) > 0) &&
    !(measure.ceilEls || []).length && !(measure.wallChecks || []).length &&
    !(measure.radNiches || []).length && !(measure.covers || []).length && !measure.molding);
}
function rulerBatchAvailable() { return !!rulerBatchExisting() || rulerBatchCanCreate(); }
function rulerBatchOpen() {
  if (!rulerBatchAvailable()) return;
  const old = rulerBatchExisting();
  rlWallDraft = null; rulerTarget = null; rulerPick = null; rlEditBase = null;
  document.getElementById('measurePanel').classList.remove('ruler-open');
  if (rlFull) rulerToggleFull(false);
  rlView = 'plan';
  rlBatch = { room: measure, phase: old ? 'ready' : 'shape', turns: old || [], redo: [], idx: -1, running: false };
  renderMeasure(); rulerBatchScrollTop();
}
function rulerBatchExit() { rulerBatchReset(); renderMeasure(); }

// Для замкнутой схемы мало нулевого разрыва: несмежные стены
// не должны пересекаться или даже касаться, а соседние — накладываться.
function rulerBatchSimple(segs) {
  const n=segs.length;
  const scale=Math.max(1,...segs.map(s=>Math.hypot(s.x2-s.x1,s.y2-s.y1)));
  const eps=1e-8*scale, crossEps=eps*scale;
  const cross=(a,x,y)=>(a.x2-a.x1)*(y-a.y1)-(a.y2-a.y1)*(x-a.x1);
  const on=(a,x,y)=>Math.abs(cross(a,x,y))<=crossEps &&
    x>=Math.min(a.x1,a.x2)-eps && x<=Math.max(a.x1,a.x2)+eps &&
    y>=Math.min(a.y1,a.y2)-eps && y<=Math.max(a.y1,a.y2)+eps;
  for(let i=0;i<n;i++) {
    const a=segs[i], b=segs[(i+1)%n];
    const ux=a.x2-a.x1,uy=a.y2-a.y1,vx=b.x2-b.x1,vy=b.y2-b.y1;
    if(Math.abs(ux*vy-uy*vx)<=crossEps && ux*vx+uy*vy<0) return false;
    for(let j=i+2;j<n;j++) {
      if(i===0 && j===n-1) continue;
      const b=segs[j], c1=cross(a,b.x1,b.y1),c2=cross(a,b.x2,b.y2),
        c3=cross(b,a.x1,a.y1),c4=cross(b,a.x2,a.y2);
      if(on(a,b.x1,b.y1)||on(a,b.x2,b.y2)||on(b,a.x1,a.y1)||on(b,a.x2,a.y2)||
         ((c1>crossEps&&c2<-crossEps||c2>crossEps&&c1<-crossEps)&&
          (c3>crossEps&&c4<-crossEps||c4>crossEps&&c3<-crossEps))) return false;
    }
  }
  return true;
}

// Условные длины: сначала единичные, затем детерминированные вариации.
// Замыкание только положительными добавками к одному/двум отрезкам;
// повороты никогда не меняются. Пересекающиеся варианты не принимаем.
function rulerBatchScheme(turns) {
  let heading=0;
  const dirs=[0,...turns].map(t=>{
    heading+=t;
    const r=heading*Math.PI/180;
    return [Math.cos(r),Math.sin(r)];
  });
  const n=dirs.length;
  function build(lengths) {
    let px=0,py=0,area=0;
    const segs=dirs.map(([u,v],i)=>{
      const x2=px+u*lengths[i],y2=py+v*lengths[i];
      const s={x1:px,y1:py,x2,y2}; area+=px*y2-x2*py; px=x2;py=y2;return s;
    });
    const closed=n>=3 && Math.hypot(px,py)<1e-6 && Math.abs(area)>1e-6 && rulerBatchSimple(segs);
    return {segs,closed};
  }
  const unit=Array(n).fill(1), open=build(unit);
  if(open.closed) return open;
  // Простой замкнутый обход имеет суммарный поворот ±360°.
  const winding=heading+rlNormDeg(-heading);
  if(n<3 || Math.abs(Math.abs(winding)-360)>1e-6) return open;
  function close(lengths) {
    const x=-dirs.reduce((s,d,i)=>s+d[0]*lengths[i],0),y=-dirs.reduce((s,d,i)=>s+d[1]*lengths[i],0);
    let best=Math.hypot(x,y)<1e-8?{cost:0,extra:[]}:null;
    const consider=(a,b,i,j)=>{
      if(a<-1e-8||b<-1e-8) return;
      a=Math.max(0,a);b=Math.max(0,b);
      if(!best||a+b<best.cost) best={cost:a+b,extra:[[i,a],[j,b]]};
    };
    dirs.forEach(([u,v],i)=>{
      if(Math.abs(x*v-y*u)<1e-8) consider(x*u+y*v,0,i,i);
      dirs.forEach(([w,z],j)=>{
        if(j<=i) return;
        const det=u*z-v*w;
        if(Math.abs(det)>1e-8) consider((x*z-y*w)/det,(u*y-v*x)/det,i,j);
      });
    });
    if(!best) return null;
    best.extra.forEach(([i,k])=>{lengths[i]+=k;});
    return build(lengths);
  }
  const first=close(unit.slice());
  if(first?.closed) return first;
  // Сначала пробуем равномерно удлинить противоположные стены.
  for(let i=0,tries=0;i<n&&tries<32;i++) for(let j=i+1;j<n&&tries<32;j++){
    if(Math.hypot(dirs[i][0]+dirs[j][0],dirs[i][1]+dirs[j][1])>1e-8) continue;
    tries++; const lengths=unit.slice(); lengths[i]+=1; lengths[j]+=1;
    const candidate=close(lengths);
    if(candidate?.closed) return candidate;
  }
  // Разные условные длины, одинаковые при повторном открытии той же схемы.
  // Ограничиваем поиск, чтобы не блокировать мобильный интерфейс.
  let seed=0x9e3779b9;
  for(let attempt=0;attempt<128;attempt++){
    const lengths=dirs.map(()=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return 1+(seed%300)/100;
    });
    const candidate=close(lengths);
    if(candidate?.closed) return candidate;
  }
  return open;
}
function rulerBatchRenderShape() {
  const body=document.getElementById('mpBody'), top=body?.scrollTop;
  const expanded=document.getElementById('rlBatchTurns')?.open;
  renderMeasure();
  const details=document.getElementById('rlBatchTurns');
  if(details && expanded) details.open=true;
  if(body && Number.isFinite(top)) body.scrollTop=top;
}
function rulerBatchEditShape() {
  if(!rulerBatchActive() || rlBatch.phase!=='ready' || !rulerBatchCanCreate()) return;
  rlBatch.running=false; rlBatch.idx=-1; rlBatch.phase='shape'; rlBatch.redo=[];
  rulerBatchWakeRelease(); renderMeasure(); rulerBatchScrollTop();
}
function rulerBatchTurnLabel(t) {
  return t===0?'↑ Прямо':t<0?'↰ Налево '+Math.abs(t)+'°':'↱ Направо '+t+'°';
}
function rulerBatchAddTurn(value) {
  if (!rulerBatchActive() || rlBatch.phase !== 'shape' || rlBatch.turns.length >= RL_BATCH_LIMIT-1) return;
  const raw = String(value).trim(), num = Number(raw.replace(',','.').replace('−','-'));
  if (!raw || !Number.isFinite(num)) { showAddToast('Введите угол в градусах'); return; }
  const deg = rlNormDeg(num % 360);
  if (Math.abs(deg) === 180) { showAddToast('Разворот на 180° накладывает стены друг на друга'); return; }
  rlBatch.turns.push(deg); rlBatch.redo = [];
  rulerBatchRenderShape();
}
function rulerBatchTurnHistory(redo) {
  if (!rulerBatchActive() || rlBatch.phase !== 'shape') return;
  const from = redo ? rlBatch.redo : rlBatch.turns, to = redo ? rlBatch.turns : rlBatch.redo;
  if (from.length) { to.push(from.pop()); rulerBatchRenderShape(); }
}
function rulerBatchFinishShape() {
  if (!rulerBatchActive() || rlBatch.phase !== 'shape') return;
  const turns = rlBatch.turns;
  if (!rulerBatchScheme(turns).closed) { showAddToast('Не получилась схема без пересечений — уточните повороты'); return; }
  rulerSnapshot();
  const n=turns.length+1;
  measure.shape='free'; measure.startHeading=0; measure.walls=Array(n).fill('');
  measure.wallHeights=Array(n).fill(''); measure.turns=[]; measure.angles=[];
  turns.forEach((deg,i)=>rulerWriteTurn(measure,i+1,deg));
  rulerWriteTurn(measure,n, -turns.reduce((sum,t)=>sum+t,0)); // угол последней стены к первой
  rlBatch.phase='ready'; rlBatch.idx=-1;
  saveMeasureDraft(); renderMeasure(); rulerBatchScrollTop();
}
function rulerBatchNext() { return measure.walls.findIndex(w => !(mNum(w)>0)); }
function rulerBatchStart(idx = rulerBatchNext()) {
  if (!rulerBatchActive() || rlBatch.phase !== 'ready' || !Number.isInteger(idx) || idx < 0 || idx >= measure.walls.length) return;
  rlBatch.idx=idx; rlBatch.running=true;
  renderMeasure(); rulerBatchScrollTop(); rulerBatchKeepAwake();
}
function rulerBatchPause() {
  if (!rulerBatchActive()) return;
  rlBatch.running=false; rlBatch.idx=-1; rulerBatchWakeRelease(); renderMeasure();
}
function rulerBatchAfterHistory() {
  if (!rlBatch) return;
  const turns=rulerBatchExisting();
  if (!turns) { rulerBatchReset(); return; }
  rlBatch.turns=turns; rlBatch.phase='ready'; rlBatch.running=false; rlBatch.idx=-1; rulerBatchWakeRelease();
}
// Не перехватываем ручной режим. В последовательном режиме любые прочие
// источники/поздние пакеты игнорируются, а не попадают в обычную клавиатуру.
function rulerBatchReceive(m, source) {
  if (!rulerBatchActive()) return false;
  const d=rlBatch;
  if (source !== 'fnirsi' || !laserConnected || !d.running || d.phase!=='ready' || d.idx<0 || !(m>0) || !Number.isFinite(m)) return true;
  const i=d.idx;
  rulerSnapshot();
  measure.walls[i]=laserFmt(m);
  const next=rulerBatchNext();
  d.idx=next; d.running=next>=0;
  if (!d.running) rulerBatchWakeRelease();
  saveMeasureDraft(); renderMeasure(); rulerBatchScrollTop();
  return true;
}
function rulerBatchConnectionText() {
  return typeof laserConnected !== 'undefined' && laserConnected && laserDev && laserDev.kind==='fnirsi'
    ? 'IR40 подключён' : 'IR40 не подключён — замеры сохранены. Подключите снова.';
}
function rulerBatchConnectionUpdate() {
  const el=document.getElementById('rlBatchConnection');
  if (el) el.textContent=rulerBatchConnectionText();
}
function rulerBatchSvg(segs, selected, schematic, close) {
  const xs=[0,...segs.map(s=>s.x2)], ys=[0,...segs.map(s=>s.y2)];
  const minX=Math.min(...xs),minY=Math.min(...ys), w=Math.max(...xs)-minX,h=Math.max(...ys)-minY;
  const k=Math.min(260/Math.max(w,.1),174/Math.max(h,.1));
  const X=x=>160+(x-minX-w/2)*k, Y=y=>114+(y-minY-h/2)*k;
  const rows=segs.map((s,i)=>{
    const a=X(s.x1),b=Y(s.y1),c=X(s.x2),d=Y(s.y2), active=i===selected, started=i===0;
    const mx=(a+c)/2,my=(b+d)/2;
    return `<path d="M${a} ${b}L${c} ${d}" stroke="${active?'#e4a600':started?'#387cba':'#20262e'}" stroke-width="${active?5:3}" fill="none" stroke-linecap="round"/><circle cx="${mx}" cy="${my}" r="11" fill="${active?'#ffc83d':started?'#387cba':'white'}" stroke="#20262e"/><text x="${mx}" y="${my+4}" text-anchor="middle" fill="${started&&!active?'white':'#20262e'}" font-size="12" font-weight="700">${i+1}</text>`;
  }).join('');
  const end=segs[segs.length-1];
  const gap=close && end && Math.hypot(end.x2,end.y2)>1e-6 ? `<path d="M${X(end.x2)} ${Y(end.y2)}L${X(0)} ${Y(0)}" stroke="#c2361f" stroke-dasharray="5 4" fill="none"/>`:'';
  return `<svg class="rl-batch-svg" viewBox="0 0 320 228" role="img" aria-label="${schematic?'Условная схема':'Фактический контур'}">${rows}${gap}<circle cx="${X(0)}" cy="${Y(0)}" r="4" fill="#387cba"/></svg>`;
}
function rulerBatchHtml() {
  const d=rlBatch, shape=d.phase==='shape';
  const scheme=rulerBatchScheme(d.turns);
  const n=d.turns.length+1, next=shape?-1:rulerBatchNext(), complete=!shape && next<0;
  const g=complete?rulerGeometry(measure):null;
  const segs=shape && !scheme.closed ? (()=>{ // Открытый набросок с равными условными стенами
    let x=0,y=0,a=0;return [0,...d.turns].map(t=>{a+=t;const x2=x+Math.cos(a*Math.PI/180),y2=y+Math.sin(a*Math.PI/180),s={x1:x,y1:y,x2,y2};x=x2;y=y2;return s;});
  })():scheme.segs;
  const schematic=!complete;
  const simple=!g || rulerBatchSimple(g.segs);
  const selected=shape? n-1 : d.running?d.idx:next;
  const title=shape?'1. Форма помещения':'2. Последовательный замер';
  const status=shape?`Стена ${n} · ${scheme.closed?'можно замкнуть схему':'задайте следующий поворот'}`:d.running?`Измеряйте стену № ${d.idx+1}`:complete?'Все стены измерены':`Следующая — стена № ${next+1}`;
  const btn=(label,js,cls='',disabled=false)=>`<button type="button" class="rl-tool ${cls}" onclick="${js}" ${disabled?'disabled':''}>${label}</button>`;
  return `<section class="mp-sec rl-sec rl-batch">
    <div class="rl-batch-head"><b>${title}</b>${btn('Ручной режим','rulerBatchExit()')}</div>
    <div class="rl-batch-status" aria-live="polite">${status}<small>${shape?(d.turns.length?'Последний: '+rulerBatchTurnLabel(d.turns[n-2]):'Синяя отметка — начало обхода'):`${measure.walls.filter(w=>mNum(w)>0).length} из ${measure.walls.length} · осталось ${measure.walls.filter(w=>!(mNum(w)>0)).length}`}</small></div>
    <div class="rl-batch-plan">${rulerBatchSvg(g?g.segs:segs,selected,schematic,complete)}<small>${schematic?'Схема условная, не в масштабе':'Контур по измеренным длинам'}</small></div>
    ${shape?`<div class="rl-direction">${btn('↑ Прямо','rulerBatchAddTurn(0)')}${btn('↰ Налево 90°','rulerBatchAddTurn(-90)')}${btn('↱ Направо 90°','rulerBatchAddTurn(90)')}</div>
    <form class="rl-batch-angle" onsubmit="event.preventDefault();rulerBatchAddTurn(this.elements.angle.value)"><label>Поворот, ° <input name="angle" inputmode="text" placeholder="−37 или 73" required></label><button class="rl-tool" type="submit">Добавить</button></form>
    <small>Минус — налево, плюс — направо. Последний угол к первой стене вычисляется при завершении.</small>
    <div class="rl-batch-actions">${btn('↶ Назад','rulerBatchTurnHistory(false)','',!d.turns.length)}${btn('↷ Вперёд','rulerBatchTurnHistory(true)','',!d.redo.length)}${btn('Замкнуть схему','rulerBatchFinishShape()','on',!scheme.closed)}</div>
    ${n>=3&&!scheme.closed?'<p class="rl-batch-warn">Добавьте или уточните повороты: замкнутая схема не должна пересекать сама себя.</p>':''}`:
    `${rulerBatchCanCreate()?btn('Уточнить повороты','rulerBatchEditShape()'): ''}<div id="rlBatchConnection">${rulerBatchConnectionText()}</div>${d.running?'<small>Оставьте страницу открытой и экран включённым до конца замеров.</small>':''}
    <div class="rl-batch-actions">${btn('📏 Подключение','laserMenu()')}${d.running?btn('Пауза','rulerBatchPause()'):btn('Начать / продолжить','rulerBatchStart()','on',complete)}</div>
    ${rulerHistoryHtml()}
    ${complete?`<p class="${g.closed&&simple?'rl-ok':'rl-batch-warn'}">${g.closed&&!simple?'Контур пересекает сам себя. Проверьте длины и углы; значения не изменены.':g.gap<1e-6?'Периметр замкнулся':`Расхождение: ${Math.round(g.gap*1000)} мм${g.closed?' (в допуске 20 мм)':''}. Проверьте длины или углы; значения не изменены.`}</p>${btn('Уточнить углы в ручном режиме','rulerBatchExit()')}`:''}
    <div class="rl-batch-list">${measure.walls.map((w,i)=>`<div class="${selected===i?'on':''}"><span>Стена ${i+1}</span><b>${mNum(w)>0?mFmt(mNum(w))+' м':'—'}</b>${btn('Перемерить',`rulerBatchStart(${i})`,'',!(mNum(w)>0))}</div>`).join('')}</div>`}
    ${d.turns.length?`<details id="rlBatchTurns"><summary>Введённые повороты (${d.turns.length})</summary><ol>${d.turns.map((t,i)=>`<li>${i+1} → ${i+2}: ${rulerBatchTurnLabel(t)}</li>`).join('')}</ol></details>`:''}
  </section>`;
}
