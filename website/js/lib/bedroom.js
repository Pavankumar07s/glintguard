// The sample bedroom, seen from anywhere along the walk to the clock, in the dark, with a torch.
// The pictures are 360° views from eight known places (metres, from the handoff). Every pixel is sent out as a ray, meets a
// simple box model of the room, and is looked up in the two nearest pictures. So walls, bed and clock line up between them.
import { gl2, bitmap, fit, FULL, lerp, clamp, E } from '../engine.js';

export const WP = [[2.55, 0.35, 1.5], [2.2, 0.55, 1.49], [1.8, 0.95, 1.46], [1.5, 1.45, 1.42], [1.38, 2.0, 1.35], [1.32, 2.5, 1.25], [1.3, 2.92, 1.1], [1.3, 3.28, 0.94]];
export const LENS = [1.304, 3.7965, 0.556]; // the lens in the alarm clock
const PHOTO = { x: 541, y: 1070, w: 1080, h: 1920, digits: 308 }; // the clock photo: where its lens is, how wide its digits are
const MACRO = { x: 323, y: 452, w: 1080, h: 1350 };
const DIGITS = 0.258; // width of the digits, metres
const url = (f) => new URL(`../../assets/${f}`, import.meta.url).href;

const HEAD = `precision highp float;precision highp int;precision highp sampler2D;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
uniform vec2 Rs;uniform float Dp,T,Vh;out vec4 O;
vec2 css(){return vec2(gl_FragCoord.x,Rs.y-gl_FragCoord.y)/Dp;}
`;
const ROOM = HEAD + `
uniform sampler2D A,B;uniform vec3 P,Pa,Pb,To;uniform vec2 C,Yp;uniform float F,Mx,Ti,Tr,Am,Sb,Q,Em,Ga;
const float PI=3.14159265;
const vec3 R0=vec3(0,-1.6,0),R1=vec3(4.8,4.17,2.7);
const vec3 L[8]=vec3[8](vec3(1.07,3.685,.14),vec3(1.152,3.797,.519),vec3(1.68,1.96,0),vec3(1.63,4.014,0),vec3(3.61,3.69,.14),vec3(0,1.26,.05),vec3(1.78,3.64,.65),vec3(4.2,-.19,0));
const vec3 H[8]=vec3[8](vec3(1.59,4.17,.519),vec3(1.448,3.905,.677),vec3(3.53,4.17,.65),vec3(3.57,4.17,1.13),vec3(4.125,4.17,.522),vec3(.516,2.94,.5),vec3(3.42,4.014,.79),vec3(4.8,.9,2.19));
float hit(vec3 o,vec3 v,out int id){vec3 iv=1./v;vec3 a=(R0-o)*iv,b=(R1-o)*iv;vec3 m=max(a,b);float t=min(m.x,min(m.y,m.z));id=-1;
 for(int i=0;i<8;i++){vec3 c=(L[i]-o)*iv,d=(H[i]-o)*iv;vec3 n=min(c,d),x=max(c,d);float s=max(n.x,max(n.y,n.z)),e=min(x.x,min(x.y,x.z));if(s>.02&&s<e&&s<t){t=s;id=i;}}return t;}
vec2 euv(vec3 w){return vec2(atan(w.x,w.y)/PI+.5,(1.04719755-atan(w.z,length(w.xy)))/2.44346095);}
vec3 tx(sampler2D s,vec3 w){vec2 u=euv(w);const vec2 e=vec2(.75/1440.,.75/1120.);vec3 c=.25*(textureLod(s,u+e*vec2(1,.4),0.).rgb+textureLod(s,u+e*vec2(-.4,1),0.).rgb+textureLod(s,u-e*vec2(1,.4),0.).rgb+textureLod(s,u+e*vec2(.4,-1),0.).rgb);return c*smoothstep(0.,.05,u.x)*smoothstep(1.,.95,u.x);}
float sees(vec3 o,vec3 X){int j;vec3 d=X-o;float l=length(d);return step(l-.12-.03*l,hit(o,d/l,j));}
void main(){vec2 q=css();vec3 v=normalize(vec3((q.x-C.x)/F,1.,(C.y-q.y)/F));
 float a=cos(Yp.y),b=sin(Yp.y);v=vec3(v.x,v.y*a-v.z*b,v.y*b+v.z*a);a=cos(Yp.x);b=sin(Yp.x);v=vec3(v.x*a+v.y*b,v.y*a-v.x*b,v.z);
 int id;float t=hit(P,v,id);vec3 X=P+v*t;
 float ka=1.-Mx,kb=Mx;if(Q>.5&&Mx>.01&&Mx<.99){float sa=sees(Pa,X),sb=sees(Pb,X);if(sa+sb>.5){ka*=max(sa,.001);kb*=max(sb,.001);float s=ka+kb;ka/=s;kb/=s;}}
 vec3 c=vec3(0);if(ka>.004)c+=ka*tx(A,X-Pa);if(kb>.004)c+=kb*tx(B,X-Pb);
 vec3 n;if(id<0){vec3 z=min(abs(X-R0),abs(X-R1));n=z.x<z.y&&z.x<z.z?vec3(sign(2.4-X.x),0,0):z.y<z.z?vec3(0,sign(1.3-X.y),0):vec3(0,0,sign(1.3-X.z));}
 else{vec3 z=(X-.5*(L[id]+H[id]))/(.5*(H[id]-L[id]));vec3 y=abs(z);n=y.x>y.y&&y.x>y.z?vec3(sign(z.x),0,0):y.y>y.z?vec3(0,sign(z.y),0):vec3(0,0,sign(z.z));}
 float l=dot(c,vec3(.3,.59,.11));
 // things that make their own light: the digits, and the city behind the window
 float me=id==1?smoothstep(.45,.75,l):(X.x>4.6&&X.y>1.6&&X.y<3.0&&X.z>.85&&X.z<2.2)?smoothstep(.70,.92,l)*.62:0.;
 float an=acos(clamp(dot(v,To),-1.,1.));
 float k=smoothstep(Tr,Tr*.42,an);k=k*k*(1.35-.35*k)+.05*exp(-an*an/(Tr*Tr*2.6));
 float nl=.45+.55*max(0.,dot(n,-v));float at=clamp(pow(2.7/max(t,.5),.8),.55,1.5);
 vec3 lit=pow(mix(vec3(l),c,1.-.3*(Ga-1.)),vec3(1.08))*vec3(2.5,2.46,2.36)*nl*at*Ga;lit=lit/sqrt(1.+1.35*lit*lit);
 vec3 o=c*vec3(.55,.72,.86)*Am+lit*k*Ti;
 o=mix(o,Em*max(o,c*(id==1?vec3(.86,.97,1.):vec3(1.,.93,.80))),me);
 o*=1.-Sb*smoothstep(.36,.98,q.y/Vh);o*=1.-.62*smoothstep(130.,24.,q.y);
 o+=(h1(q+fract(T)*61.)-.5)*.016;O=vec4(o,1.);}`;
const SHOT = HEAD + `
uniform sampler2D A;uniform vec2 Sz,Ce,At;uniform float Sc,Al,Lt,Tr,Dg,Sb,Gn;
void main(){vec2 q=css();vec2 p=Ce+(q-At)/Sc;vec2 u=p/Sz;vec3 c=textureLod(A,clamp(u,0.,1.),0.).rgb;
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
    this.host = host; this.c = document.createElement('canvas'); host.append(this.c); this.k = gl2(this.c); this.tex = []; this.wait = {};
    this.v = { w: 0, ax: 0.5, ay: 0.5, fov: 60, sx: 0, sz: 0, tx: 0, ty: 0, ti: 1, tr: 17, am: 0.05, sb: 0.6, glint: 0, gz: 1, ring: 0, ringR: 60, ringO: 1.2, photo: 0, macro: 0, ps: 1, ms: 1, lit: 1, em: 1, gain: 1, mark: 0, markTurn: 0, markOpen: 0, iris: 0 };
    if (this.k) { this.room = this.k.program(FULL, ROOM); this.shot = this.k.program(FULL, SHOT); this.over = this.k.program(FULL, OVER); }
  }
  get ok() { return !!this.k && !this.k.lost; }
  /** load picture i of the walk ('photo' and 'macro' too); resolves when it can be drawn */
  want(i) {
    if (!this.ok) return Promise.reject(Error('no WebGL2'));
    return (this.wait[i] ??= bitmap(url(i === 'photo' ? 'photos/alarm-clock.webp' : i === 'macro' ? 'photos/lens-close-up.webp' : `pano/walk-${i}.webp`)).then((b) => {
      const s = i === 'photo' ? PHOTO : i === 'macro' ? MACRO : null; if (s) { s.w = b.width; s.h = b.height; }
      this.tex[i] = this.k.texture(b); E.wake(); return b;
    }).catch((e) => { delete this.wait[i]; throw e; }));
  }
  resize(w, h, vh) { this.w = w; this.h = h; this.vh = vh; this.d = fit(this.c, w, h, 1.25); }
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
    if (!this.ok || !this.tex[0] || !this.w) return false;
    const { g } = this.k; const v = this.v; const W = this.c.width; const H = this.c.height; const T = (E.t * 24 | 0) / 24;
    const common = (u) => { g.uniform2f(u.Rs, W, H); g.uniform1f(u.Dp, this.d); g.uniform1f(u.T, T); g.uniform1f(u.Vh, this.vh); };
    const bind = (n, t, u) => { g.activeTexture(g.TEXTURE0 + n); g.bindTexture(g.TEXTURE_2D, t); g.uniform1i(u, n); };
    g.viewport(0, 0, W, H); g.disable(g.BLEND);
    const L = (this.lens = this.project(LENS));
    if (v.photo < 1) {
      const { p, u } = this.room; g.useProgram(p); common(u);
      const w = clamp(v.w, 0, 7); let a = Math.min(6, Math.floor(w)); let m = w - a; let b = a + 1;
      while (!this.tex[a] && a > 0) a--; if (!this.tex[b]) { b = a; m = 0; }
      m = clamp((m - 0.2) / 0.6); m = m * m * (3 - 2 * m);
      bind(0, this.tex[a], u.A); bind(1, this.tex[b], u.B);
      g.uniform3fv(u.P, this.P); g.uniform3fv(u.Pa, WP[a]); g.uniform3fv(u.Pb, WP[b]); g.uniform3fv(u.To, this.ray(v.tx, v.ty)); g.uniform2f(u.C, this.w / 2, this.vh / 2); g.uniform2f(u.Yp, this.yw, this.pt);
      g.uniform1f(u.F, this.F); g.uniform1f(u.Mx, m); g.uniform1f(u.Ti, v.ti); g.uniform1f(u.Tr, (v.tr * Math.PI) / 180); g.uniform1f(u.Am, v.am); g.uniform1f(u.Sb, v.sb); g.uniform1f(u.Em, v.em); g.uniform1f(u.Ga, v.gain); g.uniform1f(u.Q, E.tier > 0 ? 1 : 0);
      this.k.full();
    }
    g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    const shot = (t, S, sc, al, digits, gain) => {
      if (al <= 0 || !t) return; const { p, u } = this.shot; g.useProgram(p); common(u); bind(0, t, u.A);
      g.uniform2f(u.Sz, S.w, S.h); g.uniform2f(u.Ce, S.x, S.y); g.uniform2f(u.At, L.x, L.y); g.uniform1f(u.Sc, sc); g.uniform1f(u.Al, al); g.uniform1f(u.Lt, v.lit); g.uniform1f(u.Dg, digits); g.uniform1f(u.Sb, v.sb * 0.8); g.uniform1f(u.Gn, gain);
      g.uniform1f(u.Tr, Math.max(this.vh * 0.72, this.w * 0.5)); this.k.full();
    };
    shot(this.tex.photo, PHOTO, v.ps, v.photo, 1, 1.35); shot(this.tex.macro, MACRO, v.ms, v.macro, 0, 1.7);
    if (v.glint > 0.001 || v.ring > 0.001 || v.mark > 0.5) {
      const { p, u } = this.over; g.useProgram(p); common(u);
      g.uniform2f(u.G, L.x, L.y); g.uniform2f(u.Rc, v.ringR, v.ring); g.uniform4f(u.Gl, v.glint, v.gz, v.ringO, 0); g.uniform3f(u.Kr, 1, 0.42, 0.278); g.uniform3f(u.Km, 46 / 255, 229 / 255, 146 / 255);
      g.uniform4f(u.Mk, v.mark, (v.markTurn * Math.PI) / 180, v.markOpen * 24, 0); g.uniform2f(u.Mc, L.x, L.y); g.uniform1f(u.Ir, v.iris); this.k.full();
    }
    return true;
  }
}
