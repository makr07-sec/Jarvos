// Canvas orb renderer — a faithful port of the interactive reference in
// handoff/Design/JarvOS App.dc.html (constants, gradients, and motion values
// unchanged). Additions over the reference: a real audio level input and the
// spec's prefers-reduced-motion path (continuous motion → slow cross-fades).

import type { OrbState } from "../types";
import { ORB_PALETTE, type Rgb } from "./palette";

interface Particle {
  a: number;
  baseRad: number;
  spd: number;
  sz: number;
  ph: number;
}

interface RenderColor {
  inner: Rgb;
  mid: Rgb;
  outer: Rgb;
  glow: Rgb;
}

const rgb = (a: Rgb) => `rgb(${a[0] | 0},${a[1] | 0},${a[2] | 0})`;
const rgba = (a: Rgb, al: number) => `rgba(${a[0] | 0},${a[1] | 0},${a[2] | 0},${al})`;

export class OrbRenderer {
  private col: RenderColor = {
    inner: [191, 238, 245],
    mid: [63, 180, 207],
    outer: [26, 108, 158],
    glow: [41, 182, 216],
  };
  private scale = 1;
  private glow = 0.5;
  private ring = 0;
  private spin = 0;
  private energy = 0;
  private micSmooth = 0;
  private micLvl = 0;
  private jx = 0;

  private target = { scale: 1, glow: 0.5, ring: 0, energy: 0.1, ringSpeed: 0.1 };
  private state: OrbState = "idle";
  private t = 0;
  private bloomT = -999;
  private jitterT = -999;
  private particles: Particle[] = [];

  reducedMotion = false;

  constructor() {
    for (let i = 0; i < 70; i++) {
      this.particles.push({
        a: Math.random() * Math.PI * 2,
        baseRad: 0.6 + Math.random() * 1.7,
        spd: 0.1 + Math.random() * 0.5,
        sz: 0.6 + Math.random() * 1.8,
        ph: Math.random() * Math.PI * 2,
      });
    }
  }

  setState(s: OrbState): void {
    this.state = s;
    const T = this.target;
    const set = (scale: number, glow: number, ring: number, energy: number, ringSpeed: number) => {
      T.scale = scale;
      T.glow = glow;
      T.ring = ring;
      T.energy = energy;
      T.ringSpeed = ringSpeed;
    };
    // Values verbatim from the design reference's setState0().
    switch (s) {
      case "idle":
        set(1.0, 0.5, 0.0, 0.1, 0.1);
        break;
      case "wake":
        set(1.14, 1.0, 0.5, 0.7, 0.6);
        this.bloomT = this.t;
        break;
      case "listening":
        set(1.04, 0.85, 1.0, 0.5, 0.5);
        break;
      case "thinking":
        set(0.94, 0.7, 0.0, 1.0, 1.6);
        break;
      case "executing":
        set(1.02, 0.95, 0.0, 1.0, 2.6);
        break;
      case "speaking":
        set(1.0, 0.9, 0.8, 0.6, 0.4);
        break;
      case "success":
        set(1.12, 1.0, 0.4, 0.5, 0.5);
        this.bloomT = this.t;
        break;
      case "error":
        set(1.0, 0.7, 0.0, 0.4, 0.3);
        this.jitterT = this.t;
        break;
      case "awaiting":
        set(1.0, 0.6, 0.6, 0.3, 0.18);
        break;
    }
  }

  /** Advance animation. `level` is the live mic (Listening) or TTS envelope
   *  (Speaking) amplitude, 0..1. */
  update(dt: number, level: number): void {
    this.t += dt;
    const T = this.target;
    const c = ORB_PALETTE[this.state];
    const k = 1 - Math.pow(0.0001, dt);
    const lerp = (a: number, b: number) => a + (b - a) * k;

    (["inner", "mid", "outer", "glow"] as const).forEach((key) => {
      for (let i = 0; i < 3; i++) this.col[key][i] = lerp(this.col[key][i], c[key][i]);
    });

    const s = this.state;
    let breath: number;
    if (s === "listening" || s === "speaking") {
      this.micSmooth = this.micSmooth * 0.8 + level * 0.2;
      breath = this.micSmooth * (s === "listening" ? 0.1 : 0.08);
    } else if (s === "idle") breath = Math.sin(this.t * 0.9) * 0.03;
    else if (s === "thinking") breath = Math.sin(this.t * 2.2) * 0.02;
    else if (s === "awaiting") breath = Math.sin(this.t * 1.1) * 0.035;
    else breath = Math.sin(this.t * 2.4) * 0.02;

    let bloom = 0;
    const bt = this.t - this.bloomT;
    if (bt >= 0 && bt < 0.6) bloom = Math.sin((bt / 0.6) * Math.PI) * 0.16;

    if (this.reducedMotion) {
      // §6.3: continuous scale/shake motion becomes opacity/color cross-fade.
      breath = 0;
      bloom = 0;
    }

    this.scale += (T.scale + breath + bloom - this.scale) * k;
    this.glow += (T.glow - this.glow) * k;
    this.ring += (T.ring - this.ring) * k;
    this.energy += (T.energy - this.energy) * k;
    if (!this.reducedMotion) this.spin += T.ringSpeed * dt;

    this.micLvl =
      s === "listening" || s === "speaking" ? this.micSmooth : this.micLvl * 0.9;

    let jx = 0;
    const jt = this.t - this.jitterT;
    if (s === "error" && jt >= 0 && jt < 0.5 && !this.reducedMotion) {
      jx = Math.sin(jt * 55) * (1 - jt / 0.5) * 7;
    }
    this.jx = jx;
  }

  draw(ctx: CanvasRenderingContext2D, W: number, H: number): void {
    ctx.clearRect(0, 0, W, H);
    const cx = W / 2 + this.jx;
    const cy = H * 0.42;
    const base = Math.min(W, H) * 0.115;
    const R = base * this.scale;
    const C = this.col;

    // Outer volumetric glow.
    const gR = R * 3.4;
    const gg = ctx.createRadialGradient(cx, cy, R * 0.4, cx, cy, gR);
    gg.addColorStop(0, rgba(C.glow, 0.42 * this.glow));
    gg.addColorStop(0.35, rgba(C.glow, 0.14 * this.glow));
    gg.addColorStop(1, rgba(C.glow, 0));
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(cx, cy, gR, 0, Math.PI * 2);
    ctx.fill();

    // Particle field.
    ctx.save();
    for (const p of this.particles) {
      if (!this.reducedMotion) p.a += p.spd * (0.2 + this.energy * 0.9) * 0.016;
      const wob = this.reducedMotion ? 0 : Math.sin(this.t * 0.8 + p.ph) * 0.06;
      const rad = (p.baseRad + wob) * (1 + this.energy * 0.15);
      const px = cx + Math.cos(p.a) * R * rad;
      const py = cy + Math.sin(p.a) * R * rad;
      const al = (0.12 + 0.4 * this.energy) * (0.5 + 0.5 * Math.sin(this.t * 1.5 + p.ph));
      ctx.fillStyle = rgba(C.mid, Math.max(0, al));
      ctx.beginPath();
      ctx.arc(px, py, p.sz, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Reactive waveform ring (Listening / Speaking / Wake echo).
    if (this.ring > 0.02) {
      const segs = 72;
      const ringR = R * 1.5;
      const amp = R * 0.3 * (0.25 + this.micLvl * 2.2);
      ctx.save();
      ctx.lineWidth = Math.max(1.5, R * 0.045);
      ctx.strokeStyle = rgba(C.glow, 0.85 * this.ring);
      ctx.shadowColor = rgba(C.glow, 0.9 * this.ring);
      ctx.shadowBlur = R * 0.5;
      ctx.beginPath();
      for (let i = 0; i <= segs; i++) {
        const ang = (i / segs) * Math.PI * 2 + this.spin;
        const n = this.reducedMotion
          ? 0
          : Math.sin(i * 0.7 + this.t * 6) * 0.5 + Math.sin(i * 1.9 - this.t * 4) * 0.5;
        const rr = ringR + n * amp * this.ring;
        const x = cx + Math.cos(ang) * rr;
        const y = cy + Math.sin(ang) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Thinking: two counter-rotating arcs. Executing: single fast progress arc.
    if (this.state === "thinking" || this.state === "executing") {
      const arcs = this.state === "executing" ? 1 : 2;
      ctx.save();
      ctx.lineCap = "round";
      for (let a = 0; a < arcs; a++) {
        const rr = R * (1.42 + a * 0.22);
        const dir = a % 2 === 0 ? 1 : -1;
        const off = this.reducedMotion
          ? a * 2.1
          : this.t * (this.state === "executing" ? 5 : 2.2 + a) * dir;
        ctx.lineWidth = Math.max(2, R * 0.05);
        ctx.strokeStyle = rgba(C.glow, 0.9);
        ctx.shadowColor = rgba(C.glow, 0.8);
        ctx.shadowBlur = R * 0.4;
        ctx.beginPath();
        ctx.arc(cx, cy, rr, off, off + (this.state === "executing" ? 1.6 : 1.1));
        ctx.stroke();
      }
      ctx.restore();
    }

    // Awaiting: thin dashed "open question" ring.
    if (this.state === "awaiting") {
      ctx.save();
      ctx.setLineDash([R * 0.12, R * 0.16]);
      ctx.lineWidth = Math.max(1, R * 0.03);
      ctx.strokeStyle = rgba(C.glow, 0.5);
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.45, this.spin, this.spin + Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Core orb.
    const og = ctx.createRadialGradient(cx - R * 0.32, cy - R * 0.36, R * 0.05, cx, cy, R);
    og.addColorStop(0, rgb(C.inner));
    og.addColorStop(0.32, rgb(C.mid));
    og.addColorStop(0.82, rgb(C.outer));
    og.addColorStop(1, rgba(C.outer, 0.92));
    ctx.save();
    ctx.shadowColor = rgba(C.glow, 0.8 * this.glow);
    ctx.shadowBlur = R * 0.9;
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Inner shadow rim for volume.
    const rim = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
    rim.addColorStop(0, "rgba(0,0,0,0)");
    rim.addColorStop(1, rgba(C.outer, 0.55));
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Specular highlight.
    const hl = ctx.createRadialGradient(cx - R * 0.34, cy - R * 0.4, 1, cx - R * 0.34, cy - R * 0.4, R * 0.6);
    hl.addColorStop(0, "rgba(255,255,255,0.85)");
    hl.addColorStop(0.5, "rgba(255,255,255,0.12)");
    hl.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = hl;
    ctx.beginPath();
    ctx.arc(cx - R * 0.32, cy - R * 0.36, R * 0.55, 0, Math.PI * 2);
    ctx.fill();
  }
}
