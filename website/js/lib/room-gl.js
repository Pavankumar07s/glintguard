// The sample bedroom as many small soft discs (see handoff docs/07), and how they fly together.
// File: 512 px wide, four bands: high byte of x y z, low byte, colour, direction (octahedral) + size and wall. No colour management.
import { gl2, bitmap, fit, E } from '../engine.js';
import { Sorter } from './room-sort.js';

const LO = [-0.0093, -1.6, -0.0923]; const HI = [4.921, 4.2248, 2.7197]; const W = 512;
export const MID = [2.42, 1.3, 0.95]; // what the eye turns around
const VS = `precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D D;uniform int Bh;uniform vec3 Lo,Hi,P0,Mid,Kk,Pt,Un;uniform vec2 Yp,Rs,Ce;uniform float Fo,T,Sz,Gn,Op;
layout(location=0) in uint I;out vec4 vC;out vec2 vP;
float h(float n){return fract(sin(n*12.9898)*43758.5453);}
vec3 g(int b){return texelFetch(D,ivec2(int(I)%512,int(I)/512+b*Bh),0).rgb*255.;}
// a spring that lands, goes a touch too far and settles; exactly 0 at 0 and 1 at 1
float land(float u){return 1.-exp(-5.6*u)*(cos(6.2*u)+.55*sin(6.2*u))*(1.-u*u*u);}
void main(){
 vec3 a=g(0),b=g(1),d=g(3);vec3 w=mix(Lo,Hi,(a*256.+b)/65520.);vec3 col=pow(g(2)/255.,vec3(.62));
 vec2 o=d.xy/255.*2.-1.;vec3 n=vec3(o,1.-abs(o.x)-abs(o.y));if(n.z<0.)n.xy=(1.-abs(n.yx))*sign(n.xy);n=normalize(n);
 float bz=floor(d.z+.5),wd=floor(bz/32.),s=.005*pow(1.11,bz-wd*32.)*Sz;
 float id=float(I),r1=h(id*.0137),r2=h(id*.0071+3.),r3=h(id*.0193+7.);
 // when this disc comes home, so that you can read it: the floor from the middle out, the walls from the floor up, then what stands in the room
 float k=mix(Kk.x,Kk.y,r2*r2);vec3 rel=w-Mid;
 float dl=.05*r1+(wd>.5?.20+.22*clamp(w.z/2.7,0.,1.):w.z<.05?.13*clamp(length(rel.xy)/3.2,0.,1.):.42+.20*clamp(w.z/1.3,0.,1.));
 float u=clamp((k-dl)/.32,0.,1.),q0=land(u),f=1.-q0,ff=clamp(f,0.,1.);
 // out there it is dust, turning slowly around the middle; coming home it turns faster because the circle gets smaller
 float th=f*(1.3+1.5*r2)+ff*T*.035*(.5+r3);float c0=cos(th),s0=sin(th);vec2 xy=mat2(c0,s0,-s0,c0)*rel.xy*(1.+f*(.25+1.5*r3));
 float z=mix(rel.z,(r1-.5)*5.2+.35,f);
 vec3 X=Mid+vec3(xy,z)+ff*.10*vec3(sin(T*.42+r1*40.),cos(T*.37+r2*40.),sin(T*.31+r3*40.))+vec3(0,0,Kk.z*ff*(.4+r3));
 // the part nobody has looked at yet stays unfinished
 vec3 m=abs(w-Un);float un=step(m.x,.45)*step(m.y,.62);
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

export class RoomGL {
  constructor(canvas) {
    this.c = canvas; this.k = gl2(canvas, { alpha: true }); this.n = 0; this.w = 0; this.busy = false; this.spare = null; this.last = null; this.onorder = null;
    this.v = { yaw: 0, el: 0.5, d: 15, F: 800, cx: 0, cy: 0, k: [1, 1, 0], light: [0, 0, 1], gain: 0.7, op: 1, whole: true };
    if (this.k) this.pr = this.k.program(VS, FS);
  }
  get ok() { return !!this.k && !this.k.lost; }
  async load(weak) {
    const { g } = this.k; const beat = () => new Promise((f) => setTimeout(f, 30)); const b = await bitmap(new URL(`../../assets/room/bedroom-${weak ? 77 : 128}.webp`, import.meta.url).href, { raw: true });
    this.total = (b.width * b.height) / 4; this.bh = b.height / 4; this.sz = weak ? 1.5 : 1;
    await beat(); this.tex = this.k.texture(b, { linear: false }); await beat(); // one job per frame: the picture before this scene is still moving
    // read the numbers back from the texture: exact in every browser, no 2D canvas in between, and without making the GPU hurry
    const fb = g.createFramebuffer(); g.bindFramebuffer(g.FRAMEBUFFER, fb); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, this.tex, 0);
    const raw = new Uint8Array(b.width * b.height * 4); const pb = g.createBuffer(); g.bindBuffer(g.PIXEL_PACK_BUFFER, pb); g.bufferData(g.PIXEL_PACK_BUFFER, raw.length, g.STREAM_READ);
    g.readPixels(0, 0, b.width, b.height, g.RGBA, g.UNSIGNED_BYTE, 0); g.bindFramebuffer(g.FRAMEBUFFER, null); g.bindBuffer(g.PIXEL_PACK_BUFFER, null); const done = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0); g.flush();
    for (let i = 0; i < 60; i++) { await beat(); const r = g.clientWaitSync(done, 0, 0); if (r === g.ALREADY_SIGNALED || r === g.CONDITION_SATISFIED) break; }
    g.bindBuffer(g.PIXEL_PACK_BUFFER, pb); g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, raw); g.bindBuffer(g.PIXEL_PACK_BUFFER, null); g.deleteBuffer(pb); g.deleteSync(done); g.deleteFramebuffer(fb);
    this.vao = g.createVertexArray(); g.bindVertexArray(this.vao); this.buf = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, this.buf);
    g.bufferData(g.ARRAY_BUFFER, this.total * 4, g.DYNAMIC_DRAW); g.enableVertexAttribArray(0); g.vertexAttribIPointer(0, 1, g.UNSIGNED_INT, 0, 0); g.vertexAttribDivisor(0, 1); g.bindVertexArray(null);
    const init = { raw, W, n: this.total, lo: LO, hi: HI };
    const local = () => { this.wk = null; this.sorter = new Sorter(raw, W, this.total, LO, HI); this.out = new Uint32Array(this.total); };
    try {
      this.wk = new Worker(new URL('./room-sort.js', import.meta.url), { type: 'module' });
      await new Promise((ok, no) => { this.wk.onerror = no; this.wk.onmessage = ok; this.wk.postMessage(init); setTimeout(no, 6000); });
      this.wk.onmessage = ({ data }) => { this.order(new Uint32Array(data.buf), data.n); this.spare = data.buf; this.busy = false; this.onorder?.(); };
    } catch { this.wk?.terminate(); local(); }
    this.ready = true;
  }
  order(idx, n) { const { g } = this.k; g.bindBuffer(g.ARRAY_BUFFER, this.buf); g.bufferSubData(g.ARRAY_BUFFER, 0, idx, 0, n); this.n = n; }
  resize(w, h) { this.w = w; this.h = h; this.r = fit(this.c, w, h, 1.5); }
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
    if (!this.ok || !this.ready || !this.w) return; this.sort(); const { g } = this.k; const { p, u } = this.pr; const v = this.v;
    g.viewport(0, 0, this.c.width, this.c.height); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT); if (!this.n || v.op <= 0) return;
    g.useProgram(p); g.bindVertexArray(this.vao); g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, this.tex); g.uniform1i(u.D, 0); g.uniform1i(u.Bh, this.bh);
    g.uniform3f(u.Lo, ...LO); g.uniform3f(u.Hi, ...HI); g.uniform3f(u.P0, ...this.P); g.uniform3f(u.Mid, ...MID); g.uniform3f(u.Kk, ...v.k); g.uniform3f(u.Pt, ...v.light); g.uniform3f(u.Un, 4.72, 3.12, 1);
    g.uniform2f(u.Yp, v.yaw, -v.el); g.uniform2f(u.Rs, this.w, this.h); g.uniform2f(u.Ce, v.cx, v.cy); g.uniform1f(u.Fo, v.F); g.uniform1f(u.T, E.t % 1000); g.uniform1f(u.Sz, this.sz); g.uniform1f(u.Gn, v.gain); g.uniform1f(u.Op, v.op);
    g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, this.n); g.disable(g.BLEND); g.bindVertexArray(null);
  }
}
