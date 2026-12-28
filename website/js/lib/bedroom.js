// The sample bedroom, seen from anywhere along the walk to the clock: at night, by moonlight, with a torch.
// The pictures are photographs-to-be from eight known places (see work/room/SPEC.md): "lit" is the room in even light, "moon" the same
// view at night, and "map" says how far away everything is and what shines by itself. Every pixel is sent out as a ray, finds the place
// that a picture saw there, and takes its colour from the two nearest pictures. So everything lines up between them, the leaves too.
import { gl2, fit, FULL, lerp, clamp, E } from '../engine.js';
import { WALK, SPAN, file } from './room-files.js';

export const WP = [[2.55, 0.35, 1.5], [2.2, 0.55, 1.49], [1.8, 0.95, 1.46], [1.5, 1.45, 1.42], [1.38, 2.0, 1.35], [1.32, 2.5, 1.25], [1.3, 2.92, 1.1], [1.3, 3.28, 0.94]];
export const LENS = [1.304, 3.7965, 0.556]; // the lens in the alarm clock
const PHOTO = { x: 541, y: 1070, w: 1080, h: 1920, digits: 308, at: [[422, 907], [717.5, 966], [409.5, 1023]] }; // the clock photo: where its lens is, how wide its digits are, and three corners: the 0 top left, the 7 top right, the 0 bottom left
const MACRO = { x: 323, y: 452, w: 1080, h: 1350 };
const DIGITS = 0.258; const TOP = [[1.18, 3.797, 0.649], [1.4285, 3.797, 0.649], [1.1715, 3.797, 0.569]]; // width of the digits in the room, metres, and the same three corners
const D2R = Math.PI / 180;

const HEAD = `precision highp float;precision highp int;precision highp sampler2D;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
uniform vec2 Rs;uniform float Dp,T,Vh;out vec4 O;
vec2 css(){return vec2(gl_FragCoord.x,Rs.y-gl_FragCoord.y)/Dp;}
`;
const ROOM = HEAD + `
uniform sampler2D La,Ma,Da,Lb,Mb,Db;uniform vec4 Ra,Rb,Ua,Ub;uniform vec3 P,Pa,Pb,To;uniform vec2 C,Yp;uniform float F,Mx,Ti,Tr,Am,Sb,Em,Ga;uniform int N;
const vec3 R0=vec3(0,-1.6,0),R1=vec3(4.8,4.17,2.7);
const vec3 L[8]=vec3[8](vec3(1.07,3.685,.14),vec3(1.152,3.797,.519),vec3(1.68,1.96,0),vec3(1.63,4.014,0),vec3(3.61,3.69,.14),vec3(0,1.26,.05),vec3(1.78,3.64,.65),vec3(4.2,-.19,0));
const vec3 H[8]=vec3[8](vec3(1.59,4.17,.519),vec3(1.448,3.905,.677),vec3(3.53,4.17,.65),vec3(3.57,4.17,1.13),vec3(4.125,4.17,.522),vec3(.516,2.94,.5),vec3(3.42,4.014,.79),vec3(4.8,.9,2.19));
float hit(vec3 o,vec3 v,out float wall){vec3 iv=1./v;vec3 a=(R0-o)*iv,b=(R1-o)*iv;vec3 m=max(a,b);float t=min(m.x,min(m.y,m.z));wall=t*1.03;
 for(int i=0;i<8;i++){vec3 c=(L[i]-o)*iv,d=(H[i]-o)*iv;vec3 n=min(c,d),x=max(c,d);float s=max(n.x,max(n.y,n.z)),e=min(x.x,min(x.y,x.z));if(s>.02&&s<e&&s<t)t=s;}return t;}
// r: the part of the globe a picture shows: left, width, top, height
vec2 at(vec4 r,vec3 w){return vec2((atan(w.x,w.y)-r.x)/r.y,(r.z-atan(w.z,length(w.xy)))/r.w);}
float far(sampler2D D,vec2 u){float c=textureLod(D,u,0.).r;return c>.997?40.:.3*exp(c*3.4012);} // the last step means: outside, behind the glass
// a place right beside the edge of something nearer has some of its colour in it. Better take it from the other picture (z small),
// and if the eye has moved sideways, so that the two have come apart, from a finger's breadth further away (xy, radians)
vec3 edge(sampler2D D,vec4 r,vec3 K,vec3 w){vec2 u=at(r,w),p=1./vec2(textureSize(D,0)),o=vec2(0);float l=length(w),m=l*.94,n=99.;
 for(int i=0;i<(N>4?2:1);i++){float q=N>4?1.+1.1*float(i):1.4;vec2 e=p*q;float a=far(D,u+vec2(e.x,0)),b=far(D,u-vec2(e.x,0)),c=far(D,u+vec2(0,e.y)),d=far(D,u-vec2(0,e.y));n=min(n,min(min(a,b),min(c,d)));
  vec2 h=vec2(step(b,m)-step(a,m),step(d,m)-step(c,m))*(N>4?3.1-q:2.2);o=mix(o,h,vec2(equal(o,vec2(0))));}
 if(n>m)return vec3(0,0,1);return vec3(o*p*r.yw*smoothstep(.3,1.5,length(P-K)*917.*(1./n-1./l)),.04);}
// where along the ray is the thing that this picture saw there? t comes in as the simple model's answer, exact for walls and floor;
// the map of distances corrects it for everything else. Gives back how well it fits: low where something stands in the way. o: see edge
float seek(sampler2D D,vec4 r,vec3 K,vec3 v,float wall,inout float t,out vec2 o){o=vec2(0);if(N==0)return 1.;float e,be=9.,bt=t,fd=0.,ft=t;
 for(int i=0;i<=N;i++){vec3 w=P+v*t-K;float l=length(w),d=far(D,at(r,w));e=abs(d-l)/l;if(e<be){be=e;bt=t;}if(i==0&&e<.011)break;if(d>fd*1.02){fd=d;ft=t;}if(i<N)t=clamp(t+(d-l),.15,d>30.?44.:wall);}
 if(be>.04)bt=ft; // hidden from this picture: then the farthest thing that came up on the way, which is what lies behind
 t=bt;vec3 c=edge(D,r,K,P+v*t-K);o=c.xy;return exp(-be*be*900.)*c.z+.002;}
void main(){vec2 q=css();vec3 v=normalize(vec3((q.x-C.x)/F,1.,(C.y-q.y)/F));
 float a=cos(Yp.y),b=sin(Yp.y);v=vec3(v.x,v.y*a-v.z*b,v.y*b+v.z*a);a=cos(Yp.x);b=sin(Yp.x);v=vec3(v.x*a+v.y*b,v.y*a-v.x*b,v.z);
 vec2 oa,ob;float wall,t=hit(P,v,wall),ta=t,tb=t,ka=1.-Mx,kb=Mx;if(ka>.004)ka*=seek(Da,Ua,Pa,v,wall,ta,oa);else ka=0.;if(kb>.004)kb*=seek(Db,Ub,Pb,v,wall,tb,ob);else kb=0.;float s=ka+kb;ka/=s;kb/=s;t=ta*ka+tb*kb;
 vec3 day=vec3(0),moon=vec3(0);float me=0.;vec2 u,g;
 if(ka>.002){vec3 w=P+v*ta-Pa;u=at(Ra,w)+oa/Ra.yw;g=smoothstep(vec2(0),vec2(.03),u)*smoothstep(vec2(1),vec2(.97),u);day+=ka*g.x*g.y*texture(La,u).rgb;moon+=ka*g.x*g.y*texture(Ma,u).rgb;me+=ka*textureLod(Da,at(Ua,w)+oa/Ua.yw,0.).g;}
 if(kb>.002){vec3 w=P+v*tb-Pb;u=at(Rb,w)+ob/Rb.yw;g=smoothstep(vec2(0),vec2(.03),u)*smoothstep(vec2(1),vec2(.97),u);day+=kb*g.x*g.y*texture(Lb,u).rgb;moon+=kb*g.x*g.y*texture(Mb,u).rgb;me+=kb*textureLod(Db,at(Ub,w)+ob/Ub.yw,0.).g;}
 // light adds up: the moon's, and the torch's on everything that doesn't shine by itself
 float an=acos(clamp(dot(v,To),-1.,1.));float k=smoothstep(Tr,Tr*.3,an);k=k*k*(.62+.38*k)+.028*exp(-an*an/(Tr*Tr*2.8));
 float near=clamp(pow(2.7/max(t,.5),.7),.6,1.25);me=smoothstep(.08,.5,me);
 vec3 o=moon*moon*mix(Am,Em*1.7,me)+day*day*vec3(1.05,1.,.93)*(2.3*k*Ti*Ga*near)*(1.-me);
 o=sqrt(o*(1.+.12*o)/(1.+.55*o));
 o*=1.-Sb*smoothstep(.36,.98,q.y/Vh);o*=1.-.5*smoothstep(130.,24.,q.y);
 o+=(h1(q+fract(T)*61.)-.5)*.014;O=vec4(o,1.);}`;
// Where one thing ends in front of another, the room is decided pixel by pixel: the outline comes in little steps. This finds such steps and
// takes every pixel on them a little from the other side (after FXAA 3.11 by Timothy Lottes). Everything without a hard step stays as it is.
const CALM = HEAD + `
uniform sampler2D A;
float lu(vec2 p){return dot(textureLod(A,p,0.).rgb,vec3(.299,.587,.114));}
void main(){vec2 e=1./Rs,p=gl_FragCoord.xy*e;vec3 c=textureLod(A,p,0.).rgb;O=vec4(c,1.);
 float M=dot(c,vec3(.299,.587,.114)),n=lu(p+vec2(0,-e.y)),s=lu(p+vec2(0,e.y)),r=lu(p+vec2(e.x,0)),l=lu(p-vec2(e.x,0));
 float hi=max(M,max(max(n,s),max(l,r))),ra=hi-min(M,min(min(n,s),min(l,r)));if(ra<max(.035,hi*.08))return;
 float nl=lu(p-e),nr=lu(p+vec2(e.x,-e.y)),sl=lu(p+vec2(-e.x,e.y)),sr=lu(p+e);
 bool h=abs(nl+sl-2.*l)+2.*abs(n+s-2.*M)+abs(nr+sr-2.*r)>=abs(nl+nr-2.*n)+2.*abs(l+r-2.*M)+abs(sl+sr-2.*s);
 float a=h?n:l,b=h?s:r,ga=abs(a-M),gb=abs(b-M),si=ga>=gb?-1.:1.,la=.5*((ga>=gb?a:b)+M),g=.25*max(ga,gb);
 vec2 st=h?vec2(0,si*e.y):vec2(si*e.x,0),al=h?vec2(e.x,0):vec2(0,e.y),q=p+st*.5;float d1=0.,d2=0.,e1=0.,e2=0.;bool r1=false,r2=false;
 for(int i=0;i<8;i++){float w=i<4?1.:i<5?1.5:i<7?2.:4.;if(!r1){d1+=w;e1=lu(q-al*d1)-la;r1=abs(e1)>=g;}if(!r2){d2+=w;e2=lu(q+al*d2)-la;r2=abs(e2)>=g;}if(r1&&r2)break;}
 float o=((d1<d2?e1:e2)<0.)!=(M<la)?.5-min(d1,d2)/(d1+d2):0.;float k=clamp(abs((2.*(n+s+l+r)+nl+nr+sl+sr)/12.-M)/ra,0.,1.);k=k*k*(3.-2.*k);
 O=vec4(textureLod(A,p+st*max(o,k*k*.6),0.).rgb,1.);}`;
const SHOT = HEAD + `
uniform sampler2D A;uniform mat2 Sc;uniform vec2 Sz,Ce,At;uniform float Al,Lt,Tr,Dg,Sb,Gn;
void main(){vec2 q=css();vec2 p=Ce+Sc*(q-At);vec2 u=p/Sz;vec3 c=textureLod(A,clamp(u,0.,1.),0.).rgb;
 vec2 e=min(p,Sz-p);float ed=smoothstep(0.,130.,min(e.x,e.y));float r=length(q-At);
 float k=smoothstep(Tr,Tr*.30,r);float l=dot(c,vec3(.3,.59,.11));
 // torch off: only the digits are left. The lens under them goes dark, because it has no light of its own
 float d=Dg*smoothstep(.45,.8,l)*step(395.,p.x)*step(p.x,730.)*step(895.,p.y)*step(p.y,1100.)*smoothstep(17.,27.,length(p-Ce));
 vec3 o=c*Gn*k*Lt*ed+c*d*(1.-Lt);o=max(o,c*d);
 o*=1.-Sb*smoothstep(.36,.98,q.y/Vh);o+=(h1(q+fract(T)*61.)-.5)*.016;O=vec4(o,1.)*Al;}`;
const OVER = HEAD + `
uniform vec2 G,Rc,Mc;uniform vec4 Gl,Mk;uniform vec3 Kr,Km;uniform float Ir;
const vec2 N=vec2(.9055,.4243),K=vec2(.4243,-.9055);
float half_(vec2 p,float s){float d=max(length(p-50.)-50.,10.-length(p-vec2(48,50)));return max(d,s>0.?dot(p-vec2(77.4,-14.5),N):-dot(p-vec2(82.,-12.3),N));}
void main(){vec2 q=css();vec4 o=vec4(0);
 if(Rc.y>.001){float r=length(q-G);float a=smoothstep(1.,0.,abs(r-Rc.x)-1.5)+.35*smoothstep(1.,0.,abs(r-Rc.x*Gl.z)-.5);a=min(a,1.)*Rc.y;o=vec4(Kr*a,a);}
 if(Gl.x>.001){vec2 d=(q-G)/Gl.y;float r=length(d);float s=exp(-r*r/7.)*1.5+exp(-r/8.)*.42+exp(-abs(d.y)*1.1)*exp(-abs(d.x)/22.)*.55+exp(-abs(d.x)*1.3)*exp(-abs(d.y)/12.)*.3;o.rgb+=vec3(.97,1.,.98)*s*Gl.x;}
 if(Mk.x>.5){float z=100./Mk.x;vec2 p=q-Mc;float c=cos(-Mk.y),s=sin(-Mk.y);p=vec2(p.x*c-p.y*s,p.x*s+p.y*c)*z+vec2(48.,50.);
  float d=min(half_(p-K*Mk.z,1.),half_(p+K*Mk.z,-1.))/z;float a=smoothstep(.6,-.6,d);
  if(Ir>0.)a=max(a,smoothstep(.7,-.7,length(q-Mc)-Ir));o=mix(o,vec4(Km,1.),a);}
 O=o;}`;

export class Bedroom {
  constructor(host) {
    this.host = host; this.c = document.createElement('canvas'); host.append(this.c); this.k = gl2(this.c); this.shots = {}; this.wait = {}; this.data = {};
    this.fresh = false; this.quick = []; this.sharp = new Map(); this.set = ''; this.gen = 0; // pictures: small ones of all eight places, sharp ones only of those around you
    this.v = { w: 0, ax: 0.5, ay: 0.5, fov: 60, sx: 0, sz: 0, tx: 0, ty: 0, ti: 1, tr: 17, am: 0.5, sb: 0.6, glint: 0, gz: 1, ring: 0, ringR: 60, ringO: 1.2, photo: 0, macro: 0, ps: 1, ms: 1, lit: 1, em: 1, gain: 1, mark: 0, markTurn: 0, markOpen: 0, iris: 0 };
    if (this.k) { this.room = this.k.program(FULL, ROOM); this.shot = this.k.program(FULL, SHOT); this.over = this.k.program(FULL, OVER); this.calm = this.k.program(FULL, CALM); }
  }
  get ok() { return !!this.k && !this.k.lost; }
  /** the file, kept as it came (small). What is unpacked from it lives on the graphics chip only as long as it is needed */
  blob(f) { return (this.data[f] ??= fetch(file(f)).then((r) => { if (!r.ok) throw Error(`${r.status} ${f}`); return r.blob(); }).catch((e) => { delete this.data[f]; throw e; })); }
  async tex(f, two = false) {
    const b = await createImageBitmap(await this.blob(f), { colorSpaceConversion: 'none' }); const { g } = this.k; const t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t);
    if (two) g.texImage2D(g.TEXTURE_2D, 0, g.RG8, g.RG, g.UNSIGNED_BYTE, b); else g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, g.RGBA, g.UNSIGNED_BYTE, b);
    for (const [n, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, n, v);
    const size = { w: b.width, h: b.height }; b.close(); this.fresh = true; E.wake(); return Object.assign(t, size);
  }
  /** picture i of the walk, small, with its map ('photo' and 'macro' too); resolves when it can be drawn */
  want(i) {
    if (!this.ok) return Promise.reject(Error('no WebGL2'));
    return (this.wait[i] ??= (i === 'photo' || i === 'macro' ? this.tex(`photos/${i === 'photo' ? 'alarm-clock' : 'lens-close-up'}.webp`).then((t) => { Object.assign(i === 'photo' ? PHOTO : MACRO, { w: t.w, h: t.h }); this.shots[i] = t; })
      : Promise.all([this.tex(`walk/q${i}-lit.webp`), this.tex(`walk/q${i}-moon.webp`), this.tex(`walk/${i}-map.webp`, true)]).then(([L, M, D]) => { this.quick[i] = { L, M, D }; })).catch((e) => { delete this.wait[i]; throw e; }));
  }
  /** fetch the sharp files of place i, so that they are there when you walk up */
  ahead(i) { return Promise.all(['lit', 'moon'].map((n) => this.blob(`walk/${this.set}${i}-${n}.webp`))); }
  /** sharp pictures for these places, first the most needed; the others leave the graphics chip */
  near(list) {
    if (this.busy || !this.set) return; const { g } = this.k;
    for (const [i, s] of this.sharp) if (!list.includes(i)) { g.deleteTexture(s.L); g.deleteTexture(s.M); this.sharp.delete(i); }
    const i = list.find((n) => !this.sharp.has(n) && this.quick[n]); if (i === undefined) return; const { gen, set } = this; this.busy = true;
    (async () => { const L = await this.tex(`walk/${set}${i}-lit.webp`); const M = await this.tex(`walk/${set}${i}-moon.webp`); if (gen !== this.gen) { g.deleteTexture(L); g.deleteTexture(M); } else this.sharp.set(i, { L, M, set }); })()
      .catch((e) => { this.lame = (this.lame ?? 0) + 1; if (this.lame < 4) console.warn('room picture', e); }).finally(() => { this.busy = false; if (!(this.lame > 3)) E.wake(); });
  }
  /** a canvas-sized picture beside the screen, for the room before its outlines are smoothed. Weak devices do without */
  side(W, H) {
    const { g } = this.k; if (E.tier < 1) { this.unside(); return null; }
    if (this.sd?.w === W && this.sd.h === H) return this.sd; this.unside(); const t = g.createTexture(); g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, t); g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA8, W, H);
    for (const [n, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, n, v);
    const f = g.createFramebuffer(); g.bindFramebuffer(g.FRAMEBUFFER, f); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, t, 0); g.bindFramebuffer(g.FRAMEBUFFER, null); return (this.sd = { t, f, w: W, h: H });
  }
  unside() { if (this.sd) { this.k.g.deleteFramebuffer(this.sd.f); this.k.g.deleteTexture(this.sd.t); this.sd = null; } }
  /** the walk is over: only the start stays on the graphics chip. The files are kept, want() unpacks them again */
  free() { if (!this.ok) return; this.rest(); this.unside(); const { g } = this.k; for (let i = 1; i < 8; i++) { const q = this.quick[i]; if (!q) continue; for (const t of [q.L, q.M, q.D]) g.deleteTexture(t); delete this.quick[i]; delete this.wait[i]; } }
  /** out of sight or another size: only the small pictures stay */
  rest() { this.gen++; for (const s of this.sharp.values()) { this.k.g.deleteTexture(s.L); this.k.g.deleteTexture(s.M); } this.sharp.clear(); }
  resize(w, h, vh) {
    this.w = w; this.h = h; this.vh = vh; this.d = fit(this.c, w, h, E.tier > 1 ? 1.6 : E.tier ? 1.5 : 1, E.tier > 1 ? 1.4 : 1);
    const set = w / vh <= 0.9 ? 's' : E.tier < 1 || w * this.d < 1000 ? 'm' : 'l'; if (set !== this.set) { if (this.k) this.rest(); this.set = set; }
  }
  /** place on the walk, w = 0..7; beyond 7 it goes on towards the lens */
  at(w) {
    if (w >= 7) return WP[7].map((a, i) => lerp(a, LENS[i], w - 7));
    const i = Math.floor(w); const f = w - i; const g = (n) => WP[clamp(n, 0, 7)]; const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    return b.map((_, n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * f + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * f * f + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * f ** 3));
  }
  /** work out the camera so that the lens lands on (ax, ay) of the visible screen, exactly */
  aim() {
    const v = this.v; const P = this.at(v.w); this.F = this.vh / 2 / Math.tan((v.fov * Math.PI) / 360);
    const [x, y, z] = LENS.map((k, i) => k - P[i]); const lon = Math.atan2(x, y); const lat = Math.atan2(z, Math.hypot(x, y));
    const a = ((v.ax - 0.5) * this.w) / this.F; const b = ((0.5 - v.ay) * this.vh) / this.F; const n = Math.sqrt(1 + a * a + b * b);
    this.pt = Math.asin(clamp((n * Math.sin(lat)) / Math.sqrt(1 + b * b), -1, 1)) - Math.atan(b);
    this.yw = lon - Math.atan2(a, Math.cos(this.pt) - b * Math.sin(this.pt));
    // a small side step moves the eye but not the view: near things slide past far ones
    this.P = [P[0] + v.sx * Math.cos(this.yw), P[1] - v.sx * Math.sin(this.yw), P[2] + v.sz]; this.dist = Math.hypot(x, y, z);
  }
  /** window position (px) of a point in the room */
  project(X) {
    const d = X.map((k, i) => k - this.P[i]); const c = Math.cos(this.yw); const s = Math.sin(this.yw); const x = d[0] * c - d[1] * s; const y = d[0] * s + d[1] * c;
    const cp = Math.cos(this.pt); const sp = Math.sin(this.pt); const f = y * cp + d[2] * sp; const up = -y * sp + d[2] * cp;
    return { x: this.w / 2 + (x / f) * this.F, y: this.vh / 2 - (up / f) * this.F, f };
  }
  ray(x, y) {
    let v = [(x - this.w / 2) / this.F, 1, (this.vh / 2 - y) / this.F]; const n = Math.hypot(...v); v = v.map((k) => k / n);
    let a = Math.cos(this.pt); let b = Math.sin(this.pt); v = [v[0], v[1] * a - v[2] * b, v[1] * b + v[2] * a]; a = Math.cos(this.yw); b = Math.sin(this.yw);
    return [v[0] * a + v[1] * b, v[1] * a - v[0] * b, v[2]];
  }
  /** scale (px per picture pixel) at which the clock photo's digits are as wide as the ones in the room now */
  matchScale() { return (this.F * DIGITS) / this.dist / PHOTO.digits; }
  draw() {
    if (!this.ok || !this.quick.some(Boolean) || !this.w) return false;
    const { g } = this.k; const v = this.v; const W = this.c.width; const H = this.c.height; const T = (E.t * 24 | 0) / 24;
    const common = (u) => { g.uniform2f(u.Rs, W, H); g.uniform1f(u.Dp, this.d); g.uniform1f(u.T, T); g.uniform1f(u.Vh, this.vh); };
    const bind = (n, t, u) => { g.activeTexture(g.TEXTURE0 + n); g.bindTexture(g.TEXTURE_2D, t); g.uniform1i(u, n); };
    this.fresh = false; g.viewport(0, 0, W, H); g.disable(g.BLEND);
    const L = (this.lens = this.project(LENS));
    if (v.photo < 1) {
      const side = this.side(W, H); g.bindFramebuffer(g.FRAMEBUFFER, side?.f ?? null);
      const { p, u } = this.room; g.useProgram(p); common(u);
      const w = clamp(v.w, 0, 7); const a0 = Math.min(6, Math.floor(w)); if (Math.abs(w - (this.w0 ?? w)) > 0.002) this.way = w < this.w0 ? -1 : 1; if (this.w0 === undefined || Math.abs(w - this.w0) > 0.002) this.w0 = w; const way = this.way ?? 1; const f = w - a0; let m = clamp((f - 0.2) / 0.6); m = m * m * (3 - 2 * m);
      // sharp ones: the two around you, and the next one on your way
      const list = m < 0.02 && f < 0.05 ? [a0] : f < 0.5 ? [a0, a0 + 1] : [a0 + 1, a0]; if (f > 0.05 || way < 0) { const n = way > 0 ? a0 + 2 : a0 - 1; if (n >= 0 && n < 8) list.push(n); } if (list.length === 1 && this.moving) list.push(1); this.near(list);
      const has = (n) => { for (let j = 0; j < 8; j++) { if (this.quick[n - j]) return n - j; if (this.quick[n + j]) return n + j; } return 0; };
      let a = has(a0); let b = has(a0 + 1); if (m <= 0) b = a; if (m >= 1) a = b;
      const put = (n, i, x) => { const q = this.quick[i]; const s = this.sharp.get(i); const r = (o) => [o[0] * D2R, (o[1] - o[0]) * D2R, o[2] * D2R, (o[2] - o[3]) * D2R]; bind(n, (s ?? q).L, u['L' + x]); bind(n + 1, (s ?? q).M, u['M' + x]); bind(n + 2, q.D, u['D' + x]); g.uniform4f(u['R' + x], ...r(s ? WALK[s.set][i] : SPAN[i])); g.uniform4f(u['U' + x], ...r(SPAN[i])); g.uniform3fv(u['P' + x], WP[i]); };
      put(0, a, 'a'); put(3, b, 'b'); if (a === b) m = 0;
      g.uniform3fv(u.P, this.P); g.uniform3fv(u.To, this.ray(v.tx, v.ty)); g.uniform2f(u.C, this.w / 2, this.vh / 2); g.uniform2f(u.Yp, this.yw, this.pt); g.uniform1i(u.N, [0, 4, 6][E.tier] ?? 6);
      g.uniform1f(u.F, this.F); g.uniform1f(u.Mx, m); g.uniform1f(u.Ti, v.ti); g.uniform1f(u.Tr, (v.tr * Math.PI) / 180); g.uniform1f(u.Am, v.am); g.uniform1f(u.Sb, v.sb); g.uniform1f(u.Em, v.em); g.uniform1f(u.Ga, v.gain);
      this.k.full();
      if (side) { g.bindFramebuffer(g.FRAMEBUFFER, null); const { p: q, u: o } = this.calm; g.useProgram(q); common(o); bind(0, side.t, o.A); this.k.full(); }
    }
    g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    const shot = (t, S, m, al, digits, gain) => {
      if (al <= 0 || !t) return; const { p, u } = this.shot; g.useProgram(p); common(u); bind(0, t, u.A);
      g.uniform2f(u.Sz, S.w, S.h); g.uniform2f(u.Ce, S.x, S.y); g.uniform2f(u.At, S === PHOTO ? c.x : L.x, S === PHOTO ? c.y : L.y); g.uniformMatrix2fv(u.Sc, false, m); g.uniform1f(u.Al, al); g.uniform1f(u.Lt, v.lit); g.uniform1f(u.Dg, digits); g.uniform1f(u.Sb, v.sb * 0.8); g.uniform1f(u.Gn, gain);
      g.uniform1f(u.Tr, Math.max(this.vh * 0.72, this.w * 0.5)); this.k.full();
    };
    // the photo was taken from a little to the side. While it takes over it leans the way the clock in the room stands: digits on digits
    const same = (s) => [1 / s, 0, 0, 1 / s]; let m = same(v.ps); const turn = v.turn ?? 1;
    let c = L;
    if (turn < 1 && v.photo > 0) {
      const [p, q, r] = TOP.map((X) => this.project(X)); const [a, b, d] = PHOTO.at; const ux = b[0] - a[0], uy = b[1] - a[1], wx = d[0] - a[0], wy = d[1] - a[1], n = ux * wy - wx * uy;
      const f = [((q.x - p.x) * wy - (r.x - p.x) * uy) / n, ((r.x - p.x) * ux - (q.x - p.x) * wx) / n, ((q.y - p.y) * wy - (r.y - p.y) * uy) / n, ((r.y - p.y) * ux - (q.y - p.y) * wx) / n];
      const lx = PHOTO.x - a[0], ly = PHOTO.y - a[1]; c = { x: lerp(p.x + f[0] * lx + f[1] * ly, L.x, turn), y: lerp(p.y + f[2] * lx + f[3] * ly, L.y, turn) }; // its lens sits a finger further left than ours: it slides over
      const k = f.map((y, i) => lerp(y, i % 3 ? 0 : v.ps, turn)); const e = k[0] * k[3] - k[1] * k[2]; m = [k[3] / e, -k[2] / e, -k[1] / e, k[0] / e];
    }
    shot(this.shots.photo, PHOTO, m, v.photo, 1, 1.35); shot(this.shots.macro, MACRO, same(v.ms), v.macro, 0, 1.7);
    if (v.glint > 0.001 || v.ring > 0.001 || v.mark > 0.5) {
      const { p, u } = this.over; g.useProgram(p); common(u);
      g.uniform2f(u.G, L.x, L.y); g.uniform2f(u.Rc, v.ringR, v.ring); g.uniform4f(u.Gl, v.glint, v.gz, v.ringO, 0); g.uniform3f(u.Kr, 1, 0.42, 0.278); g.uniform3f(u.Km, 46 / 255, 229 / 255, 146 / 255);
      g.uniform4f(u.Mk, v.mark, (v.markTurn * Math.PI) / 180, v.markOpen * 24, 0); g.uniform2f(u.Mc, L.x, L.y); g.uniform1f(u.Ir, v.iris); this.k.full();
    }
    return true;
  }
}
