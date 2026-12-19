const intro = document.querySelector("#intro");
const coreCanvas = document.querySelector("#core-canvas");
const coreContext = coreCanvas.getContext("2d");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const particles = Array.from({ length: 1700 }, (_, index) => {
  const height = 1 - (index / 1699) * 2;
  const angle = index * Math.PI * (3 - Math.sqrt(5));
  const ring = Math.sqrt(1 - height * height);
  const scatter = 0.89 + ((index * 37) % 101) / 920;
  return {
    x: Math.cos(angle) * ring * scatter,
    y: height * scatter,
    z: Math.sin(angle) * ring * scatter,
    phase: index * 2.399,
    size: 0.7 + ((index * 17) % 13) / 15,
    hue: 198 + ((index * 13) % 75),
  };
});

const starField = Array.from({ length: 150 }, (_, index) => {
  const seed = Math.sin(index * 12.9898 + 4.1414) * 43758.5453;
  const seed2 = Math.sin(index * 78.233 + 1.618) * 12543.853;
  return {
    x: seed - Math.floor(seed),
    y: seed2 - Math.floor(seed2),
    size: 0.5 + ((index * 29) % 11) / 10,
    phase: index * 1.77,
    speed: 0.35 + ((index * 7) % 9) / 12,
  };
});

const orbitPaths = [
  {
    rx: 1.46,
    ry: 0.44,
    tilt: -0.34,
    speed: 0.22,
    phase: 0.5,
    color: "173, 167, 255",
  },
  {
    rx: 1.2,
    ry: 0.36,
    tilt: 0.56,
    speed: -0.3,
    phase: 2.3,
    color: "125, 170, 255",
  },
  {
    rx: 1.68,
    ry: 0.5,
    tilt: 0.12,
    speed: 0.15,
    phase: 4.1,
    color: "114, 218, 177",
  },
];

let coreFrame = 0;
let coreWidth = 0;
let coreHeight = 0;
let coreStart = 0;
let flightStart = 0;
let destinations = [];

function sizeCore() {
  coreWidth = window.innerWidth;
  coreHeight = window.innerHeight;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  coreCanvas.width = Math.round(coreWidth * scale);
  coreCanvas.height = Math.round(coreHeight * scale);
  coreContext.setTransform(scale, 0, 0, scale, 0, 0);
}

function coreLayout() {
  if (coreWidth > 1020) {
    return {
      x: coreWidth * 0.72,
      y: coreHeight * 0.5,
      radius: Math.min(coreWidth * 0.2, coreHeight * 0.27, 240),
    };
  }
  if (coreHeight <= 640 && coreWidth > coreHeight) {
    return {
      x: coreWidth * 0.5,
      y: coreHeight * 0.42,
      radius: Math.min(coreWidth * 0.13, coreHeight * 0.21, 120),
    };
  }
  return {
    x: coreWidth * 0.5,
    y: coreHeight * 0.26,
    radius: Math.min(coreWidth * 0.34, coreHeight * 0.17, 180),
  };
}

function drawCoreBackdrop(ctx, layout, elapsed, progress) {
  const { x: centerX, y: centerY, radius } = layout;
  const fade = Math.max(0, 1 - progress * 1.15);

  /* Звёзды */
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const star of starField) {
    const twinkle = 0.55 + 0.45 * Math.sin(elapsed * star.speed + star.phase);
    const alpha = (0.18 + 0.5 * twinkle) * fade;
    if (alpha <= 0.01) continue;
    ctx.fillStyle = `rgba(207, 211, 255, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(
      star.x * coreWidth,
      star.y * coreHeight,
      star.size * (0.8 + 0.35 * twinkle),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  /* Мягкое гало вокруг сферы */
  const haloRadius = radius * (1.95 + 0.06 * Math.sin(elapsed * 0.8));
  const halo = ctx.createRadialGradient(
    centerX,
    centerY,
    radius * 0.12,
    centerX,
    centerY,
    haloRadius,
  );
  halo.addColorStop(0, `rgba(99, 102, 241, ${(0.32 * fade).toFixed(3)})`);
  halo.addColorStop(0.42, `rgba(87, 89, 204, ${(0.14 * fade).toFixed(3)})`);
  halo.addColorStop(0.72, `rgba(76, 57, 140, ${(0.05 * fade).toFixed(3)})`);
  halo.addColorStop(1, "rgba(76, 57, 140, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(centerX, centerY, haloRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  /* Орбиты (линии) */
  const orbitScale = 1 + easeOutCubic(progress) * 0.1;
  ctx.save();
  for (const orbit of orbitPaths) {
    const alpha = 0.17 * Math.max(0, 1 - progress);
    if (alpha <= 0.005) continue;
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(orbit.tilt);
    ctx.strokeStyle = `rgba(${orbit.color}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(
      0,
      0,
      radius * orbit.rx * orbitScale,
      radius * orbit.ry * orbitScale,
      0,
      0,
      Math.PI * 2,
    );
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawCoreSatellites(ctx, layout, elapsed, progress) {
  const { x: centerX, y: centerY, radius } = layout;
  const fade = Math.max(0, 1 - progress * 1.05);
  if (fade <= 0.01) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const orbit of orbitPaths) {
    const angle = elapsed * orbit.speed + orbit.phase;
    const lx = Math.cos(angle) * radius * orbit.rx;
    const ly = Math.sin(angle) * radius * orbit.ry;
    const cos = Math.cos(orbit.tilt);
    const sin = Math.sin(orbit.tilt);
    const px = centerX + lx * cos - ly * sin;
    const py = centerY + lx * sin + ly * cos;
    const pulse = 0.75 + 0.25 * Math.sin(elapsed * 2.4 + orbit.phase);
    const glow = ctx.createRadialGradient(px, py, 0, px, py, 13);
    glow.addColorStop(0, `rgba(${orbit.color}, ${(0.55 * fade * pulse).toFixed(3)})`);
    glow.addColorStop(1, `rgba(${orbit.color}, 0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(px, py, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.9 * fade * pulse).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(px, py, 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function easeOutCubic(value) {
  const rest = 1 - value;
  return 1 - rest * rest * rest;
}

function drawCore(time) {
  if (intro.hidden) return;
  if (!coreStart) coreStart = time;
  const elapsed = reducedMotion.matches ? 0 : (time - coreStart) / 1000;
  const progress = flightStart ? Math.min((time - flightStart) / 1100, 1) : 0;
  const ease = progress * progress * (3 - 2 * progress);
  const layout = coreLayout();
  const radius = layout.radius;
  const centerX = layout.x;
  const centerY = layout.y;
  const rotation = elapsed * 0.22;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const tilt = 0.26 + Math.sin(elapsed * 0.3) * 0.06;
  const cosTilt = Math.cos(tilt);
  const sinTilt = Math.sin(tilt);

  coreContext.clearRect(0, 0, coreWidth, coreHeight);
  drawCoreBackdrop(coreContext, layout, elapsed, progress);

  for (let index = 0; index < particles.length; index++) {
    const particle = particles[index];
    const x = particle.x * cos + particle.z * sin;
    const z = particle.z * cos - particle.x * sin;
    const y = particle.y * cosTilt - z * sinTilt;
    const depth = particle.y * sinTilt + z * cosTilt;
    const perspective = 1 / (1.12 - depth * 0.14);
    let px = centerX + x * radius * perspective;
    let py = centerY + y * radius * perspective;
    let opacity =
      (0.25 + (depth + 1) * 0.33) *
      (0.78 + 0.22 * Math.sin(elapsed * 2 + particle.phase));
    if (progress && destinations.length) {
      const destination = destinations[index % destinations.length];
      const bend = Math.sin(progress * Math.PI) * (index % 2 ? 1 : -1) * 45;
      px += (destination.x - px) * ease + bend;
      py += (destination.y - py) * ease - Math.abs(bend);
      opacity *= 1 - progress;
    }
    coreContext.beginPath();
    coreContext.fillStyle = `hsla(${particle.hue}, 77%, ${48 + depth * 10}%, ${Math.max(0, opacity)})`;
    coreContext.arc(
      px,
      py,
      Math.max(0.35, particle.size * perspective * (1 - progress * 0.5)),
      0,
      Math.PI * 2,
    );
    coreContext.fill();
  }

  drawCoreSatellites(coreContext, layout, elapsed, progress);

  if (progress >= 1) {
    hideIntro();
    return;
  }
  if (!reducedMotion.matches || flightStart)
    coreFrame = requestAnimationFrame(drawCore);
}

function showIntro() {
  cancelAnimationFrame(coreFrame);
  coreStart = 0;
  flightStart = 0;
  intro.classList.remove("leaving");
  intro.hidden = false;
  sizeCore();
  coreFrame = requestAnimationFrame(drawCore);
}

function hideIntro() {
  cancelAnimationFrame(coreFrame);
  intro.hidden = true;
  intro.classList.remove("leaving");
  flightStart = 0;
}

document.querySelector("#open-board").addEventListener("click", () => {
  if (flightStart) return;
  if (reducedMotion.matches) {
    hideIntro();
    return;
  }
  destinations = Array.from(document.querySelectorAll(".column"), (column) => {
    const rect = column.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: Math.min(coreHeight - 20, rect.top + 55),
    };
  });
  flightStart = performance.now();
  intro.classList.add("leaving");
  cancelAnimationFrame(coreFrame);
  coreFrame = requestAnimationFrame(drawCore);
});

window.addEventListener("resize", () => {
  if (!intro.hidden) {
    sizeCore();
    if (reducedMotion.matches) {
      coreStart = 0;
      drawCore(performance.now());
    }
  }
});
