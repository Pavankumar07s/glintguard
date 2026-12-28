// 4. A scan, acted out. One canvas draws one room: nearly black around the phone, lit inside it, in register, so the phone is a
// window you turn. The green is the app's own effect (cells fixed to directions in the room, after the handoff's shader): it lies
// on what has not been looked at yet, and lets go where you have looked.
import { split, rise, gl2, fit, FULL, hole, range, hump, track, ease, clamp, lerp, Spring, E } from '../engine.js';
import { AM } from './night.js';
import { file } from '../lib/room-files.js';

const R = Math.PI / 180;
const CLOCK = { yaw: 340.13, lat: -7.81 }; // where the lens is, seen from the desk (2.9, -0.62, 1.2)
const START = 150; const PITCH = -7; const F = 430; const CY = 396; // the camera, in design dp
// the moments, in progress
const PRESS = 0.105; const HOLD = [0.505, 0.58]; const FOUND = 0.585; const ON = [0.685, 0.775]; const SHEET = 0.8; const SEE = 0.885; const BACK = [0.892, 0.955]; const DIVE = [0.958, 1.03]; // DIVE: data-hole, in this scene's own p
const SAYS = [[-1, -0.5, 0.095, 0.125], [0.114, 0.152, 0.3, 0.33], [0.33, 0.375, 0.475, 0.5], [0.5, 0.53, 0.578, 0.595], [0.595, 0.625, 0.68, 0.7], [0.7, 0.725, 0.785, 0.805], [0.81, 0.845, 0.962, 0.985]];

const FS = `precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D A,B;uniform vec2 Rs,Pc,Ph,Yp,Lo,Gp;uniform float Dp,U,F,Cy,T,Ys,Fr,Lq,Lw,La,Al,Gl,Di,Vh,Am,Sl,Ds;out vec4 O;
const float PI=3.14159265,Pn=.0215;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
vec3 dir(vec2 q){vec3 v=normalize(vec3((q.x-196.5)/F,1.,(Cy-q.y)/F));float a=cos(Yp.y),b=sin(Yp.y);v=vec3(v.x,v.y*a-v.z*b,v.y*b+v.z*a);a=cos(Yp.x);b=sin(Yp.x);return vec3(v.x*a+v.y*b,v.y*a-v.x*b,v.z);}
vec2 ll(vec3 v){return vec2(atan(v.x,v.y),atan(v.z,length(v.xy)));}
vec2 at(vec2 q){vec2 l=ll(dir(q));return vec2(l.x/(2.*PI)+.5,(1.04719755-l.y)/2.44346095);}
vec3 pic(vec2 q){return textureLod(A,at(q),0.).rgb;}
// how far this direction has been looked at: from where you started, up to a soft edge a little ahead of the middle of the picture
float seen(float lon){float d=mod(lon-Ys+.5,2.*PI)-.5;return (1.-smoothstep(Fr-.10,Fr+.13,d))*step(-.5,d);}
float en(vec2 id,vec2 q){float e=0.;if(Lq>.001){float lon=(id.x+.5)*Pn+(ns(id*.09+3.)-.5)*.42,cv=seen(lon);float n=ns(id*.21+vec2(T*.22,-T*.13)),m=ns(id*.07-vec2(T*.1,T*.17));e=Lq*(1.-smoothstep(.12,.95,cv+(n-.5)*.5))*(.24+1.25*n*m);}
 float d=length(q-Lo),w=exp(-pow((d-Lw)/46.,2.))+.5*exp(-pow((d-Lw+90.)/70.,2.));return e+La*w*(.55+.8*ns(id*.35+T*.6));}
float box(vec2 p,vec2 b,float r){vec2 d=abs(p)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}
void main(){vec2 q=vec2(gl_FragCoord.x,Rs.y-gl_FragCoord.y)/Dp;vec2 p=(q-Pc)/U;float sn=sin(-Ph.x),cs=cos(-Ph.x);p=vec2(p.x*cs-p.y*sn,p.x*sn+p.y*cs)+vec2(196.5,426.);
 float inside=box(p-vec2(196.5,426.),vec2(197.5,427.),48.);vec3 c;
 if(inside>0.){ // the room around the phone: moonlight, and what spills out of the torch
  vec2 l=at(p);vec3 m=textureLod(B,l,0.).rgb;c=textureLod(A,l,0.).rgb;float d=length((p-vec2(196.5,Cy))/vec2(1.,1.12));float t=exp(-d*d/210000.);c=sqrt(m*m*Am+c*c*vec3(1.,.96,.9)*t*Sl);
  c*=smoothstep(1.02,.55,q.y/Vh);c*=1.-.7*smoothstep(120.,10.,q.y);O=vec4(c*Ds+(h1(q+fract(T)*61.)-.5)*.014,1.);return;}
 float fld=0.;vec2 gr=vec2(0);
 if(Lq+La>.001){vec2 l=ll(dir(p));vec2 g=vec2(l.x,-l.y)/Pn;vec2 b=floor(g);
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 id=b+vec2(x,y);vec2 ct=id+.5+.24*vec2(sin(T*1.1+h1(id)*6.3),cos(T*.9+h1(id+7.)*6.3));vec2 d=g-ct;vec2 sq=p-d*Pn*F;float e=en(id,sq);float r=.60*min(e,1.25);float w=r*r/(dot(d,d)+.012);fld+=w;gr+=-2.*d*w/(dot(d,d)+.012);}}
 float a=smoothstep(.92,1.12,fld),rim=a*(1.-smoothstep(1.12,2.1,fld));vec2 gn=normalize(gr+1e-4);
 c=pic(p-(a>.01?gn*rim*7.:vec2(0)));vec2 d=p-vec2(196.5,Cy-20.);float t=exp(-dot(d,d)/86000.);c=pow(c,vec3(1.04));c=mix(c*vec3(.60,.61,.65),c*vec3(1.62,1.55,1.42)/sqrt(1.+.75*c*c)+.012,t);
 if(a>.001){vec3 gc=mix(vec3(.13,.93,.55),vec3(1.,.70,.16),Al);float L=dot(c,vec3(.3,.6,.1));vec3 z=gc*(.40+.95*L)+gc*.30*rim+vec3(.75)*pow(rim,3.)*smoothstep(0.,-1.,gn.y)*.35;c=mix(c,z,a*(.50+.42*rim));}
 if(Gl>.001){vec2 k=p-Gp;float r=length(k);float s=exp(-r*r/16.)*1.4+exp(-r/9.)*.5+exp(-abs(k.y)*.9)*exp(-abs(k.x)/24.)*.5+exp(-abs(k.x)*1.2)*exp(-abs(k.y)/14.)*.3;c+=vec3(1.,.97,.9)*s*Gl;}
 c*=1.-Di*(.55+.45*smoothstep(250.,430.,p.y));c*=1.-.28*pow(smoothstep(170.,0.,p.y),1.3);c+=(h1(q*2.+fract(T)*61.)-.5)*.022;O=vec4(clamp(c,0.,1.),1.);}`;

let kit = null; let prog; let tex; let moon; let cv; let el; let ui; let caps; let spoken; let box; let d = 1; let u = 1; let W = 1;
let T = 0; let lively = 0; let lastP = -1; let shutterHome;
const s = { press: new Spring(0, 420, 24), scan: new Spring(0, 130, 22), sheet: new Spring(0, 190, 25), see: new Spring(0, 420, 22), arrow: new Spring(0, 110, 15), hold: new Spring(0, 220, 24), ring: new Spring(0, 200, 13), mark: new Spring(0, 200, 11), al: new Spring(0, 60, 15) };

/** where you look, in degrees; grows to the right */
const yawAt = (p) => {
  if (p < 0.14) return START - 5 + 5 * range(p, 0, 0.1);
  if (p < ON[0]) return START + (CLOCK.yaw - START) * range(p, 0.14, HOLD[0], (t) => lerp(t, ease.inOut(t), 0.7));
  return track(p, [[ON[0], CLOCK.yaw], [ON[1], CLOCK.yaw + 78], [BACK[0], CLOCK.yaw + 84], [BACK[1], CLOCK.yaw]]);
};
/** a direction in the room → design dp on the phone's screen */
function project(yaw, lat, at) {
  const a = (yaw - at.yaw) * R; const b = lat * R; const x = Math.sin(a) * Math.cos(b); const y = Math.cos(a) * Math.cos(b); const z = Math.sin(b); const cp = Math.cos(at.pit); const sp = Math.sin(at.pit);
  const f = y * cp + z * sp; const up = -y * sp + z * cp; return f < 0.1 ? null : { x: 196.5 + (x / f) * F, y: CY - (up / f) * F };
}
const set = (n, o, t) => { const e = ui[n]; const k = `${o}|${t}`; if (e.key === k) return; e.key = k; if (o !== undefined) { e.style.opacity = o; e.style.visibility = +o <= 0.004 ? 'hidden' : ''; } if (t !== undefined) e.style.transform = t; };
const edgePath = (w, h) => `M0 ${427 - h * 1.7}C0 ${427 - h * 0.75} ${w} ${427 - h * 0.62} ${w} 427S0 ${427 + h * 0.75} 0 ${427 + h * 1.7}Z`;

export default {
  async setup(ctx) {
    let a = ''; let b = ''; for (let i = 0; i < 53; i++) { const x = 9 + i * 4; const h = 3.6 + 1.6 * Math.sin(i * 0.8) + 1.4 * Math.sin(i * 0.37 + 1); a += `M${x} 5v4`; b += `M${x} ${(7 - h).toFixed(1)}v${(h * 2).toFixed(1)}`; }
    ctx.$('.s0').setAttribute('d', a); ctx.$('.s1').setAttribute('d', b);
    if (ctx.still) return;
    cv = ctx.$('canvas'); el = ctx.$('.phone'); caps = ctx.$$('.cap').map((c) => ({ el: c, i: split(c.firstElementChild, { mask: true }), p: c.querySelector('p'), stop: c.querySelector('.stop'), at: -1 }));
    spoken = ctx.$$('.spoken').map((e) => ({ e, i: split(e.firstElementChild) }));
    ui = { idle: '.idle', opt: '.b-opt', mic: '.b-mic', pill: '.pilla', t0: '.t0', t1: '.t1', t2: '.t2', bars: '.bars', dot: '.bars circle', s1: '.s1', find: '.find', f0: '.f0', f1: '.f1', edge: '.edge', white: '.white', blob: '.blob', hint: '.hint', sheet: '.sheet', see: '.see', cam: '.cam i', shutter: '.shutter', torch: '.b-torch', shade: '.shade', dots: '.cam b' };
    for (const k in ui) ui[k] = ctx.$(ui[k]); ui.o = ctx.$$('.blob .o'); ui.e = ['.e1', '.e2', '.e3', '.chev'].map((c) => ctx.$(c));
    kit = gl2(cv); if (!kit) return;
    prog = kit.program(FULL, FS);
    const load = async (f) => { const r = await fetch(file(f)); if (!r.ok) throw Error(`${r.status} ${f}`); const b2 = await createImageBitmap(await r.blob()); const t = kit.texture(b2); b2.close(); kit.g.texParameteri(kit.g.TEXTURE_2D, kit.g.TEXTURE_WRAP_S, kit.g.REPEAT); lively = Math.max(lively, 1); ctx.wake(); return t; };
    const small = E.tier < 2 || kit.g.getParameter(kit.g.MAX_TEXTURE_SIZE) < 4096; load('pano/moon.webp').then((t) => { moon = t; return load(`pano/room-${small ? 's' : 'l'}.webp`); }).then((t) => { tex = t; }).catch(() => document.documentElement.classList.add('no-gl'));
  },
  resize(ctx) {
    if (ctx.still) return; const old = el.style.transform; el.style.transform = 'none'; const b = el.getBoundingClientRect(); const o = ctx.stage.getBoundingClientRect(); el.style.transform = old;
    box = { x: b.left - o.left + b.width / 2, y: b.top - o.top + b.height / 2, w: b.width, h: b.height }; u = (b.width * (1 - 0.0196 * 2)) / 393; W = E.vw / E.vh > 0.9;
    if (kit) d = fit(cv, E.vw, E.lvh, E.tier > 1 ? (W ? 1.5 : 2) : W ? 1.25 : 1.75); lively = Math.max(lively, 1); for (const k in ui) if (ui[k]?.key) ui[k].key = '';
  },
  enter() { lively = Math.max(lively, 1); },
  update(q, ctx) {
    const p = 0.055 + 0.985 * q; const { come } = ctx; // the phone is already up when the hole opens, and in the end you go in through its button
    const dt = E.dt; let busy = false; const go = (S, to) => { busy = S.step(dt, to) || busy; return S.x; };
    // the green drifts by itself for a few seconds after you stop, then everything may rest
    if (p !== lastP) { lively = 5; lastP = p; } if (lively > 0) { lively -= dt; T += dt * clamp(lively); if (p < 0.8 || lively > 4) busy = true; }

    const press = go(s.press, p > PRESS - 0.012 && p < PRESS ? 1 : 0); const scan = go(s.scan, p > PRESS ? 1 : 0); const sheet = go(s.sheet, p > SHEET ? 1 : 0);
    const held = go(s.hold, p > HOLD[0] && p < FOUND ? 1 : 0); const found = p >= FOUND; const ring = go(s.ring, found ? 1 : 0); const al = go(s.al, found && p < 0.705 ? 1 : 0); const see = go(s.see, p > SEE && p < SEE + 0.02 ? 1 : 0);
    const at = { yaw: yawAt(p), pit: PITCH * R }; at.pit += R * 1.4 * Math.sin((at.yaw - START) / 21) * (1 - range(p, 0.44, 0.5)) * range(p, 0.14, 0.2);
    at.pit += lerp(0, -25, range(p, BACK[0], BACK[1])) * R; // and looks down a little, so that the clock stands clear of the sheet
    const c = project(CLOCK.yaw, CLOCK.lat, at); const away = !c || c.x < -20 || c.x > 413; const arrow = go(s.arrow, found && away && p < SHEET ? 1 : 0);

    // --- the device: comes up out of the dark, leans into the turn
    const vel = clamp((yawAt(Math.min(1, p + 0.004)) - at.yaw) / 3, -1, 1);
    const tilt = lerp(-7, 0, range(come, 0.35, 1, ease.out)) + vel * -1.6; const dive = range(p, ...DIVE, ease.linear); const deep = range(dive, 0, 0.8, (t) => t * t); const sc = (1 - 0.012 * press) * 8 ** deep; const bx = (86 - 196.5) * u; const by = (778 - 426) * u; // the green button
    const dx = vel * -10 + deep * (E.vw / 2 - box.x - bx) - bx * (sc - 1); const dy = (1 - range(come, 0.2, 1, ease.out)) * box.h * 0.12 + deep * (E.vh / 2 - box.y - by) - by * (sc - 1);
    hole(ctx, dive >= 1 ? 1 : 0); const thin = 1 - range(dive, 0.34, 0.72); if (this.thin !== thin) { this.thin = thin; ctx.stage.style.opacity = thin < 1 ? thin.toFixed(3) : ''; }
    el.style.transform = `translate3d(${dx.toFixed(2)}px,${dy.toFixed(2)}px,0) rotate(${tilt.toFixed(3)}deg) scale(${sc.toFixed(4)})`;

    // --- the room, the green, the wave
    const lit = range(come, 0.1, 0.9); const front = (at.yaw - START + 11 * range(p, PRESS + 0.012, 0.16)) * R - 0.5 * (1 - range(p, PRESS + 0.01, 0.15));
    const lq = range(p, PRESS + 0.004, PRESS + 0.03) * (1 - range(p, SHEET - 0.01, SHEET + 0.03)); const w1 = range(p, PRESS, 0.17, ease.out); const w2 = range(p, FOUND, 0.665, ease.out);
    const wave = p < 0.3 ? { x: 196.5, y: 748, r: 1000 * w1, a: 1.15 * hump(p, PRESS, PRESS + 0.004, 0.125, 0.17) } : { x: c?.x ?? -300, y: c?.y ?? 420, r: 760 * w2, a: 1.35 * hump(p, FOUND, FOUND + 0.004, 0.62, 0.665) };
    const near = c && !away ? 1 - clamp(Math.abs(c.x - 196.5) / 190) : 0; const blink = p > HOLD[0] + 0.012 && p < FOUND - 0.008 ? 0.55 + 0.45 * Math.sign(Math.sin((p - HOLD[0]) * 520)) : 1;
    if (kit && !kit.lost && tex) {
      const { g } = kit; const v = prog.u; g.viewport(0, 0, cv.width, cv.height); g.useProgram(prog.p); g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, tex); g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, moon);
      const f = (n, ...a) => g[`uniform${a.length}f`](v[n], ...a); g.uniform1i(v.A, 0); g.uniform1i(v.B, 1);
      f('Rs', cv.width, cv.height); f('Dp', d); f('Pc', box.x + dx, box.y + dy); f('U', u * sc); f('Ph', tilt * R, 0); f('Yp', at.yaw * R, at.pit); f('F', F); f('Cy', CY); f('T', T % 1000); f('Vh', E.lvh);
      f('Ys', START * R); f('Fr', front); f('Lq', lq); f('Lo', wave.x, wave.y); f('Lw', wave.r); f('La', wave.a); f('Al', clamp(al)); f('Gp', c?.x ?? -999, c?.y ?? -999); f('Gl', c ? near * blink * (found ? 1 : 0.35 + 0.65 * clamp(held)) : 0);
      f('Di', clamp(sheet) * lerp(0.62, 0.12, range(p, BACK[0], BACK[1]))); f('Am', AM * 0.8); f('Sl', 0.22); f('Ds', lit); kit.full();
    } else set('cam', undefined, `translate3d(calc(${(-(((at.yaw + 180) % 360) * 7.5 - 196.5)).toFixed(1)}*var(--u)),${`calc(${((at.pit / R - PITCH) * 7.5).toFixed(1)}*var(--u))`},0)`), set('dots', lq.toFixed(3));

    // --- the app on top of it
    const o = (x) => clamp(x).toFixed(3); const U = (x) => `calc(${x.toFixed(2)}*var(--u))`; const app = 1 - clamp(sheet * 1.6);
    set('idle', o(1 - scan * 1.8), `translate3d(0,${U(scan * 14)},0)`); set('opt', o(1 - scan * 1.5)); set('mic', o((scan * 2 - 1) * app)); set('torch', o(app)); set('hint', o((scan * 2 - 1) * app)); set('shutter', o(app)); set('shade', o(0.75 * app));
    set('t0', o(1 - scan * 2)); set('t1', o(Math.min(scan * 2 - 1, 1 - held * 2))); set('t2', o(held * 2 - 1)); set('bars', o(scan * 2 - 1)); set('pill', o(app));
    const ph = lerp(44, 80, clamp(scan)); const clip = `inset(0 0 ${U(80 - ph)} 0 round ${U(22)})`; if (ui.pill.clip !== clip) { ui.pill.clip = clip; ui.pill.style.clipPath = clip; }
    const done = clamp((at.yaw - START + 12) / 360); const bar = `inset(-9px ${((1 - (9 + done * 208) / 226) * 100).toFixed(2)}% -9px 0)`; if (p < SHEET && ui.s1.clip !== bar) { ui.s1.clip = bar; ui.s1.style.clipPath = bar; ui.s1.style.clipPath += ' view-box'; }
    set('dot', undefined, `scale(${Math.max(0, ring).toFixed(3)})`);
    set('white', o(1 - scan * 1.6), `scale(${(1 - 0.12 * press - 0.4 * clamp(scan)).toFixed(3)})`);
    const talk = spoken.reduce((m, q, i) => Math.max(m, hump(p, [0.15, 0.6, 0.715][i], [0.17, 0.62, 0.73][i], [0.3, 0.675, 0.775][i], [0.32, 0.69, 0.785][i])), 0);
    set('blob', o(scan * 1.5), `scale(${(0.72 + 0.28 * talk).toFixed(3)})`);
    ui.o.forEach((q, i) => { const a2 = T * (1.3 - i * 0.35) + i * 2.3; const r = lerp(10, [25, 27, 42][i], talk) + 2.5 * Math.sin(T * 3 + i * 2); q.setAttribute('transform', `translate(${(Math.cos(a2) * r).toFixed(2)} ${(Math.sin(a2) * r).toFixed(2)})`); });
    [[0.155, 0.235, 0.3, 0.325], [0.6, 0.655, 0.675, 0.69], [0.712, 0.745, 0.775, 0.79]].forEach(([a2, b2, c2, d2], i) => {
      const t = range(p, a2, b2, ease.linear); const k = t * spoken[i].i.length; const out = 1 - range(p, c2, d2); const key = `${t.toFixed(3)}${out.toFixed(2)}`; if (spoken[i].key === key) return; spoken[i].key = key;
      spoken[i].e.style.visibility = t <= 0 || out <= 0 ? 'hidden' : ''; spoken[i].e.style.opacity = out.toFixed(3); spoken[i].i.forEach((w, n) => { const q = clamp(k - n); w.style.opacity = q.toFixed(2); w.style.transform = `translate3d(0,${((1 - q) * 50).toFixed(1)}%,0)`; });
    });
    // the ring: closes while you hold still, then turns amber (one look from the room is never more than "not sure") and stays on the clock
    const rr = range(p, HOLD[0] + 0.01, FOUND - 0.006, ease.linear); const show = Math.max(clamp(held), clamp(ring)) * (away ? 0 : 1);
    if (c) set('find', o(show), `translate3d(${U(c.x)},${U(c.y)},0) scale(${lerp(1.5, found ? lerp(1.25, 1, ring) : 1, clamp(held + ring)).toFixed(3)})`); else set('find', '0');
    if (ui.f1.at !== rr) { ui.f1.at = rr; ui.f1.style.strokeDashoffset = (1 - rr).toFixed(4); ui.f1.style.visibility = rr > 0 ? '' : 'hidden'; } if (ui.f1.on !== found) { ui.f1.on = found; ui.f1.style.stroke = found ? 'var(--amber)' : '#fff'; }
    // the arrow that remembers
    set('edge', o(arrow * 3)); if (arrow > 0.003) { const b2 = 1 + 0.025 * Math.sin(T * 5); [[104, 78], [128, 104], [160, 128]].forEach(([w, h], i) => ui.e[i].setAttribute('d', edgePath(w * arrow * b2, h))); ui.e[3].style.transform = `translate(${(arrow * 34 - 12 + 1.6 * Math.sin(T * 5)).toFixed(1)}px,0)`; }
    set('sheet', sheet > 0.002 ? '1' : '0', `translate3d(0,${U((1 - sheet) * 450)},0)`); set('see', undefined, `scale(${(1 - 0.06 * see).toFixed(3)})`);

    // --- the words
    caps.forEach((b, i) => {
      const [a2, b2, c2, d2] = SAYS[i]; const t = (i ? range(p, a2, b2, ease.linear) : range(come, 0.3, 1, ease.linear)) + range(p, c2, d2, ease.linear); if (t === b.at) return; b.at = t;
      b.el.style.visibility = t <= 0 || t >= 2 ? 'hidden' : ''; rise(b.i, t); b.p.style.opacity = (t <= 1 ? range(t, 0.5, 1) : 1 - range(t, 1, 1.4)).toFixed(3);
    });
    // --- the Mark: full stop, then on the clock, then full stop, then on the clock again
    const n = p < SAYS[0][3] - 0.012 ? 0 : p < 0.318 ? 1 : p < 0.488 ? 2 : p < FOUND ? 3 : p < 0.692 ? 4 : p < 0.797 ? 5 : 6; const on = c && !away && ((p > FOUND + 0.004 && p < ON[0] + 0.006) || p > BACK[1] - 0.012);
    caps.forEach((b, i) => { const q = i === n && !!on && b.at < 1.3; if (b.dot !== q) { b.dot = q; b.stop.classList.toggle('on', q); } });
    if (dive > 0) ctx.mark({ x: E.vw / 2, y: E.vh / 2, size: 0, snap: true, color: 'var(--green)' });
    else if (on) { const r = tilt * R; const px = (c.x + 27 - 196.5) * u; const py = (c.y - 27 - 426) * u; ctx.mark({ x: box.x + dx + px * Math.cos(r) - py * Math.sin(r), y: ctx.stageTop() + box.y + dy + px * Math.sin(r) + py * Math.cos(r), size: Math.max(20, 30 * u), color: 'var(--amber)', k: 200, mood: 'calm' }); }
    else ctx.mark({ el: caps[n].stop, size: 'fit', color: found ? 'var(--amber)' : 'var(--green)', k: 130 });
    ctx.word(p < PRESS ? 'Ready' : p < HOLD[0] ? 'Turning' : !found ? 'Hold still' : p < ON[0] ? 'There it is' : p < SHEET ? 'Turning' : 'Look here', found ? 'var(--amber)' : '');
    return busy;
  },
};
