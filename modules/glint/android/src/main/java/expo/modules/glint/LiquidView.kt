package expo.modules.glint

import android.content.Context
import android.opengl.GLES30
import android.os.PowerManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** A ring of liquid that spreads over the walls. Without a direction it starts at the shutter button. */
class WaveRecord : Record {
  /** 0 = none. A new number starts a new wave. */
  @Field val id: Double = 0.0
  @Field val bearing: Double? = null
  @Field val elevation: Double? = null
  @Field val strength: Double = 1.1
}

/** A bright point, for a spot whose direction is known. */
class LiquidGlintRecord : Record {
  @Field val bearing: Double = 0.0
  @Field val elevation: Double = 0.0
  @Field val amount: Double = 1.0
}

/**
 * The scan liquid, over the camera preview (handoff docs/07-rendering.md): it covers the directions that are not checked
 * yet and pulls away as they are. Ported from reference/shaders/camera-and-liquid.frag without the camera picture, which
 * stays in GlintView. Its cells sit on world directions, so they stay on the wall while the phone turns.
 */
class GlintLiquidView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = context.resources.displayMetrics.density.toDouble()
  private val liquid = Liquid()
  private val surface = GlTextureView(context, "liquid", PX_PER_DP, MIN_FRAME_NS, liquid)

  // main thread: the rotation sensor is only held while there is something to draw for
  private var attached = false
  private var pausedNow = false
  private var holdsSensor = false
  private val heat = HeatWatch(context) { status -> surface.queue { liquid.warm(status) } }

  init {
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setCoverage(values: List<Double>?) {
    val c = coverage72(values, 0f)
    surface.queue { liquid.coverage.forEachIndexed { i, s -> s.to(c[i].toDouble()) } }
  }

  fun setStartBearing(deg: Double?) = surface.queue { liquid.start = Math.toRadians(deg ?: 0.0) }
  fun setAmount(v: Double?) = surface.queue { liquid.amount.to((v ?: 0.0).coerceIn(0.0, 1.0)) }
  fun setAlarm(v: Double?) = surface.queue { liquid.alarm.to((v ?: 0.0).coerceIn(0.0, 1.0)) }
  fun setFocalPx(v: Double?) = surface.queue { liquid.focalPx = v ?: 0.0 }
  fun setFrameW(v: Double?) = surface.queue { liquid.frameW = v ?: 0.0 }
  fun setFrameH(v: Double?) = surface.queue { liquid.frameH = v ?: 0.0 }
  fun setStill(on: Boolean?) = surface.queue { liquid.calm = on == true }

  fun setWave(w: WaveRecord?) = surface.queue {
    val id = w?.id ?: 0.0
    if (w != null && id != 0.0 && id != liquid.waveId) liquid.pendingWave = w
    liquid.waveId = id
  }

  fun setGlint(g: LiquidGlintRecord?) = surface.queue {
    if (g != null) liquid.glintDir = direction(g.bearing, g.elevation)
    liquid.glint.to((g?.amount ?: 0.0).coerceIn(0.0, 1.0))
  }

  fun setPaused(on: Boolean?) {
    pausedNow = on == true
    syncSensor()
    surface.queue { liquid.paused = on == true }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    syncSensor()
    heat.start()
  }

  override fun onDetachedFromWindow() {
    attached = false
    syncSensor()
    heat.stop()
    super.onDetachedFromWindow()
  }

  fun destroy() {
    attached = false
    syncSensor()
    heat.stop()
    surface.release()
  }

  private fun syncSensor() {
    val want = attached && !pausedNow
    if (want == holdsSensor) return
    holdsSensor = want
    if (want) OrientationHub.acquire(context) else OrientationHub.release()
  }

  /** Lives on the GL thread. */
  private inner class Liquid : GlTextureView.Renderer {
    // stiffness and damping: src/r3/tokens.ts SPRING lq, lw, la, alr, gl
    val amount = GlSpring(30.0, 10.0)
    val coverage = Array(72) { GlSpring(30.0, 10.0) }
    val alarm = GlSpring(60.0, 15.0)
    val glint = GlSpring(60.0, 14.0)
    private val waveWidth = GlSpring(5.0, 5.0, eps = 0.5)
    private val waveStrength = GlSpring(26.0, 9.0)
    var start = 0.0
    var focalPx = 0.0
    var frameW = 0.0
    var frameH = 0.0
    /** The phone's "Remove animations". */
    var calm = false
    /** Too warm to move as well: colours only. */
    private val still get() = calm || heatLevel >= 2
    var paused = false
    var waveId = 0.0
    var pendingWave: WaveRecord? = null
    var glintDir = doubleArrayOf(0.0, 1.0, 0.0)
    private var waveDir = doubleArrayOf(0.0, 1.0, 0.0)

    /** 0 = cool, 1 = warm: fewer pixels, half the frames, 2 = hot: also still. */
    private var heatLevel = 0
    /** This phone was too slow for all the pixels once, so it doesn't get them back when it cools. */
    private var slow = false
    /** Frames until the time between frames says something again, after a change of pace. */
    private var settle = 0

    private var program: GlProgram? = null
    private var vao = 0
    private var time = 0.0
    private var lastNs = 0L
    private val cv = FloatArray(72)

    override fun onGlCreated() {
      program = GlProgram(LIQUID_VERT, LIQUID_FRAG)
      val a = IntArray(1)
      GLES30.glGenVertexArrays(1, a, 0)
      vao = a[0]
      lastNs = 0L
    }

    override fun onGlGone() {
      program = null
    }

    /** Cools the decoration, so that the camera, the torch and the analysis can stay as they are. */
    fun warm(status: Int) {
      val level = when {
        status >= PowerManager.THERMAL_STATUS_SEVERE -> 2
        status >= PowerManager.THERMAL_STATUS_MODERATE -> 1
        else -> 0
      }
      val pace = (level == 0) != (heatLevel == 0)
      heatLevel = level
      if (!pace) return
      settle = SETTLE_FRAMES
      surface.setMinFrame(if (level == 0) MIN_FRAME_NS else MIN_FRAME_NS_WARM)
      if (!slow) surface.setQuality(if (level == 0) PX_PER_DP else PX_PER_DP_SLOW)
    }

    override fun onGlFailed(message: String) {} // decoration: the strip still shows what is checked

    override fun onGlFrame(w: Int, h: Int, nowNs: Long): Boolean {
      val dt = if (lastNs == 0L) 0.033 else ((nowNs - lastNs) / 1e9).coerceIn(0.0, 0.1)
      lastNs = nowNs
      if (paused) { lastNs = 0L; draw(w, h, OrientationHub.matrix); return false }
      if (!still) time = (time + dt) % 1000.0
      val m = OrientationHub.matrix

      if (still) {
        // Remove animations: end states only, and a wave's end state is that it has gone
        coverage.forEach { it.jump(it.target) }
        amount.jump(amount.target); alarm.jump(alarm.target); glint.jump(glint.target)
        waveStrength.jump(0.0)
        pendingWave = null
      } else {
        pendingWave?.let { p -> if (m != null) { startWave(p, m); pendingWave = null } }
        coverage.forEach { it.step(dt) }
        amount.step(dt); alarm.step(dt); glint.step(dt); waveWidth.step(dt); waveStrength.step(dt)
      }
      draw(w, h, m)
      if (settle > 0) settle--
      else if (heatLevel == 0 && !slow && surface.frameMs > SLOW_MS) {
        slow = true
        surface.setQuality(PX_PER_DP_SLOW)
      }
      val busy = visible() || pendingWave != null || amount.moving || coverage.any { it.moving } || glint.moving
      if (!busy) lastNs = 0L
      return busy
    }

    private fun scanShows() = amount.x > 0.002 && coverage.any { it.x < 0.97 }
    private fun visible() = scanShows() || waveStrength.x > 0.01 || glint.x > 0.002

    /** dp for each unit of tan(angle): how the centre-cropped preview shows the frame (GlintView.fitPreview). */
    private fun focalDp(): Double {
      val vw = width / density
      val vh = height / density
      return if (focalPx > 0 && frameW > 0 && frameH > 0) focalPx * max(vw / frameW, vh / frameH) else 500.0 * vw / 393.0
    }

    private fun startWave(p: WaveRecord, m: FloatArray) {
      val b = p.bearing
      waveDir = if (b != null) direction(b, p.elevation ?: 0.0) else {
        // the shutter: middle of the screen, 104 dp above the bottom
        val f = focalDp()
        val dy = -(height / density / 2 - 104.0) / f
        val v = DoubleArray(3) { r -> m[r * 3 + 1] * dy - m[r * 3 + 2] }
        val n = sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        DoubleArray(3) { v[it] / n }
      }
      waveWidth.start(0.0, WAVE_REACH_DP)
      waveStrength.start(p.strength.coerceIn(0.0, 2.0), 0.0)
    }

    private fun draw(w: Int, h: Int, m: FloatArray?) {
      GLES30.glViewport(0, 0, w, h)
      GLES30.glClearColor(0f, 0f, 0f, 0f)
      GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
      val p = program ?: return
      if (m == null || !visible() || width == 0 || height == 0) return
      val vw = width / density
      val vh = height / density
      val f = focalDp()
      // about 11 dp a cell, and a whole number of cells round the horizon so the circle closes
      val cells = (2 * PI * f / 10.75).roundToInt().coerceIn(24, 4000)
      p.use()
      GLES30.glBindVertexArray(vao)
      GLES30.glDisable(GLES30.GL_BLEND)
      p.set("Px", w.toDouble(), h.toDouble())
      p.set("Vw", vw, vh)
      p.set("Fo", f)
      p.set("Nc", cells.toDouble())
      p.set("T", time)
      p.set("St", start)
      p.set("Sl", if (still) 1.0 else 0.0)
      p.set("Lq", if (scanShows()) amount.x.coerceIn(0.0, 1.0) else 0.0)
      p.set("La", max(0.0, waveStrength.x))
      p.set("Lw", waveWidth.x)
      p.set("Al", alarm.x.coerceIn(0.0, 1.0))
      p.set("Wv", waveDir[0], waveDir[1], waveDir[2])
      // OrientationHub's matrix is row-major, so OpenGL has to flip it
      GLES30.glUniformMatrix3fv(p.at("Rm"), 1, true, m, 0)
      for (i in 0 until 72) cv[i] = coverage[i].x.toFloat()
      p.set("Cv", cv)

      val g = glintDir
      val d = DoubleArray(3) { m[it] * g[0] + m[3 + it] * g[1] + m[6 + it] * g[2] } // R^T g
      val front = -d[2]
      if (front > 0.2) {
        p.set("Gp", vw / 2 + f * d[0] / front, vh / 2 - f * d[1] / front)
        p.set("Gl", glint.x.coerceIn(0.0, 1.0))
      } else p.set("Gl", 0.0)
      GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    }
  }

  companion object {
    private const val PX_PER_DP = 1.25f
    private const val PX_PER_DP_SLOW = 0.8f
    /** 30 a second at most: just under two 60 Hz screen refreshes. */
    private const val MIN_FRAME_NS = 31_000_000L
    /** Warm: 15 a second, just under four refreshes. */
    private const val MIN_FRAME_NS_WARM = 64_000_000L
    private const val SLOW_MS = 48.0
    private const val SETTLE_FRAMES = 30
    private const val WAVE_REACH_DP = 900.0

    /** World unit vector (x east, y north, z up), the same convention as OrientationTracker. */
    private fun direction(bearing: Double, elevation: Double): DoubleArray {
      val b = Math.toRadians(bearing)
      val e = Math.toRadians(elevation)
      return doubleArrayOf(cos(e) * sin(b), cos(e) * cos(b), sin(e))
    }
  }
}

/** One triangle that covers the view. */
internal const val LIQUID_VERT = """#version 300 es
precision highp float;precision highp int;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}"""

/**
 * Names follow the handoff shader. Changes: no camera, so the see-through colour uses a fixed brightness and nothing is
 * bent; rows of cells hold fewer cells towards the ceiling and floor, so they stay round; the noise repeats round the
 * circle, so there is no seam behind you. Output is premultiplied.
 */
internal const val LIQUID_FRAG = """#version 300 es
precision highp float;precision highp int;
uniform vec2 Px,Vw,Gp;uniform float Fo,Nc,T,St,Sl,Lq,Lw,La,Al,Gl;uniform vec3 Wv;uniform mat3 Rm;uniform float Cv[72];out vec4 O;
const float TAU=6.2831853;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p,float per){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);float a=mod(i.x,per),b=mod(i.x+1.,per);
 return mix(mix(h1(vec2(a,i.y)),h1(vec2(b,i.y)),f.x),mix(h1(vec2(a,i.y+1.)),h1(vec2(b,i.y+1.)),f.x),f.y);}
float cov(float lon){float x=fract(lon/TAU+2.)*72.;int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;float f=fract(x);
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
float per(float s){return max(2.,floor(Nc*s+.5));}
float en(float u,float row,vec3 dir){float e=0.;
 if(Lq>.001){float a=per(.09),b=per(.21),c=per(.07);float lon=u*TAU-St+(ns(vec2(u*a+3.,row*.09+3.),a)-.5)*.55;
  float n=ns(vec2(u*b+T*.22,row*.21-T*.13),b),m=ns(vec2(u*c-T*.1,row*.07-T*.17),c);
  e=Lq*(1.-smoothstep(.12,.95,cov(lon)+(n-.5)*.5))*(.24+1.25*n*m);}
 if(La>.001){float d=Fo*acos(clamp(dot(dir,Wv),-1.,1.)),p=(d-Lw)/46.,q=(d-Lw+90.)/70.;float w=exp(-p*p)+.5*exp(-q*q);
  float a=per(.35);e+=La*w*(.55+.8*ns(vec2(u*a+T*.6,row*.35+T*.6),a));}
 return e;}
void main(){vec2 q=vec2(gl_FragCoord.x,Px.y-gl_FragCoord.y)/Px*Vw;vec3 gc=mix(vec3(.13,.93,.55),vec3(1.,.36,.20),Al);
 vec3 c=vec3(0);float A=0.;
 if(Lq+La>.001){
  vec3 w=normalize(Rm*vec3((q.x-Vw.x*.5)/Fo,(Vw.y*.5-q.y)/Fo,-1.));float lon=atan(w.x,w.y),lat=asin(clamp(w.z,-1.,1.));
  if(Sl>.5){A=.34*Lq*(1.-smoothstep(.12,.95,cov(lon-St)));c=gc*.8*A;}
  else{float Pn=TAU/Nc,ry=-lat/Pn,by=floor(ry),u0=fract(lon/TAU+1.),fld=0.;vec2 gr=vec2(0);
   for(int y=-1;y<=1;y++){float r=by+float(y),la=-(r+.5)*Pn,cl=cos(la);if(abs(la)>1.5607)continue;
    float n=max(3.,floor(Nc*cl+.5)),gx=u0*n,bx=floor(gx),wx=cl*Nc/n;
    for(int x=-1;x<=1;x++){float ix=bx+float(x);vec2 id=vec2(mod(ix,n),r);
     vec2 d=vec2((gx-ix-.5)*wx,ry-r-.5)-.24*vec2(sin(T*1.1+h1(id)*6.3),cos(T*.9+h1(id+7.)*6.3));
     float u=(ix+.5)/n,lo=u*TAU,e=en(u,r,vec3(cl*sin(lo),cl*cos(lo),sin(la)));
     float s=.60*min(e,1.25),k=dot(d,d)+.012,g=s*s/k;fld+=g;gr+=-2.*d*g/k;}}
   float a=smoothstep(.92,1.12,fld),rim=a*(1.-smoothstep(1.12,2.1,fld));
   if(a>.001){float top=1.-smoothstep(-1.,0.,normalize(gr+1e-4).y);A=a*(.50+.42*rim);
    c=(gc*(.78+.30*rim)+vec3(.75)*rim*rim*rim*top*.35)*A;}}}
 if(Gl>.001){vec2 d=q-Gp;float r=length(d);
  float s=exp(-r*r/16.)*1.4+exp(-r/9.)*.5+exp(-abs(d.y)*.9)*exp(-abs(d.x)/24.)*.5+exp(-abs(d.x)*1.2)*exp(-abs(d.y)/14.)*.3;
  c+=vec3(1.,.97,.9)*s*Gl*(.9+.1*sin(T*13.)*(1.-Sl));}
 c=min(c,vec3(1));A=max(A,max(c.r,max(c.g,c.b)));O=vec4(c,A);}"""
