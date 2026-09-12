/**
 * a.123 - the Voice tab's face: a deforming field of luminous filaments with
 * spring-based voice response, drawn on a 2D canvas. Ported from the Owner's
 * "Presence" concept (the same face a companion app wears) so the hub's
 * voice has a place to live now that the corner orb is gone.
 *
 * The scene knows nothing about audio engines. Feed it `setLevel()` with the
 * microphone loudness (0..1) while the Owner talks, flip `speaking` while ATLAS
 * answers (it animates a synthetic voice pattern), and `thinking` while a reply
 * is being prepared (a slow breathing pulse). Pure class, no React, so it can
 * be unit-tested without a DOM if ever needed.
 */

const TAU = Math.PI * 2;

export class PresenceScene {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private bloom = document.createElement("canvas");
  private bctx = this.bloom.getContext("2d")!;
  private orbBox: () => { top: number; height: number };
  private raf = 0;
  private w = 0;
  private h = 0;
  private lastTime = 0;
  private clock = 0;
  private level = 0;
  private target = 0;
  private lastLevelAt = 0;
  private energy = 0;
  private velocity = 0;
  private pointerX = 0;
  private pointerY = 0;
  private driftX = 0;
  private driftY = 0;
  private stars = Array.from({ length: 70 }, () => [Math.random(), Math.random(), Math.random()] as const);
  effects = true;
  speaking = false;
  thinking = false;
  /** Called every frame with the smoothed level, for the signal bars. */
  onFrame: ((level: number, t: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, orbBox: () => { top: number; height: number }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.orbBox = orbBox;
    this.resize();
    window.addEventListener("resize", this.resize);
    window.addEventListener("pointermove", this.onPointer);
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.resize);
    window.removeEventListener("pointermove", this.onPointer);
  }

  /** Microphone loudness (RMS, roughly 0..0.3) while the Owner speaks. */
  setLevel(rms: number) {
    this.target = Math.min(1, rms * 6);
    this.lastLevelAt = performance.now();
  }

  private onPointer = (e: PointerEvent) => {
    this.pointerX = (e.clientX / window.innerWidth - 0.5) * 2;
    this.pointerY = (e.clientY / window.innerHeight - 0.5) * 2;
  };

  private resize = () => {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = this.w * dpr;
    this.canvas.height = this.h * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  private surface(lat: number, a: number, t: number, power: number): [number, number, number] {
    const c = Math.cos(lat);
    const x = c * Math.cos(a);
    const y = Math.sin(lat);
    const z = c * Math.sin(a);
    const n = Math.sin(x * 3.2 + y * 2.3 + t * 0.86) * Math.cos(z * 3.1 - y * 1.5 - t * 0.57);
    const n2 = Math.sin(y * 6.5 + z * 3.5 + t * 1.17) * Math.sin(x * 4.2 - z * 2.8 - t * 0.9);
    const swell = 1 + (0.16 + power * 0.22) * n + (0.045 + power * 0.075) * n2;
    let xx = x * swell;
    let yy = y * swell;
    const zz = z * swell;
    xx += 0.08 * Math.sin(y * 3 + t) * c;
    yy += 0.06 * Math.sin(x * 3 - t * 0.8) * c;
    const ry = t * 0.15;
    const rx = 0.25 + Math.sin(t * 0.23) * 0.17;
    const xr = xx * Math.cos(ry) + zz * Math.sin(ry);
    const zr = zz * Math.cos(ry) - xx * Math.sin(ry);
    return [xr, yy * Math.cos(rx) - zr * Math.sin(rx), zr * Math.cos(rx) + yy * Math.sin(rx)];
  }

  private frame = (ms: number) => {
    this.raf = requestAnimationFrame(this.frame);
    if (document.hidden) {
      this.lastTime = ms;
      return;
    }
    const dt = Math.min((ms - this.lastTime) / 1000 || 0.016, 0.04);
    this.lastTime = ms;
    if (performance.now() - this.lastLevelAt > 450) this.target = 0;
    let target = this.target;
    const s = ms / 1000;
    if (this.speaking) target = Math.max(target, 0.32 + 0.22 * Math.abs(Math.sin(s * 5.3)) + 0.12 * Math.sin(s * 13.7));
    else if (this.thinking) target = Math.max(target, 0.14 + Math.sin(s * 2.4) * 0.07);
    this.level += (target - this.level) * (1 - Math.exp(-dt * 13));
    this.velocity += (this.level - this.energy) * dt * 65;
    this.velocity *= Math.exp(-dt * 6.5);
    this.energy = Math.max(0, Math.min(1.3, this.energy + this.velocity * dt));
    const motion = this.effects;
    if (motion) this.clock += dt * (0.85 + this.energy * 0.8);
    const t = this.clock;
    const power = motion ? this.energy : this.energy * 0.1;
    this.driftX += (this.pointerX - this.driftX) * 0.025;
    this.driftY += (this.pointerY - this.driftY) * 0.025;

    const { ctx, w, h, bloom, bctx } = this;
    ctx.clearRect(0, 0, w, h);
    const box = this.orbBox();
    const R = Math.min(box.height * 0.3, w * 0.25, 195) * (1 + power * 0.12);
    const cx = w / 2 + (motion ? Math.sin(t * 0.6) * R * 0.05 + this.driftX * 10 : 0);
    const cy = box.top + box.height * 0.48 + (motion ? Math.sin(t * 1.25) * R * 0.09 + this.driftY * 7 - power * R * 0.055 : 0);

    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 2.8);
    halo.addColorStop(0, "#164f722b");
    halo.addColorStop(0.38, "#073c6721");
    halo.addColorStop(0.7, "#20205410");
    halo.addColorStop(1, "#00000000");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    if (this.effects) {
      for (const [x, y, sz] of this.stars) {
        ctx.fillStyle = `rgba(139,192,231,${0.1 + sz * 0.24})`;
        ctx.beginPath();
        ctx.arc(x * w + Math.sin(t * 0.1 + y * 8) * 9, (y * h + t * (1 + sz * 2)) % h, 0.4 + sz * 0.65, 0, TAU);
        ctx.fill();
      }
      ctx.save();
      ctx.translate(cx, box.top + box.height * 0.87);
      ctx.scale(1, 0.075);
      const floor = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.55);
      floor.addColorStop(0, "#53acdd29");
      floor.addColorStop(0.4, "#245ea51c");
      floor.addColorStop(1, "#00000000");
      ctx.fillStyle = floor;
      ctx.fillRect(-R * 2, -R * 2, R * 4, R * 4);
      ctx.restore();
    }

    const size = Math.ceil(R * 3.6);
    if (bloom.width !== size) {
      bloom.width = size;
      bloom.height = size;
    }
    bctx.clearRect(0, 0, size, size);
    const mid = size / 2;
    bctx.globalCompositeOperation = "lighter";
    const ribbons = w < 650 ? 48 : 68;
    const steps = w < 650 ? 130 : 180;
    for (let j = 0; j < ribbons; j++) {
      const lat = -Math.PI * 0.49 + (j / (ribbons - 1)) * Math.PI * 0.98;
      bctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * TAU;
        const p = this.surface(lat + 0.018 * Math.sin(a * 3 + t + j * 0.08), a, t, power);
        const perspective = 1 + p[2] * 0.12;
        const x = mid + p[0] * R * perspective;
        const y = mid + p[1] * R * perspective;
        if (i === 0) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      const hue = 185 + 38 * (j / ribbons) + 17 * Math.sin(j * 0.1 + t * 0.25);
      bctx.strokeStyle = `hsla(${hue},95%,${57 + 16 * Math.sin(j * 0.22) ** 2}%,${0.23 + Math.cos(lat) * 0.24})`;
      bctx.lineWidth = j % 7 === 0 ? 1.35 : 0.7;
      bctx.stroke();
    }
    if (this.effects) {
      for (let i = 0; i < 105; i++) {
        const a = i * 2.39996 + t * (0.045 + (i % 3) * 0.018);
        const lat = Math.asin((2 * (i + 0.5)) / 105 - 1);
        const p = this.surface(lat, a, t, power);
        const detach = 1.07 + Math.sin(i * 17 + t * 0.5) ** 8 * (0.18 + power * 0.32);
        bctx.fillStyle = i % 4 === 0 ? "#bedfffaa" : "#5abfff66";
        bctx.beginPath();
        bctx.arc(mid + p[0] * R * detach, mid + p[1] * R * detach, i % 9 === 0 ? 1.45 : 0.65, 0, TAU);
        bctx.fill();
      }
    }
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    if (this.effects) {
      ctx.filter = `blur(${Math.max(7, R * 0.065)}px)`;
      ctx.globalAlpha = 0.65 + power * 0.25;
      ctx.drawImage(bloom, cx - mid, cy - mid);
      ctx.filter = "blur(3px)";
      ctx.globalAlpha = 0.4;
      ctx.drawImage(bloom, cx - mid, cy - mid);
    }
    ctx.filter = "none";
    ctx.globalAlpha = 1;
    ctx.drawImage(bloom, cx - mid, cy - mid);
    ctx.restore();
    this.onFrame?.(this.level, t);
  };
}
