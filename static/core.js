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

function drawCore(time) {
  if (intro.hidden) return;
  if (!coreStart) coreStart = time;
  const elapsed = reducedMotion.matches ? 0 : (time - coreStart) / 1000;
  const progress = flightStart ? Math.min((time - flightStart) / 1100, 1) : 0;
  const ease = progress * progress * (3 - 2 * progress);
  const radius = Math.min(coreWidth * 0.31, coreHeight * 0.24, 200);
  const centerX = coreWidth * 0.5;
  const centerY = coreHeight * 0.39;
  const rotation = elapsed * 0.22;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const tilt = 0.26 + Math.sin(elapsed * 0.3) * 0.06;
  const cosTilt = Math.cos(tilt);
  const sinTilt = Math.sin(tilt);

  coreContext.clearRect(0, 0, coreWidth, coreHeight);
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
    if (reducedMotion.matches) drawCore(performance.now());
  }
});
