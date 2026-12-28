// The sample bedroom from outside. It flies together from many small soft discs, and where a disc has come home the real picture of
// that place takes over. The pictures: 24 around the room, each with a map of distances, so the eye can be anywhere between them:
// every pixel is sent out as a ray and finds what the two nearest pictures saw there. No ragged edges, and it stays glued to the marks.
// The discs, house/dust.webp: 512 px wide, four bands: high byte of x y z, low byte, colour, direction (octahedral) + size and wall.
import { gl2, bitmap, fit, FULL, E } from '../engine.js';
import { HOUSE, file } from './room-files.js';
import { Sorter } from './room-sort.js';

const LO = [-0.0093, -1.6, -0.0923]; const HI = [4.921, 4.2248, 2.7197]; const W = 512;
export const MID = [2.42, 1.3, 0.95]; // what the eye turns around
const UN = [4.72, 3.12, 1]; // the middle of the part that was not looked at
// when a place comes home, 0..1, so that you can read it: the floor from the middle out, the walls from the floor up, then what stands in the room
const HOME = `float home(float k,vec3 w,bool wall,float r){return clamp((k-.05*r-(wall?.20+.22*clamp(w.z/2.7,0.,1.):w.z<.05?.13*clamp(length(w.xy-vec2(2.42,1.3))/3.2,0.,1.):.42+.20*clamp(w.z/1.3,0.,1.)))/.32,0.,1.);}
// the part nobody has looked at yet stays unfinished
float unseen(vec3 w,vec3 Un){vec3 m=abs(w-Un);return step(m.x,.45)*step(m.y,.62);}
`;
const VS = `precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D D;uniform int Bh;uniform vec3 Lo,Hi,P0,Mid,Kk,Pt,Un;uniform vec2 Yp,Rs,Ce;uniform float Fo,T,Sz,Gn,Op,Got;
${HOME}
layout(location=0) in uint I;out vec4 vC;out vec2 vP;
float h(float n){return fract(sin(n*12.9898)*43758.5453);}
vec3 g(int b){return texelFetch(D,ivec2(int(I)%512,int(I)/512+b*Bh),0).rgb*255.;}
// a spring that lands, goes a touch too far and settles; exactly 0 at 0 and 1 at 1
float land(float u){return 1.-exp(-5.6*u)*(cos(6.2*u)+.55*sin(6.2*u))*(1.-u*u*u);}
void main(){
 vec3 a=g(0),b=g(1),d=g(3);vec3 w=mix(Lo,Hi,(a*256.+b)/65520.);vec3 col=g(2)/255.;
 vec2 o=d.xy/255.*2.-1.;vec3 n=vec3(o,1.-abs(o.x)-abs(o.y));if(n.z<0.)n.xy=(1.-abs(n.yx))*sign(n.xy);n=normalize(n);
 float bz=floor(d.z+.5),wd=floor(bz/32.),s=.005*pow(1.11,bz-wd*32.)*Sz;
 float id=float(I),r1=h(id*.0137),r2=h(id*.0071+3.),r3=h(id*.0193+7.);
 float k=mix(Kk.x,Kk.y,r2*r2);vec3 rel=w-Mid;
 float u=home(k,w,wd>.5,r1),q0=land(u),f=1.-q0,ff=clamp(f,0.,1.);
 // out there it is dust, turning slowly around the middle; coming home it turns faster because the circle gets smaller
 float th=f*(1.3+1.5*r2)+ff*T*.035*(.5+r3);float c0=cos(th),s0=sin(th);vec2 xy=mat2(c0,s0,-s0,c0)*rel.xy*(1.+f*(.25+1.5*r3));
 float z=mix(rel.z,(r1-.5)*5.2+.35,f);
 vec3 X=Mid+vec3(xy,z)+ff*.10*vec3(sin(T*.42+r1*40.),cos(T*.37+r2*40.),sin(T*.31+r3*40.))+vec3(0,0,Kk.z*ff*(.4+r3));
 float un=unseen(w,Un);
 // the curtains go with their wall when that is cut away
 if(w.x>4.2&&w.y>1.2&&w.z>.35&&wd<.5&&sin(Yp.x)<0.&&u>.5){gl_Position=vec4(2,2,2,1);return;}
 vec3 v=X-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec3 fn=wd<.5?n:wd<1.5?vec3(1,0,0):wd<2.5?vec3(-1,0,0):wd<3.5?vec3(0,1,0):vec3(0,-1,0);
 float face=smoothstep(.0,.15,dot(fn,-normalize(v)));float al=mix(face,1.,smoothstep(.05,.5,ff));
 if(q.y<.16||al<.01){gl_Position=vec4(2,2,2,1);return;}
 vec2 cp=Ce+vec2(q.x,-q.z)/q.y*Fo;
 vec2 dp=cp-Pt.xy;float L=exp(-dot(dp,dp)/(Pt.z*Pt.z));
 cp+=dp*L*ff*.35; // dust makes way for the light
 float lum=dot(col,vec3(.3,.6,.1));vec3 green=vec3(.18,.90,.57);
 vec3 dust=mix(col*.9,green,step(.86,r3))*(.34+1.35*L);
 vec3 room=col*(Gn+L*.62);room=mix(room,green*(.55+.45*sin(T*2.2+w.z*5.)),un);
 vec3 c=mix(room,dust,smoothstep(.02,.45,ff));
 al*=mix(mix(1.,step(.80,r1),un),step(.62,r1)*(.55+.45*r2),smoothstep(.25,.7,ff));
 al*=1.-Got*(1.-un)*smoothstep(.84,.97,u);if(al<.01){gl_Position=vec4(2,2,2,1);return;} // the picture takes over
 s*=mix(mix(1.,.55,un),.5+2.6*r3*r3*r3*r3,ff);
 vec3 t=normalize(abs(n.z)<.9?cross(n,vec3(0,0,1)):cross(n,vec3(1,0,0))),bt=cross(n,t);
 vec2 e=vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.;
 vec3 E=(t*e.x+bt*e.y)*s*2.1;E=vec3(E.x*ca-E.y*sa,E.x*sa+E.y*ca,E.z);E=vec3(E.x,E.y*cb+E.z*sb,-E.y*sb+E.z*cb);
 vec2 fl=vec2(E.x,-E.z)/q.y*Fo;                    // lying on its surface
 vec2 up=e*min(s*2.1/q.y*Fo,26.);                  // dust: a round speck, always facing you
 vec2 df=mix(fl,up,smoothstep(.15,.6,ff));if(length(df)<.8)df=e*.8;
 al*=mix(1.,smoothstep(.16,.9,q.y),ff);
 vP=e*2.1;vC=vec4(c,al*Op);vec2 sp=cp+df;gl_Position=vec4(sp.x/Rs.x*2.-1.,1.-sp.y/Rs.y*2.,0.,1.);}`;
const FS = `precision mediump float;in vec4 vC;in vec2 vP;out vec4 O;void main(){float r=dot(vP,vP);if(r>4.4)discard;float a=min(1.,exp(-r*.9)*1.9)*vC.a;O=vec4(min(vC.rgb,1.)*a,a);}`;

const PHOTO = `precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D Ca,Za,Cb,Zb;uniform mat3 M0,Ma,Mb;uniform vec3 P0,Pa,Pb,Un,Pt,Kk;uniform vec2 Rs,Ce;uniform float Dp,Fo,Mx,Op,Got,Lod,Gn,As;uniform int N;out vec4 O;
${HOME}
float h1(vec3 p){p=fract(p*vec3(.1031,.1030,.0973)*7.);p+=dot(p,p.yxz+33.33);return fract((p.x+p.y)*p.z);}
const vec3 B0=vec3(-.32,-1.92,-.34),B1=vec3(5.12,4.49,3.);const float Ff=${HOUSE.f.toFixed(6)};
vec2 at(vec3 q){return .5+vec2(q.x*As,-q.z)/q.y*Ff;}
float deep(sampler2D Z,vec2 u){float c=textureLod(Z,u,0.).r*255.;return c<.5?99.:${HOUSE.far.toFixed(1)}-${HOUSE.deep.toFixed(1)}*(c-1.)/254.;}
// a place right beside the edge of something nearer has some of its colour in it: better take it from the other picture
float clean(sampler2D Z,vec3 q){vec2 u=at(q),e=1.6/vec2(textureSize(Z,0));float n=min(min(deep(Z,u+vec2(e.x,0)),deep(Z,u-vec2(e.x,0))),min(deep(Z,u+vec2(0,e.y)),deep(Z,u-vec2(0,e.y))));return n<q.y-.10?.03:1.;}
// walk along the ray until it is just behind something that this picture saw. x gets the place; gives back 1: found, or there is nothing; about 0: hidden from this picture
float find(sampler2D Z,mat3 M,vec3 K,vec3 v,float t0,float t1,out vec3 x){
 float dt=(t1-t0)/float(N),p=t0,hid=0.;x=P0+v*t1;
 for(int i=1;i<=N;i++){float t=t0+dt*float(i);vec3 q=M*(P0+v*t-K);float g=q.y-deep(Z,at(q));
  if(g>0.){if(g<dt*1.35+.05){float a=p,b=t;for(int j=0;j<5;j++){float c=.5*(a+b);vec3 s=M*(P0+v*c-K);float e=s.y-deep(Z,at(s));if(e>0.){b=c;g=e;}else a=c;}if(g<.07){x=P0+v*b;return clean(Z,M*(x-K));}}
   if(hid<.5)x=P0+v*t;hid=1.;}p=t;}
 return hid>.5?.003:1.;}
vec4 see(sampler2D C,mat3 M,vec3 K,vec3 x){vec4 c=textureLod(C,at(M*(x-K)),Lod);
 float k=mix(Kk.x,Kk.y,.33);bool wall=x.x<.03||x.x>4.77||x.y>4.14||x.y<-1.57;float r=h1(floor(x*22.));float show=smoothstep(.80+.1*r,.88+.12*r,home(k,x,wall,.5));
 vec3 m=abs(x-Un);float un=smoothstep(.45,.34,m.x)*smoothstep(.62,.50,m.y);
 c.rgb=mix(c.rgb,dot(c.rgb,vec3(.3,.6,.1))*vec3(.04,.23,.145)+c.a*vec3(.004,.03,.02),un);return c*show;} // the part nobody has looked at: only a green guess
void main(){vec2 p=vec2(gl_FragCoord.x,Rs.y-gl_FragCoord.y)/Dp;vec3 v=vec3((p.x-Ce.x)/Fo,1.,-(p.y-Ce.y)/Fo)*M0;v=normalize(v);
 vec3 iv=1./v,a=(B0-P0)*iv,b=(B1-P0)*iv,n=min(a,b),f=max(a,b);float t0=max(n.x,max(n.y,n.z)),t1=min(f.x,min(f.y,f.z));if(t0>=t1){O=vec4(0);return;}
 vec3 xa,xb;float wa=1.-Mx,wb=Mx;vec4 ca=vec4(0),cb=vec4(0);
 if(wa>.004){wa*=find(Za,Ma,Pa,v,t0,t1,xa);ca=see(Ca,Ma,Pa,xa);}else wa=0.;if(wb>.004){wb*=find(Zb,Mb,Pb,v,t0,t1,xb);cb=see(Cb,Mb,Pb,xb);}else wb=0.;
 vec4 c=(ca*wa+cb*wb)/(wa+wb);vec2 d=p-Pt.xy;float L=exp(-dot(d,d)/(Pt.z*Pt.z));c.rgb*=Gn+.24*L;O=c*Op*Got;}`;

export class RoomGL {
  constructor(canvas) {
    this.c = canvas; this.k = gl2(canvas, { alpha: true }); this.n = 0; this.w = 0; this.busy = false; this.spare = null; this.last = null; this.onorder = null;
    this.v = { yaw: 0, el: 0.5, d: 15, F: 800, cx: 0, cy: 0, k: [1, 1, 0], light: [0, 0, 1], gain: 0.7, op: 1, whole: true, photo: true, now: false };
    this.pics = new Map(); this.data = {}; this.got = 0; if (this.k) { this.pr = this.k.program(VS, FS); this.ph = this.k.program(FULL, PHOTO); }
  }
  get ok() { return !!this.k && !this.k.lost; }
  async load(weak) {
    const { g } = this.k; const beat = () => new Promise((f) => setTimeout(f, 30)); const b = await bitmap(file('house/dust.webp'), { raw: true });
    this.bh = b.height / 4; this.total = Math.floor(W * this.bh * (weak ? 0.55 : 1)); this.sz = weak ? 1.35 : 1; // they are in no order: a part of them is still the whole room
    await beat(); this.tex = this.k.texture(b, { linear: false }); await beat(); // one job per frame: the picture before this scene is still moving
    // read the numbers back from the texture: exact in every browser, no 2D canvas in between, and without making the GPU hurry
    const fb = g.createFramebuffer(); g.bindFramebuffer(g.FRAMEBUFFER, fb); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, this.tex, 0);
    const raw = new Uint8Array(b.width * b.height * 4); const pb = g.createBuffer(); g.bindBuffer(g.PIXEL_PACK_BUFFER, pb); g.bufferData(g.PIXEL_PACK_BUFFER, raw.length, g.STREAM_READ);
    g.readPixels(0, 0, b.width, b.height, g.RGBA, g.UNSIGNED_BYTE, 0); g.bindFramebuffer(g.FRAMEBUFFER, null); g.bindBuffer(g.PIXEL_PACK_BUFFER, null); const done = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0); g.flush();
    for (let i = 0; i < 60; i++) { await beat(); const r = g.clientWaitSync(done, 0, 0); if (r === g.ALREADY_SIGNALED || r === g.CONDITION_SATISFIED) break; }
    g.bindBuffer(g.PIXEL_PACK_BUFFER, pb); g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, raw); g.bindBuffer(g.PIXEL_PACK_BUFFER, null); g.deleteBuffer(pb); g.deleteSync(done); g.deleteFramebuffer(fb);
    this.vao = g.createVertexArray(); g.bindVertexArray(this.vao); this.buf = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, this.buf);
    g.bufferData(g.ARRAY_BUFFER, this.total * 4, g.DYNAMIC_DRAW); g.enableVertexAttribArray(0); g.vertexAttribIPointer(0, 1, g.UNSIGNED_INT, 0, 0); g.vertexAttribDivisor(0, 1); g.bindVertexArray(null);
    const init = { raw, W, n: this.total, band: W * this.bh * 4, lo: LO, hi: HI };
    const local = () => { this.wk = null; this.sorter = new Sorter(raw, W, this.total, LO, HI, W * this.bh * 4); this.out = new Uint32Array(this.total); };
    try {
      this.wk = new Worker(new URL('./room-sort.js', import.meta.url), { type: 'module' });
      await new Promise((ok, no) => { this.wk.onerror = no; this.wk.onmessage = ok; this.wk.postMessage(init); setTimeout(no, 6000); });
      this.wk.onmessage = ({ data }) => { this.order(new Uint32Array(data.buf), data.n); this.spare = data.buf; this.busy = false; this.onorder?.(); };
    } catch { this.wk?.terminate(); local(); }
    this.ready = true;
  }
  order(idx, n) { const { g } = this.k; g.bindBuffer(g.ARRAY_BUFFER, this.buf); g.bufferSubData(g.ARRAY_BUFFER, 0, idx, 0, n); this.n = n; }
  /** F: px a metre away is long (times 1/distance) once the room is built */
  resize(w, h, F) {
    this.w = w; this.h = h; this.r = fit(this.c, w, h, E.tier > 0 ? 1.5 : 1, E.tier > 1 ? 1.5 : 1); const set = E.tier < 1 || F * this.r < 1300 ? 's' : 'l';
    if (set !== this.set) { this.set = set; this.gen = (this.gen ?? 0) + 1; if (this.k) for (const i of [...this.pics.keys()]) this.drop(i); this.data = {}; }
  }
  blob(f) { return (this.data[f] ??= fetch(file(f)).then((r) => { if (!r.ok) throw Error(`${r.status} ${f}`); return r.blob(); }).catch((e) => { delete this.data[f]; throw e; })); }
  name(i) { return `house/${this.set}${String(i).padStart(2, '0')}`; }
  /** fetch the files (not yet unpacked) for these pictures, one after the other */
  async ahead(list) { const { gen } = this; for (const i of list) { if (gen !== this.gen) return; try { await Promise.all([this.blob(this.name(i) + '.webp'), this.blob(this.name(i) + '-z.webp')]); } catch { return; } } }
  drop(i) { const { g } = this.k; const o = this.pics.get(i); g.deleteTexture(o.C); g.deleteTexture(o.Z); this.pics.delete(i); }
  async pic(i) {
    const { gen } = this; const { g } = this.k; const n = this.name(i); const [c, z] = await Promise.all([this.blob(n + '.webp').then((b) => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'premultiply' })), this.blob(n + '-z.webp').then((b) => createImageBitmap(b, { colorSpaceConversion: 'none' }))]);
    if (gen !== this.gen || this.k.lost) return; const up = (b, a, f, min, mag) => { const t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t); g.texImage2D(g.TEXTURE_2D, 0, a, f, g.UNSIGNED_BYTE, b); if (min !== mag) g.generateMipmap(g.TEXTURE_2D); for (const [k, v] of [[g.TEXTURE_MIN_FILTER, min], [g.TEXTURE_MAG_FILTER, mag], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, v); b.close(); return t; };
    const [w, h] = [c.width, c.height]; g.pixelStorei(g.UNPACK_ALIGNMENT, 1); this.pics.set(i, { w, h, C: up(c, g.RGBA8, g.RGBA, g.LINEAR_MIPMAP_LINEAR, g.LINEAR), Z: up(z, g.R8, g.RED, g.NEAREST, g.NEAREST), yaw: HOUSE.from + i * HOUSE.step });
  }
  /** the pictures around this turn (degrees) go onto the graphics chip, the far ones leave it */
  near(yaw) {
    const { n, from, step } = HOUSE; const x = (((yaw - from) / step) % n + n) % n; const i = Math.floor(x); const f = x - i; this.way = yaw === this.y0 ? this.way ?? 1 : yaw > this.y0 ? 1 : -1; this.y0 = yaw; const at = (k) => (((i + k) % n) + n) % n;
    const want = f < 0.5 ? [i, at(1)] : [at(1), i]; want.push(at(this.way > 0 ? 2 : -1), at(this.way > 0 ? 3 : -2), at(this.way > 0 ? -1 : 2)); const keep = new Set(want);
    if (!this.busyP && !(this.lame > 5)) { const go = want.find((k) => !this.pics.has(k)); if (go !== undefined) { this.busyP = true; this.pic(go).catch((e) => { this.lame = (this.lame ?? 0) + 1; if (this.lame < 3) console.warn('room picture', e); }).finally(() => { this.busyP = false; this.onpic?.(); }); } }
    if (this.pics.size > 7) { let far = -1; let d = 0; for (const k of this.pics.keys()) { const o = Math.abs(((k - x + n * 1.5) % n) - n / 2); if (!keep.has(k) && o > d) { d = o; far = k; } } if (far >= 0) this.drop(far); }
    let a = null; let b = null; let da = n; let db = n; // the nearest one on each side
    for (const k of this.pics.keys()) { const l = (x - k + n) % n; const r = (k - x + n) % n; if (l < da) { da = l; a = k; } if (r < db) { db = r; b = k; } }
    if (a === null) return null; if (da + db > 6) { const k = da < db ? a : b; return { a: this.pics.get(k), b: this.pics.get(k), m: 0 }; } return { a: this.pics.get(a), b: this.pics.get(b), m: da + db > 0 ? da / (da + db) : 0 };
  }
  /** out of sight: nothing of it stays on the graphics chip but the discs */
  rest() { if (this.k) for (const i of [...this.pics.keys()]) this.drop(i); }
  cam() {
    const v = this.v; const c = Math.cos(v.el); const s = Math.sin(v.el); this.dir = [Math.sin(v.yaw) * c, Math.cos(v.yaw) * c, -s];
    this.P = MID.map((m, i) => m - this.dir[i] * v.d);
  }
  /** where a point of the room is drawn, px */
  project(X) {
    const v = this.v; const x = X[0] - this.P[0]; const y = X[1] - this.P[1]; const z = X[2] - this.P[2]; const c = Math.cos(v.yaw); const s = Math.sin(v.yaw); const e = Math.cos(v.el); const t = -Math.sin(v.el);
    const a = x * c - y * s; const b = x * s + y * c; const f = Math.max(0.05, b * e + z * t); return { x: v.cx + (a / f) * v.F, y: v.cy - ((-b * t + z * e) / f) * v.F, f };
  }
  sort() {
    const d = this.dir; const l = this.last; const far = !l || Math.abs(l[0] - d[0]) + Math.abs(l[1] - d[1]) + Math.abs(l[2] - d[2]) > 0.012 || l[3] !== this.v.whole; if (!far || this.busy) return;
    this.last = [...d, this.v.whole]; const m = { P: this.P, d, cull: this.v.whole, buf: this.spare };
    if (this.wk) { this.busy = true; this.spare = null; this.wk.postMessage(m, m.buf ? [m.buf] : []); } else this.order(this.out, this.sorter.run(m.P, d, m.cull, this.out));
  }
  draw() {
    if (!this.ok || !this.ready || !this.w) return false; this.sort(); const { g } = this.k; const v = this.v; let more = false;
    g.viewport(0, 0, this.c.width, this.c.height); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT); if (v.op <= 0) return false; g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    const two = v.photo ? this.near((v.yaw * 180) / Math.PI) : null; if (two && this.got < 1) { this.got = v.now ? 1 : Math.min(1, this.got + E.dt * 2.2); more = true; } if (!two && v.photo) this.got = 0;
    if (two && this.got > 0) {
      const { p, u } = this.ph; g.useProgram(p); const { a, b, m } = two; const tex = (n, t, o) => { g.activeTexture(g.TEXTURE0 + n); g.bindTexture(g.TEXTURE_2D, t); g.uniform1i(o, n); }; tex(0, a.C, u.Ca); tex(1, a.Z, u.Za); tex(2, b.C, u.Cb); tex(3, b.Z, u.Zb);
      // world to eye: to the right, forward, up
      const eye = (yaw, el) => { const [c, s, e, t] = [Math.cos(yaw), Math.sin(yaw), Math.cos(el), Math.sin(el)]; return [c, s * e, s * t, -s, c * e, c * t, 0, -t, e]; }; const R = Math.PI / 180; const el = HOUSE.el * R;
      const from = (yaw) => { const y = yaw * R; return MID.map((q, i) => q - [Math.sin(y) * Math.cos(el), Math.cos(y) * Math.cos(el), -Math.sin(el)][i] * HOUSE.d); };
      g.uniformMatrix3fv(u.M0, false, eye(v.yaw, v.el)); g.uniformMatrix3fv(u.Ma, false, eye(a.yaw * R, el)); g.uniformMatrix3fv(u.Mb, false, eye(b.yaw * R, el)); g.uniform3fv(u.P0, this.P); g.uniform3fv(u.Pa, from(a.yaw)); g.uniform3fv(u.Pb, from(b.yaw));
      g.uniform3f(u.Un, ...UN); g.uniform3f(u.Pt, ...v.light); g.uniform3f(u.Kk, ...v.k); g.uniform2f(u.Rs, this.c.width, this.c.height); g.uniform2f(u.Ce, v.cx, v.cy); g.uniform1f(u.Dp, this.r); g.uniform1f(u.Fo, v.F); g.uniform1f(u.Mx, m); g.uniform1f(u.Op, v.op); g.uniform1f(u.Got, this.got); g.uniform1f(u.Gn, v.gain); g.uniform1f(u.As, a.h / a.w);
      g.uniform1f(u.Lod, Math.max(0, Math.log2((a.h * HOUSE.f * v.d) / (HOUSE.d * v.F * this.r)) - 0.25)); g.uniform1i(u.N, [14, 22, 30][E.tier] ?? 30); this.k.full();
    }
    if (!this.n) { g.disable(g.BLEND); return more; } const { p, u } = this.pr;
    g.useProgram(p); g.bindVertexArray(this.vao); g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, this.tex); g.uniform1i(u.D, 0); g.uniform1i(u.Bh, this.bh);
    g.uniform3f(u.Lo, ...LO); g.uniform3f(u.Hi, ...HI); g.uniform3f(u.P0, ...this.P); g.uniform3f(u.Mid, ...MID); g.uniform3f(u.Kk, ...v.k); g.uniform3f(u.Pt, ...v.light); g.uniform3f(u.Un, ...UN); g.uniform1f(u.Got, this.got);
    g.uniform2f(u.Yp, v.yaw, -v.el); g.uniform2f(u.Rs, this.w, this.h); g.uniform2f(u.Ce, v.cx, v.cy); g.uniform1f(u.Fo, v.F); g.uniform1f(u.T, E.t % 1000); g.uniform1f(u.Sz, this.sz); g.uniform1f(u.Gn, v.gain); g.uniform1f(u.Op, v.op);
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, this.n); g.disable(g.BLEND); g.bindVertexArray(null); return more;
  }
}
