// ── Confetti ─────────────────────────────────────────────────────────────────
// A button's click effect: a burst of paper from where it was clicked, on a
// canvas of its own that goes away when the last piece has fallen.

const COLORS = ["#e16259", "#e9a23b", "#f2c94c", "#4dab9a", "#529cca", "#9a6dd7", "#e255a1"];
const COUNT = 90;

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  turn: number;
  spin: number;
  sway: number;
  color: string;
}

export function confetti(from: DOMRect): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const scale = Math.min(2, devicePixelRatio || 1);
  canvas.className = "kv-confetti";
  canvas.width = innerWidth * scale;
  canvas.height = innerHeight * scale;
  ctx.scale(scale, scale);
  document.body.append(canvas);
  const pieces = Array.from({ length: COUNT }, (): Piece => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const speed = 420 + Math.random() * 520;
    return {
      x: from.left + from.width / 2 + (Math.random() - 0.5) * from.width * 0.6,
      y: from.top + from.height / 2,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 5,
      h: 3 + Math.random() * 4,
      turn: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 14,
      sway: Math.random() * Math.PI * 2,
      color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
    };
  });
  let last = performance.now();
  const started = last;
  const frame = (now: number) => {
    const dt = Math.min(0.04, (now - last) / 1000);
    last = now;
    const age = (now - started) / 1000;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalAlpha = Math.max(0, Math.min(1, (3.2 - age) / 0.8));
    let left = 0;
    for (const p of pieces) {
      p.vx *= 1 - 1.6 * dt;
      p.vy = p.vy * (1 - 1.1 * dt) + 900 * dt;
      p.x += (p.vx + Math.sin(age * 5 + p.sway) * 28) * dt;
      p.y += p.vy * dt;
      p.turn += p.spin * dt;
      if (p.y > innerHeight + 20) continue;
      left++;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.turn);
      ctx.scale(1, Math.cos(p.turn * 1.7)); // it flutters
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (left && age < 3.2) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
