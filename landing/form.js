/* FORM: landing'in organik gövdesi. Bağımlılık yok, düz WebGL2.
   Şekil bir uzaklık alanı (SDF): kemik gibi delikli, kablo gibi burulan bir
   düğüm. Noktalar her karede köşe gölgelendiricisinde yüzeye oturtulur; durum
   dokusu yok, bu yüzden kayan noktalı hedef de istemez.
   Altı malzeme ürünün altı moduna GÖNDERMEDİR, ürün çıktısı değildir;
   gerçek motor çıktısı sol sütundaki kliplerdir. */
(() => {
  const tuval = document.getElementById('form');
  const gl = tuval.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) { document.documentElement.classList.add('form-yok'); return; }

  const SDF = `
  uniform float uT;
  mat2 don(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }
  float smin(float a,float b,float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*h*k/6.; }
  float smax(float a,float b,float k){ return -smin(-a,-b,k); }
  float kapsul(vec3 p,vec3 a,vec3 b,float r0,float r1){
    vec3 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.);
    return length(pa-ba*h)-mix(r0,r1,h);
  }
  float alan(vec3 p){
    float nefes=sin(uT*.42);
    p.xz=don(p.y*1.05+.18*sin(uT*.13))*p.xz;
    p.x+=.10*sin(p.y*2.7+uT*.11);
    /* ana halka: kalınlığı çevresi boyunca değişir */
    vec3 q=vec3(p.x,p.y*.70,p.z);
    float th=atan(q.y,q.x);
    float kal=.165+.075*sin(th*2.+.7)+.040*sin(th*5.-1.2)+.010*nefes;
    float d=length(vec2(length(q.xy)-.60,q.z))-kal;
    /* ikinci halka: birincinin içinden geçer */
    vec3 r=p-vec3(.10,-.34,.0); r.yz=don(1.18)*r.yz; r.xy=don(.5)*r.xy;
    float t2=atan(r.y,r.x);
    d=smin(d,length(vec2(length(r.xy)-.36,r.z))-(.085+.030*sin(t2*3.+uT*.2)),.20);
    /* çıkıntılar */
    d=smin(d,kapsul(p,vec3(-.42,.52,.02),vec3(-.80,1.02,.26),.13,.035),.24);
    d=smin(d,kapsul(p,vec3(.44,.50,.0),vec3(.62,1.10,-.30),.12,.045),.22);
    d=smin(d,kapsul(p,vec3(.30,-.66,.05),vec3(.16,-1.30,.22),.13,.030),.26);
    /* gözenekler */
    d=smax(d,-(length(p-vec3(-.55,.22,.12))-.135),.09);
    d=smax(d,-(length(p-vec3(.52,-.18,.10))-.105),.08);
    d=smax(d,-(length(p-vec3(.16,.80,.05))-.085),.07);
    /* lif: yüzey boyunca akan ince oluklar */
    d+=.0085*sin(th*34.+p.z*16.+3.*sin(p.y*5.));
    d+=.020*sin(p.x*7.+uT*.21)*sin(p.y*6.3)*sin(p.z*7.7-uT*.17);
    return d*.72;
  }
  vec3 egim(vec3 p){
    const vec2 e=vec2(1.,-1.)*.0045;
    return (e.xyy*alan(p+e.xyy)+e.yyx*alan(p+e.yyx)+e.yxy*alan(p+e.yxy)+e.xxx*alan(p+e.xxx))/(4.*.0045*.0045);
  }
  vec3 otur(vec3 p, out float son){
    float d=0.;
    for(int i=0;i<4;i++){ d=alan(p); vec3 g=egim(p); p-=g*d/max(dot(g,g),.12); }
    son=abs(alan(p)); return p;
  }`;

  const ORTAK = `
  uniform mat4 uPV; uniform mat3 uM; uniform vec3 uKam; uniform vec2 uRes, uFare, uKay;
  uniform float uFareG, uOlcek, uPR;
  vec4 izdus(vec3 w){ vec4 c=uPV*vec4(w*uOlcek,1.); c.xy+=uKay*c.w; return c; }
  /* imleç kuvveti: üründeki "hover = kuvvet"in karşılığı */
  void it(inout vec4 c,float g){
    vec2 s=c.xy/c.w; vec2 f=(s-uFare)*vec2(uRes.x/uRes.y,1.); float d=length(f);
    float k=uFareG*g*exp(-d*d*16.);
    c.xy+=(f/max(d,.001))*vec2(uRes.y/uRes.x,1.)*k*c.w;
  }`;

  const NV = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aTohum; layout(location=1) in vec4 aR;
  uniform int uMod, uOnce; uniform float uGecis, uSolX, uSagX;
  flat out int vMod; out vec3 vN; out vec3 vV; out float vAO; out vec4 vR; out float vIsik; flat out vec2 vHucre;
  ${SDF}${ORTAK}
  void at(){ gl_Position=vec4(9.,9.,9.,1.); gl_PointSize=0.; }
  /* her malzeme bütçesini kendi kullanır: iri lekeler az, ince noktalar çok */
  float payi(int m){ return m==1?.30 : m==3?.92 : m==4?.20 : m==5?.62 : 1.; }
  void main(){
    vR=aR; float payE=payi(uOnce), payY=payi(uMod);
    if(aR.z>max(payE,payY)){ at(); return; }
    /* tohum yavaşça kayar, noktalar yüzeyin üstünde akar */
    vec3 s=aTohum; float ak=uT*(.020+.030*aR.x);
    s.xy=don(ak)*s.xy; s+=.05*sin(s.yzx*4.+uT*.15);
    float son; vec3 p=otur(s,son);
    if(son>.012){ at(); return; }
    vec3 n=normalize(egim(p));
    vAO=clamp(alan(p+n*.10)/.072,0.,1.)*.55+clamp(alan(p+n*.30)/.216,0.,1.)*.45;
    /* GEÇİŞ: bir dalga formun içinden soldan sağa geçer. Dalganın altındaki nokta
       yüzeyden kopar, savrulur, tepe noktasında malzeme değiştirir, geri oturur. */
    float sira=clamp(dot(p,vec3(.42,-.22,.10))+.5,0.,1.)*.72+aR.w*.28;
    float g=smoothstep(0.,1.,clamp(uGecis*2.3-sira*1.3,0.,1.));
    int m = g>=.5 ? uMod : uOnce; vMod=m;
    float can=uGecis<1.?sin(3.14159*g):0.;
    float pay=m==uMod?payY:payE, boyG=1.;
    if(aR.z>payE) boyG=clamp(g*2.-1.,0.,1.);
    if(aR.z>payY) boyG=clamp(1.-g*2.,0.,1.);
    if(aR.z>pay||boyG<=0.){ at(); return; }
    if(can>0.){
      vec3 f=vec3(sin(p.y*4.6+uT*1.3+aR.x*1.5),sin(p.z*5.2-uT*1.1+aR.y*1.5),sin(p.x*4.9+uT*.9));
      p+=can*(n*(.04+.55*aR.x*aR.x*aR.x*aR.x)+cross(n,f)*(.06+.20*aR.y*aR.y));
      p.xz=don(can*(.15+.45*aR.x))*p.xz;
    }
    /* küçük bir pay yüzeyden kopar: toz */
    float toz=pow(aR.y,170.); if(m<=2) p+=n*toz*(.10+.50*aR.x);
    vec3 w=uM*p; vN=uM*n; vV=normalize(uKam-w*uOlcek);
    vec4 c=izdus(w); it(c,.16);
    float uz=c.w; if(uz<.10){ at(); return; } float css=1.45+1.25*aR.x;
    if(m==1) css=8.; if(m==2) css=1.5+aR.x; if(m==3) css=7.4; if(m==4) css=17.+10.*aR.x; if(m==5) css=6.6;
    css*=boyG*(m==1?1.:1.-.35*can);
    /* içinden geçerken noktalar ekranı kaplamasın diye tavan var */
    float px=clamp(css*uPR*(m==1?1.:5.2/uz),1.,38.*uPR);
    vHucre=vec2(0.);
    if(m==1){ vec2 ek=(c.xy/c.w*.5+.5)*uRes; vec2 h=floor(ek/px); vHucre=h; ek=(h+.5)*px; c.xy=(ek/uRes*2.-1.)*c.w; }
    /* metin sütununa yaklaşan noktalar seyrelir, yazı siyah üstünde kalır */
    float sx=c.x/c.w; float yer=max(smoothstep(uSolX-.10,uSolX+.16,sx),1.-smoothstep(uSagX,uSagX+.10+.30*can,sx));
    if(uSolX<1.9 && fract(aR.y*17.3+aR.x*5.1)<yer*1.01){ at(); return; }
    gl_Position=c; gl_PointSize=px; vIsik=1.+.55*can;
  }`;

  const NF = `#version 300 es
  precision highp float;
  flat in int vMod; in vec3 vN; in vec3 vV; in float vAO; in vec4 vR; in float vIsik; flat in vec2 vHucre;
  uniform float uT; out vec4 o;
  const vec3 KEMIK=vec3(.839,.800,.749), MINE=vec3(.600,.580,.510), METAL=vec3(.494,.490,.455),
             KABLO=vec3(.105,.090,.072), RONTGEN=vec3(.62,.74,.67);
  float zar(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
  void main(){
    vec2 q=gl_PointCoord*2.-1.; float r2=dot(q,q);
    vec3 n=normalize(vN), v=normalize(vV);
    if(vMod!=1 && r2>1.) discard;
    if(vMod==4 && zar(gl_FragCoord.xy+vR.xy*91.)>exp(-r2*2.6)*.85) discard;
    float yuz=dot(n,v);
    if(vMod==2 && abs(yuz)>.20+.10*vR.x) discard;
    if(vMod==5) n=normalize(floor(n*2.4+.5)+n*.18);
    vec3 A=normalize(vec3(-.55,.75,.60)), B=normalize(vec3(.8,-.15,-.55));
    float dif=clamp(dot(n,A)*.62+.38,0.,1.); dif*=dif;
    float ark=pow(clamp(dot(n,B),0.,1.),1.6);
    float fr=pow(1.-clamp(abs(dot(n,v)),0.,1.),2.6);
    float sp=pow(clamp(dot(n,normalize(A+v)),0.,1.),vMod==5?70.:26.);
    float leke=.5+.5*sin(vR.x*2.+n.x*3.+n.y*5.);
    vec3 mad=mix(mix(MINE,KEMIK,leke),METAL,.35*(1.-vAO));
    vec3 c=mix(KABLO,mad,smoothstep(.10,.95,vAO))*(dif*1.30+.05);
    c+=RONTGEN*fr*(.40+.35*vAO)+RONTGEN*ark*.16*vAO+KEMIK*sp*.55*vAO;
    if(vMod==0||vMod==1) c*=.72+.62*vR.y;
    if(vMod==0) c+=KEMIK*pow(vR.y,40.)*.5;
    if(vMod==1){
      float l=clamp(dot(c,vec3(.33))*1.5,0.,.999); ivec2 g=ivec2(gl_PointCoord*7.)-1;
      if(g.x<0||g.x>4||g.y<0||g.y>4) discard;
      int S[7]=int[7](4096,14336,145536,4681156,11512810,15252014,33080895);
      int bit=S[int(l*7.)]; if(((bit>>(g.y*5+g.x))&1)==0) discard;
      c=mix(MINE,KEMIK,l)*(.45+.75*l);
    }
    if(vMod==2) c=mix(KEMIK,RONTGEN,.55)*(.55+.55*vR.y);
    if(vMod==5){
      float bant=.5+.5*sin(dot(reflect(-v,n),vec3(5.,8.,3.)));
      c=mix(vec3(.055,.075,.070),RONTGEN*.85,bant*bant)*(.30+.80*vAO)+KEMIK*sp*1.4+RONTGEN*fr*.45;
    }
    o=vec4(pow(c*vIsik,vec3(.92)),1.);
  }`;

  /* TELLER: yüzeyden çıkan lif ve kablolar */
  const TV = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aTohum; layout(location=1) in vec4 aR; layout(location=2) in float aS;
  uniform float uSolX, uSagX, uGecis; out float vS; out float vAc;
  ${SDF}${ORTAK}
  void main(){
    float son; vec3 k=otur(aTohum,son); if(son>.012){ gl_Position=vec4(9.); vAc=0.; return; }
    vec3 n=normalize(egim(k));
    float boy=(.16+1.05*pow(aR.x,3.2))*(1.+.8*(uGecis<1.?sin(3.14159*uGecis):0.));
    vec3 p=k+n*boy*aS;
    float e=aS*aS*boy;
    p+=e*.55*vec3(sin(aS*5.+aR.y*6.3+uT*.24),cos(aS*4.2+aR.z*6.3-uT*.19)-.55,sin(aS*4.7+aR.w*6.3+uT*.21));
    vec4 c=izdus(uM*p); it(c,.30*aS+.12);
    float sx=c.x/c.w; vAc=uSolX<1.9?(1.-smoothstep(uSolX-.12,uSolX+.10,sx))*smoothstep(uSagX,uSagX+.16,sx):1.;
    vAc*=.35+.65*aR.y; vS=aS; gl_Position=c;
  }`;
  const TF = `#version 300 es
  precision highp float; in float vS; in float vAc; uniform float uTel; out vec4 o;
  void main(){ vec3 c=mix(vec3(.42,.39,.34),vec3(.70,.77,.71),vS); o=vec4(c,1.)*vAc*(1.-vS*.75)*uTel; }`;

  const prog = (v, f) => {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) {
      const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h);
      if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h));
      gl.attachShader(p, h);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i).name; u[a] = gl.getUniformLocation(p, a); }
    return { p, u };
  };
  let nokta, tel;
  try { nokta = prog(NV, NF); tel = prog(TV, TF); }
  catch (e) { console.error(e); document.documentElement.classList.add('form-yok'); return; }

  /* sabit tohum: form her açılışta aynı */
  let z = 20261230;
  const rs = () => { z |= 0; z = z + 0x6D2B79F5 | 0; let t = Math.imul(z ^ z >>> 15, 1 | z);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const kucuk = matchMedia('(max-width:900px)').matches;
  const ADET = kucuk ? 130000 : 340000, TEL = kucuk ? 420 : 1000, PARCA = 40;
  const tohum = () => [(rs() * 2 - 1) * 1.02, (rs() * 2 - 1) * 1.28, (rs() * 2 - 1) * .62];
  const tampon = (konum, boy, veri) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, veri, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(konum); gl.vertexAttribPointer(konum, boy, gl.FLOAT, false, 0, 0);
  };
  const vaoN = gl.createVertexArray(); gl.bindVertexArray(vaoN);
  { const a = new Float32Array(ADET * 3), b = new Float32Array(ADET * 4);
    for (let i = 0; i < ADET; i++) { a.set(tohum(), i * 3); for (let j = 0; j < 4; j++) b[i * 4 + j] = rs(); }
    tampon(0, 3, a); tampon(1, 4, b); }
  const vaoT = gl.createVertexArray(); gl.bindVertexArray(vaoT);
  { const N = TEL * PARCA * 2, a = new Float32Array(N * 3), b = new Float32Array(N * 4), s = new Float32Array(N);
    let k = 0;
    for (let i = 0; i < TEL; i++) { const t = tohum(), r = [rs(), rs(), rs(), rs()];
      for (let j = 0; j < PARCA; j++) for (const u of [j, j + 1]) { a.set(t, k * 3); b.set(r, k * 4); s[k++] = u / PARCA; } }
    tampon(0, 3, a); tampon(1, 4, b); tampon(2, 1, s); }

  const az = matchMedia('(prefers-reduced-motion: reduce)');
  const d = { en: 1, boy: 1, pr: 1, mod: 0, once: 0, gecis: 1, fx: 0, fy: 0, hx: 0, hy: 0, g: 0, gh: 0, oran: 1, t: 40, gorunur: true,
    acik: 0, p: 0, sira: -1,
    /* elle döndürme: açılar ve henüz uygulanmamış pay */
    don: [0, 0, 0], pay: [0, 0, 0], tut: false, yatir: false, kay: [0, 0],
    /* yaklaşma: kaydırmanın hedefi ve yumuşatılmış hali, 0 = ilk ekran, 1 = delikten geçildi */
    s: 0, sh: 0, metinSol: 0, panelSag: 0 };
  const metin = document.querySelector('.metin'), panel = document.querySelector('.efektler'), sahne = document.querySelector('.sahne');
  const olc = () => {
    const k = tuval.getBoundingClientRect(); d.en = k.width; d.boy = k.height;
    d.pr = Math.min(devicePixelRatio || 1, 2); tuval.width = k.width * d.pr; tuval.height = k.height * d.pr;
    d.metinSol = metin.offsetLeft; d.panelSag = panel.offsetLeft + panel.offsetWidth;
  };
  const ciz = () => {
    const yan = d.en / d.boy, genis = d.en > 900, f = 1 / Math.tan(.30), yk = .1, uz = 40, Z = 5.2;
    /* Liste kapalıyken form sola taşar ve sağı boş bırakır; açılınca listeyle
       başlığın arasına çekilir. .565: formun eninin (ölçek x yükseklik) oranı. */
    const ara = (a, b) => a + (b - a) * d.p;
    const olcek = ara(Math.min(1.72, d.metinSol * .91 / (d.boy * .565)), Math.min(1.36, (d.metinSol - d.panelSag) * .9 / (d.boy * .565)));
    const merkez = ara(d.metinSol * .47, (d.panelSag + d.metinSol) / 2 - 8) + .036 * olcek * d.boy;
    const kx = d.hx * .35, ky = d.hy * .22;
    const a = d.t * .055, e = .22, c = Math.cos(a), s = Math.sin(a), ce = Math.cos(e), se = Math.sin(e);
    const R = [c, s, 0, -s, c, 0, 0, 0, 1];
    /* z'de küçük salınım + y'de yavaş dönüş */
    const yr = .55 * Math.sin(a) + (d.gecis < 1 && !az.matches ? .7 * Math.sin(Math.PI * d.gecis) ** 2 : 0);
    /* elle verilen açı kendi salınımının üstüne biner: Rz(yatış) Rx(eğim) Ry(dönüş) */
    /* yaklaşırken açı sıfıra döner ki kamera deliğe denk gelsin */
    const yum = (a, b, x) => { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
    const duz = 1 - yum(.05, .6, d.s), sar = (x) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));
    const [dy, dx, dz] = d.don.map((x) => sar(x) * duz), cY = Math.cos(yr + dy), sY = Math.sin(yr + dy), cX = Math.cos(dx), sX = Math.sin(dx), cZ = Math.cos(dz), sZ = Math.sin(dz);
    const M = new Float32Array(9);
    [[ce, se, 0], [-se, ce, 0], [0, 0, 1]].forEach(([x, y, z], i) => {
      const x1 = cY * x + sY * z, z1 = -sY * x + cY * z, y2 = cX * y - sX * z1, z2 = sX * y + cX * z1;
      M[i * 3] = cZ * x1 - sZ * y2; M[i * 3 + 1] = sZ * x1 + cZ * y2; M[i * 3 + 2] = z2;
    });
    /* KAMERA. Durağanken orijine bakar ve imleçle hafif kayar. Kaydırdıkça
       deliğin (nesne uzayında DELIK) hizasına gelir, ilerler ve içinden geçer. */
    const O = genis ? olcek : Math.min(1.0, yan * ara(1.42, 1.72)), DELIK = [-.06, .37, 0];
    const H = [0, 1].map((i) => (M[i] * DELIK[0] + M[3 + i] * DELIK[1] + M[6 + i] * DELIK[2]) * O);
    const c1 = yum(0, .6, d.s), kar = (a, b) => a + (b - a) * c1;
    const goz = [kar(kx, H[0]), kar(ky, H[1]), Z - (Z + 1.5) * d.s], bak = [H[0] * c1, H[1] * c1, goz[2] - Z];
    let F = bak.map((x, i) => x - goz[i]); const L = Math.hypot(...F); F = F.map((x) => x / L);
    let S = [-F[2], 0, F[0]]; const sl = Math.hypot(S[0], S[2]); S = S.map((x) => x / sl);
    const U = [S[1] * F[2] - S[2] * F[1], S[2] * F[0] - S[0] * F[2], S[0] * F[1] - S[1] * F[0]];
    const nok = (v) => v[0] * goz[0] + v[1] * goz[1] + v[2] * goz[2];
    const A = -(uz + yk) / (uz - yk), B = -2 * uz * yk / (uz - yk), PV = new Float32Array(16);
    for (let i = 0; i < 3; i++) { PV[i * 4] = S[i] * f / yan; PV[i * 4 + 1] = U[i] * f; PV[i * 4 + 2] = -F[i] * A; PV[i * 4 + 3] = F[i]; }
    PV[12] = -nok(S) * f / yan; PV[13] = -nok(U) * f; PV[14] = nok(F) * A + B; PV[15] = -nok(F);
    const kur = (P) => {
      gl.useProgram(P.p); const u = P.u;
      gl.uniform1f(u.uT, d.t); gl.uniformMatrix4fv(u.uPV, false, PV); gl.uniformMatrix3fv(u.uM, false, M);
      gl.uniform1f(u.uGecis, d.gecis); if (u.uKam) gl.uniform3f(u.uKam, ...goz);
      gl.uniform2f(u.uRes, tuval.width, tuval.height); gl.uniform2f(u.uFare, d.fx, d.fy); gl.uniform1f(u.uFareG, d.g * (1 - c1));
      d.kay = [(genis ? 2 * merkez / d.en - 1 : .10) * (1 - c1), (genis ? ara(-.07, 0) : ara(.33, .22)) * (1 - c1)]; gl.uniform2f(u.uKay, d.kay[0], d.kay[1]);
      gl.uniform1f(u.uOlcek, O); if (u.uPR) gl.uniform1f(u.uPR, d.pr);
      /* yazı sütunlarının sınırları, kırpma uzayında */
      gl.uniform1f(u.uSolX, genis ? kar(2 * (d.metinSol - 24) / d.en - 1, 2.4) : 2); gl.uniform1f(u.uSagX, genis ? kar(ara(-1.5, 2 * (d.panelSag + 4) / d.en - 1), -2.4) : -9);
    };
    gl.viewport(0, 0, tuval.width, tuval.height); gl.clearColor(.031, .027, .039, 1);
    gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    kur(nokta); gl.uniform1i(nokta.u.uMod, d.mod); gl.uniform1i(nokta.u.uOnce, d.once); 
    gl.bindVertexArray(vaoN); gl.drawArrays(gl.POINTS, 0, Math.floor(ADET * d.oran));
    const telGuc = [.60, 0, .85, .45, .40, .50];
    kur(tel); gl.uniform1f(tel.u.uTel, telGuc[d.once] + (telGuc[d.mod] - telGuc[d.once]) * d.gecis);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
    gl.bindVertexArray(vaoT); gl.drawArrays(gl.LINES, 0, TEL * PARCA * 2);
  };
  let son = 0, ort = 16, istek = 0;
  const dongu = (n) => {
    istek = 0; const dt = Math.min(n - son, 60); son = n;
    if (!az.matches) d.t += dt / 1000;
    /* sırada yeni bir seçim varsa süren geçiş hızla tamamlanır, sıçramaz */
    d.gecis = Math.min(1, d.gecis + dt / (az.matches ? 1 : d.sira >= 0 ? 600 : 1900));
    if (d.gecis === 1 && d.sira >= 0) { const i = d.sira; d.sira = -1; basla(i); }
    d.p = az.matches ? d.acik : d.p + (d.acik - d.p) * (1 - Math.exp(-dt / 210));
    d.hx += (d.fx - d.hx) * .04; d.hy += (d.fy - d.hy) * .04; d.g += (d.gh - d.g) * .08;
    /* OrbitControls sönümü, uygulamadakiyle aynı: her karede kalan payın %8'i */
    const k = az.matches ? 1 : 1 - Math.pow(.92, dt / 16.7); let donuyor = d.tut;
    for (let i = 0; i < 3; i++) { const a = d.pay[i] * k; d.don[i] += a; d.pay[i] -= a; if (Math.abs(d.pay[i]) > 1e-4) donuyor = true; }
    d.don[1] = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d.don[1]));
    /* yavaş makinede nokta azalt. Eşik 30 Hz'in (33 ms) üstünde: pil tasarrufunda
       tarayıcı zaten 30 fps verir, o durumda nokta azaltmak bir şey kazandırmaz. */
    ort += (dt - ort) * .05; if (ort > 42 && d.oran > .35) { d.oran *= .8; ort = 16; }
    d.s += (d.sh - d.s) * (1 - Math.exp(-dt / 75)); if (Math.abs(d.sh - d.s) < 4e-4) d.s = d.sh;
    sahne.style.setProperty('--s', d.s.toFixed(4));
    ciz();
    /* delikten geçildiyse çizecek bir şey kalmaz, kaydırma yeniden başlatır */
    if (d.gorunur && !(d.s === 1 && d.sh === 1) && (!az.matches || d.gecis < 1 || donuyor || d.s !== d.sh)) iste();
  };
  const iste = () => { if (!istek) istek = requestAnimationFrame(dongu); };
  addEventListener('resize', () => { olc(); iste(); });
  /* DÖNDÜRME, Spatial Canvas'taki gibi: sürükle = döndür, Shift+sürükle = yatır.
     Ölçü OrbitControls'ünki: ekran boyu kadar sürükleme bir tam tur. */
  const cevir = (x, y, yatir) => {
    const b = 2 * Math.PI / d.boy;
    if (yatir) d.pay[2] -= x * b; else { d.pay[0] += x * b; d.pay[1] += y * b; }
    if (!istek) { son = performance.now(); iste(); }
  };
  let oncekiX = 0, oncekiY = 0;
  /* yatırma: imleç formun merkezi etrafında dönerken form onu izler (Engine.setupMouse) */
  const merkezAcisi = (x, y) => { const k = tuval.getBoundingClientRect();
    return Math.atan2(k.top + (1 - d.kay[1]) / 2 * d.boy - y, x - (d.kay[0] + 1) / 2 * d.en); };
  tuval.addEventListener('mousedown', (e) => e.preventDefault()); /* yazı seçilmesin */
  tuval.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    tuval.setPointerCapture(e.pointerId); d.tut = true; d.yatir = e.shiftKey; d.gh = 0; oncekiX = e.clientX; oncekiY = e.clientY;
    tuval.classList.add('tutuldu');
  });
  tuval.addEventListener('pointermove', (e) => {
    if (!d.tut || !e.isPrimary) return;
    if (d.yatir) { const f = merkezAcisi(e.clientX, e.clientY) - merkezAcisi(oncekiX, oncekiY); d.pay[2] += Math.atan2(Math.sin(f), Math.cos(f)); cevir(0, 0); }
    else cevir(e.clientX - oncekiX, e.clientY - oncekiY); oncekiX = e.clientX; oncekiY = e.clientY;
    document.documentElement.classList.add('dondu');
  });
  const birak = () => { d.tut = false; tuval.classList.remove('tutuldu'); };
  tuval.addEventListener('pointerup', birak); tuval.addEventListener('pointercancel', birak); tuval.addEventListener('lostpointercapture', birak);
  tuval.addEventListener('keydown', (e) => {
    const y = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!y) return;
    e.preventDefault(); cevir(y[0] * d.boy / 24, y[1] * d.boy / 24, e.shiftKey);
  });
  /* sürüklerken imleç formu ne iter ne de kamerayı kaydırır, yalnız çevirir */
  addEventListener('pointermove', (e) => { if (e.pointerType === 'touch' || az.matches || d.tut) return;
    const k = tuval.getBoundingClientRect();
    d.fx = e.clientX / d.en * 2 - 1; d.fy = 1 - (e.clientY - k.top) / d.boy * 2; d.gh = 1; }, { passive: true });
  document.addEventListener('pointerleave', () => { d.gh = 0; });
  const kaydir = () => {
    const yol = sahne.offsetHeight - d.boy; /* sabitleme kapalıysa (az hareket) 0 */
    d.sh = yol > 8 ? Math.max(0, Math.min(1, (scrollY - sahne.offsetTop) / (yol * .86))) : 0;
    if (!istek) { son = performance.now(); iste(); }
  };
  addEventListener('scroll', kaydir, { passive: true }); addEventListener('resize', kaydir);
  new IntersectionObserver(([g]) => { d.gorunur = g.isIntersecting; if (d.gorunur) { son = performance.now(); iste(); } }).observe(tuval);
  const basla = (i) => { if (i === d.mod) return; d.once = d.mod; d.mod = i; d.gecis = 0; iste(); };
  window.formMalzeme = (i) => { son = performance.now(); if (d.gecis < 1) { d.sira = i; iste(); } else basla(i); };
  window.formPanel = (acik) => { d.acik = acik ? 1 : 0; son = performance.now(); iste(); };
  olc(); kaydir(); d.s = d.sh; son = performance.now(); iste();
})();
