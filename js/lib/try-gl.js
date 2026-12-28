// Four photos with a hand made depth map each, seen from where you stand, lit by the torch in your hand.
// The torch sits next to the eye, so what shines back is simple optics:
//   flat glass   shows the torch at the foot of the straight line from you to the glass: it travels across as you do
//   metal slats  are long rods lying across: each shines where you stand opposite it, so the row of glints walks along with you
//   plastic      is a soft curve: the shine rolls over it, wide and dull
//   a lens       sends light back the way it came: the glint stays in one spot, only a little weaker from the side
//   an LED       has its own light: one spot too, but the torch means nothing to it
import { gl2, fit, bitmap, E } from '../engine.js';

const NAMES = ['picture-frame', 'air-vent', 'smoke-alarm', 'wall-charger'];
/** middle of the crop and how far in, per photo; where a lens or an LED may sit (parts of the photo) */
export const CROP = [[0.485, 0.5, 1.32], [0.497, 0.497, 1.24], [0.5, 0.49, 1.42], [0.52, 0.49, 1.42]];
export const SPOT = [[0.462, 0.693], [0.452, 0.4495], [0.579, 0.604], [0.651, 0.6]];
const NEAR = [0.616, 0.549, 0.816, 0.929]; // depth of each spot in maps.webp
const VS = `uniform vec2 Rs,Ce,Hs;uniform float An,Sc;out vec2 q;void main(){vec2 k=vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.;q=k*(Hs+2.);float c=cos(An),s=sin(An);vec2 p=Ce+mat2(c,s,-s,c)*q*Sc;gl_Position=vec4(p.x/Rs.x*2.-1.,1.-p.y/Rs.y*2.,0.,1.);}`;
const FS = `precision highp float;in vec2 q;out vec4 O;uniform sampler2D A,M;uniform vec2 Hs,Vs,Sp,Sq;uniform vec3 Cr;uniform float Ix,Rr,X,Li,Le,Ld,Rg,Px,Sc;uniform int Kd;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec2 map(vec2 u){u=clamp(u,vec2(.012,.008),vec2(.988,.992));return textureLod(M,vec2((u.x+Ix)*.25,u.y),0.).rg;}
void main(){
 vec2 b=abs(q)-Hs+Rr;float ed=length(max(b,0.))+min(max(b.x,b.y),0.)-Rr;float a=smoothstep(.6,-.6,ed*Sc);if(a<=0.)discard;
 vec2 u0=Cr.xy+q*Vs;                                             // place on the photo, if you stood right in front
 // walk down from the nearest layer and stop at the first one that is really there: near things slide against you and hide far ones
 vec2 u=u0;float z=1.,dz=1./18.;for(int i=0;i<18;i++){u=u0+vec2((z-.52)*X*Px,0.);if(map(u).r>=z)break;z-=dz;}
 float zb=z+dz;for(int i=0;i<4;i++){float zm=(z+zb)*.5;vec2 v=u0+vec2((zm-.52)*X*Px,0.);if(map(v).r>=zm)z=zm;else zb=zm;}u=u0+vec2((z-.52)*X*Px,0.);
 vec3 c=textureLod(A,u,0.).rgb;float m=map(u).g;float l=dot(c,vec3(.3,.59,.11));vec2 as=vec2(1.,1.3333);
 vec2 pc=(u0-vec2(Cr.x+X*.10,Cr.y))*as;float pool=exp(-dot(pc,pc)*3.6*Cr.z*Cr.z*.5);
 vec3 lit=pow(c,vec3(1.02))*1.9*(.14+pool);lit=lit/(1.+.62*dot(lit,vec3(.3,.59,.11)));if(Kd==0)lit*=mix(1.,.62,m);if(Kd==1)lit*=mix(1.,.55,m);
 vec3 o=c*vec3(.30,.38,.50)*.55+lit*Li;
 // the shine of each surface
 if(Kd==0){vec2 g=vec2(.485+X*.21,.50-X*.012);vec2 d=(u-g)*as;float r=length(d);o+=Li*m*(vec3(1.,.99,.95)*(exp(-r*r*1500.)*1.5+exp(-r*17.)*.62)+exp(-abs(dot(d,vec2(.94,.34)))*22.)*.16);}
 if(Kd==1){float g=.48+X*.20;float d=u.x-g;float w=smoothstep(.10,.42,l);o+=Li*m*w*vec3(1.,.98,.92)*(exp(-d*d*900.)*2.6+exp(-abs(d)*13.)*.42);}
 if(Kd==2){vec2 d=(u-vec2(.5+X*.145,.425+.03*X*X))*as;o+=Li*m*vec3(1.,.98,.95)*(exp(-dot(d,d)*150.)*.62+exp(-dot(d,d)*900.)*.35)*smoothstep(.05,.3,l);}
 if(Kd==3){vec2 d=(u-vec2(.50+X*.13,.445))*as;o+=Li*m*vec3(.95,.98,1.)*exp(-d.x*d.x*300.-d.y*d.y*1400.)*.75;}
 // the small opening, and what comes out of it. Lens and LED look alike on purpose
 vec2 s=(u-Sp)*as;float r=length(s);vec2 f=q-Sq;float R1=.0125/Vs.x,fr=length(f)/R1; // f: flare and ring live in the eye, not on the thing
 if(Ld+Le>0.){float R=.0125;o*=mix(1.,.10,smoothstep(R*1.25,R*.92,r));o+=Li*vec3(.30)*smoothstep(R*.35,0.,abs(r-R*1.12))*pool*(.4+.6*smoothstep(-.6,.8,-s.y/R));
  float side=1.-.28*X*X;float k=Le*Li*side+Ld;
  o+=vec3(.97,1.,.99)*k*(exp(-fr*fr*.75)*2.+exp(-fr*.62)*.62+exp(-fr*.2)*.11+exp(-abs(f.y)*1.1)*exp(-abs(f.x)/(R1*5.))*.5);}
 float ring=abs(length(f)-26.*(1.+1.4*(1.-min(Rg,1.))));o=mix(o,vec3(1.,.42,.278),smoothstep(2.2,1.2,ring)*clamp(Rg,0.,1.));
 o+=(h1(q)-.5)*.014;O=vec4(clamp(o,0.,1.)*a,a);}`;

export class TryGL {
  constructor(c) { this.c = c; this.k = gl2(c, { alpha: true }); if (this.k) this.pr = this.k.program(VS, FS); this.t = []; this.near = NEAR; }
  get ok() { return !!this.k && !this.k.lost && this.ready; }
  async load() {
    const u = (n) => new URL(`../../assets/try/${n}.webp`, import.meta.url).href;
    const [m, ...p] = await Promise.all([bitmap(u('maps'), { raw: true }), ...NAMES.map((n) => bitmap(u(n)))]);
    this.m = this.k.texture(m); this.t = p.map((b) => this.k.texture(b)); this.ready = true;
  }
  resize(w, h) { this.w = w; this.h = h; this.d = fit(this.c, w, h, 2); }
  /** photo parts per px, for a card w × h */
  scale(i, w, h) { const s = 1 / Math.max(w * CROP[i][2], h * 0.75 * CROP[i][2]); return [s, s * 0.75]; }
  /** where the spot of thing i is on its card, px from the middle, when you stand at X */
  at(i, w, h, X) { const [a, b] = this.scale(i, w, h); return [(SPOT[i][0] - (this.near[i] - 0.52) * X * 0.10 - CROP[i][0]) / a, (SPOT[i][1] - CROP[i][1]) / b]; }
  /** cards: {x, y, w, h, an, sc, kind, X, lens, led, ring}, lamp 0..1 */
  draw(cards, lamp, r) {
    if (!this.ok || !this.w) return; const { g } = this.k; const { p, u } = this.pr; g.viewport(0, 0, this.c.width, this.c.height); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT);
    g.useProgram(p); g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, this.m); g.uniform1i(u.M, 1); g.uniform1i(u.A, 0); g.activeTexture(g.TEXTURE0);
    g.uniform2f(u.Rs, this.w, this.h); g.uniform1f(u.Li, lamp); g.uniform1f(u.Rr, r); g.uniform1f(u.Px, 0.10);
    cards.forEach((c, i) => {
      if (c.y - c.h > this.h || c.sc <= 0) return; g.bindTexture(g.TEXTURE_2D, this.t[i]); const s = this.scale(i, c.w, c.h);
      g.uniform2f(u.Ce, c.x, c.y); g.uniform2f(u.Hs, c.w / 2, c.h / 2); g.uniform2f(u.Vs, s[0], s[1]); g.uniform2f(u.Sp, ...SPOT[i]); g.uniform2f(u.Sq, ...this.at(i, c.w, c.h, c.X)); g.uniform3f(u.Cr, ...CROP[i]); g.uniform1f(u.Ix, i); g.uniform1i(u.Kd, i);
      g.uniform1f(u.An, c.an); g.uniform1f(u.Sc, c.sc); g.uniform1f(u.X, c.X); g.uniform1f(u.Le, c.lens); g.uniform1f(u.Ld, c.led); g.uniform1f(u.Rg, c.ring); g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    });
    g.disable(g.BLEND);
  }
}
