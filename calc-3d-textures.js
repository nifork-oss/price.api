// Материалы 3D: бесшовные образцы. Размер повтора указан в метрах.
const V3Texture = (() => {
  const tau = 2 * Math.PI, sin = Math.sin, cos = Math.cos;
  const frac = x => x - Math.floor(x);
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const mix = (a,b,t) => a.map((v,i)=>v+(b[i]-v)*t);
  const shade = (a,v) => a.map(x=>clamp(x*v,0,255));
  const gray = v => [v,v,v];
  const hash = (x,y) => frac(sin(x*127.1+y*311.7)*43758.5453);
  const smooth=t=>t*t*(3-2*t);
  function field(u,v,nx,ny,seed) {
    const x=frac(u)*nx,y=frac(v)*ny, ix=Math.floor(x),iy=Math.floor(y);
    const sx=smooth(frac(x)),sy=smooth(frac(y));
    const at=(a,b)=>hash((a%nx)+seed,(b%ny)-seed);
    const low=at(ix,iy)*(1-sx)+at(ix+1,iy)*sx;
    const high=at(ix,iy+1)*(1-sx)+at(ix+1,iy+1)*sx;
    return low*(1-sy)+high*sy;
  }
  // Нерегулярные проходы инструмента с плавными границами; раппорт замыкается по обеим осям.
  function decorSample(kind,u,v) {
    const mass=field(u,v,7,9,13)-0.5;
    const mottling=field(u,v,29,25,41)-0.5;
    const dust=field(u,v,95,101,29)-0.5;
    const sweep=field(u+v+mass*0.12,v-u,10,31,53)-0.5;
    if (kind==='suede') {
      const nap=0.64*sweep+0.36*(field(u-2*v,v+u,14,40,67)-0.5);
      return {color:247+11*mass+18*nap+4*mottling+2*dust,
              rough:213+42*nap+13*mottling,height:128+30*nap+25*dust};
    }
    const marks=0.6*sweep+0.4*(field(2*u-v,v+u,12,24,79)-0.5);
    const ridge=Math.max(0,0.2-Math.abs(marks-0.09))*5;
    return {color:245+21*mass+16*marks+8*mottling+3*dust+2*ridge,
            rough:202-24*marks+20*mottling,height:128+19*mass+33*marks+17*ridge+18*dust};
  }
  const grout = (x,y,w) => Math.min(x,y,1-x,1-y)<w;
  // Поры и мелкие прожилки непрерывны на стыках повторов.
  const pores=(u,v)=>0.58*sin(tau*(79*u+67*v))+0.42*cos(tau*(61*u-91*v));
  const grain = (u,v) => sin(tau*(24*v+0.12*sin(tau*2*u)+0.06*cos(tau*5*u))) +
    0.43*cos(tau*(49*v+0.18*sin(tau*3*u)))+
    0.22*sin(tau*(107*v+0.28*sin(tau*4*u)));

  const cloud = (u,v) => sin(tau*3*u+sin(tau*4*v))*cos(tau*3*v) +
    0.43*cos(tau*11*v+sin(tau*7*u))*sin(tau*8*u) +
    0.19*sin(tau*(29*v-23*u));
  const checker = (u,v) => {
    const x=u*4,y=v*4,i=Math.floor(x),j=Math.floor(y);
    if(grout(frac(x),frac(y),0.018)) return [121,107,91];
    const colors=(i+j)%2 ? [66,55,47] : [220,193,158];
    const edge=Math.min(frac(x),frac(y),1-frac(x),1-frac(y));
    return shade(colors,1+0.025*cloud(u,v)+0.08*(hash(i,j)-0.5)+0.018*pores(u,v)-0.09*Math.max(0,1-edge/0.055));
  };
  const oak = (u,v,chevron) => {
    // Ёлка: соседние половины повторяющегося раппорта зеркальны.
    const x=chevron ? Math.min(u,1-u)*2 : u;
    const y=v*6+(chevron ? x*3 : 0);
    const row=Math.floor(y), f=frac(y);
    const long=chevron ? x : frac(2*u+hash(row,4));
    if(f<0.022 || f>0.978 || (!chevron && long<0.009)) return [119,80,54];
    const tone=1+0.16*(hash(chevron ? Math.floor(u*2) : Math.floor(2*u+hash(row,4)),((row%6)+6)%6)-0.5);
    return shade(chevron ? [172,125,83] : [170,119,76],tone+0.056*grain(long,f)+0.033*cloud(u,v));
  };
  const marble = (u,v,dark) => {
    const drift=cloud(u,v);
    const wave=sin(tau*(2*u+v)+1.4*drift);
    const branch=Math.pow(1-Math.abs(sin(tau*(3*u+2*v)+2.5*drift)),23);
    const vein=Math.min(1,Math.pow(1-Math.abs(wave),dark ? 16 : 10)+0.34*branch);
    const base=shade(dark ? [49,59,39] : [225,207,181],1+0.13*drift+0.015*pores(u,v));
    const line=dark ? [190,182,117] : [172,124,80];
    if(grout(u,v,0.004)) return dark ? [60,62,47] : [185,168,145];
    return mix(base,line,vein*(dark ? 0.72 : 0.56));
  };
  const floral = (u,v) => {
    const x=frac(u+0.5*Math.floor(2*v))*2-1;
    const y=frac(2*v)*2-1;
    const stem=0.36*sin(3*y), d=Math.abs(x-stem);
    const leaf=(cx,cy,a) => {
      const px=x-cx,py=y-cy, c=cos(a),s=sin(a);
      return ((c*px+s*py)/0.31)**2+((-s*px+c*py)/0.074)**2;
    };
    const f=Math.min(leaf(stem+0.18,y>0 ? 0.55 : -0.37,0.65),leaf(stem-0.18,y>0 ? 0.31 : -0.65,-0.65));
    const bud=Math.hypot(x-stem-0.1,y-0.79);
    const base=shade([247,236,215],1+0.018*cloud(u,v));
    if (bud<0.12 && cos(24*bud+4*Math.atan2(y-0.79,x-stem-0.1))>-0.65) return mix(base,[166,103,84],0.47);
    if (d<0.014 || f<1) return mix(base,[143,121,79],0.53*(f<1 ? 1-0.22*f : 1));
    return base;
  };
  const glaze = (u,v) => {
    const y=v*4, row=Math.floor(y), x=frac(u*4+(row%2)/2)-0.5;
    const arc=0.46-0.57*Math.sqrt(Math.max(0,0.25-x*x));
    const edge=Math.abs(frac(y)-arc);
    if (edge<0.017 || Math.abs(x)>0.486 && frac(y)<arc) return [171,151,108];
    const gloss=0.12*cos(Math.PI*x)*sin(Math.PI*frac(y));
    return shade([67,79,64],0.98+gloss+0.14*(hash(Math.floor(u*4),row)-0.5)+0.05*cloud(u,v));
  };
  const patterns = {
    checker:[0.58,0.58,checker], oak:[2.4,0.96,(u,v)=>oak(u,v,false)],
    chevron:[0.58,0.82,(u,v)=>oak(u,v,true)],
    carpet:[0.37,0.37,(u,v)=>shade([137,37,48],0.82+0.34*hash(Math.floor(u*240),Math.floor(v*240))+0.04*cloud(u,v)+0.045*pores(u,v))],
    darkMarble:[1.2,0.6,(u,v)=>marble(u,v,true)], paleMarble:[1.2,0.6,(u,v)=>marble(u,v,false)],
    terrazzo:[0.38,0.38,(u,v)=>{
      const x=u*36,y=v*36,i=Math.floor(x),j=Math.floor(y),n=hash(i,j);
      const r=0.17+0.35*hash(i+3,j);
      return Math.hypot(frac(x)-0.52,frac(y)-0.52)<r ? shade(n>0.57 ? [68,63,58] : [172,152,132],0.91+0.19*n) : shade([213,205,192],0.91+0.13*n);
    }],
    suede:[2.15,1.85,(u,v)=>gray(decorSample('suede',u,v).color)],
    microcement:[2.4,2.1,(u,v)=>gray(decorSample('microcement',u,v).color)],
    linen:[0.34,0.75,(u,v)=>gray(241+6*cos(tau*22*u)+3*cos(tau*53*u)*cos(tau*4*v)+1.8*cloud(u,v))],
    floral:[0.8,0.92,floral],
    glaze:[0.48,0.44,glaze],
  };
  const has = key => Object.hasOwn(patterns,key);
  const sample = (key,u,v) => patterns[key][2](frac(u),frac(v));
  function map(THREE,key) {
    const [w,h]=patterns[key],size=256, data=new Uint8Array(size*size*4);
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const offset=4*(y*size+x);
      data.set([...sample(key,(x+0.5)/size,(y+0.5)/size).map(c=>Math.round(clamp(c,0,255))),255],offset);
    }
    return makeMap(THREE,data,size,w,h,true);
  }
  function makeMap(THREE,data,size,w,h,isColor) {
    const texture=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
    texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
    texture.repeat.set(1/w,1/h);
    texture.magFilter=THREE.LinearFilter;
    texture.minFilter=THREE.LinearMipMapLinearFilter;
    texture.generateMipmaps=true;
    texture.encoding=isColor ? THREE.sRGBEncoding : THREE.LinearEncoding;
    texture.needsUpdate=true;
    return texture;
  }
  function decorMaps(THREE,key) {
    const [w,h]=patterns[key],size=256;
    const bytes=()=>new Uint8Array(size*size*4);
    const color=bytes(),rough=bytes(),height=bytes();
    const write=(buffer,i,v)=>{
      buffer[i]=buffer[i+1]=buffer[i+2]=Math.round(clamp(v,0,255)); buffer[i+3]=255;
    };
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const i=4*(y*size+x);
      const sample=decorSample(key,(x+0.5)/size,(y+0.5)/size);
      write(color,i,sample.color); write(rough,i,sample.rough); write(height,i,sample.height);
    }
    return {map:makeMap(THREE,color,size,w,h,true),roughnessMap:makeMap(THREE,rough,size,w,h,false),
            bumpMap:makeMap(THREE,height,size,w,h,false)};
  }
  const hasDecor=key=>key==='suede' || key==='microcement';
  return {has,sample,map,hasDecor,decorMaps};
})();
