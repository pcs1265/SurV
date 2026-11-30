import { createGlobe, createTexture } from './globe.mjs';
import { atmosphereRadius } from './atmosphere.mjs';
import { clamp, maxZoom, minZoom, planets, zoomBy } from './planets.mjs';

const byId = (id) => document.getElementById(id);
const canvas = byId('planet');
const stage = byId('stage');
const stars = byId('stars');
const detailsDialog = byId('details-dialog');
const context = canvas.getContext('2d');
const surface = document.createElement('canvas');
surface.width = surface.height = 448;
const renderGlobe = createGlobe(surface);
const textures = new Map();
const cards = new Map();
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
const startLongitude = .43;
const startLatitude = .21;
let selection = planets[0];
let longitude = startLongitude;
let latitude = startLatitude;
let zoom = 1;
let autoSpin = !motionPreference.matches;
const pointers = new Map();
let pinch;
let frame = null;
let lastRender;
let needsRender = true;

function getTexture(planet) {
  if (!textures.has(planet.id)) textures.set(planet.id, createTexture(planet));
  return textures.get(planet.id);
}

function appendText(parent, tag, value, className) {
  const item = document.createElement(tag);
  item.textContent = value;
  if (className) item.className = className;
  parent.append(item);
  return item;
}

function renderDetails(planet) {
  const details = byId('planet-details');
  const content = document.createDocumentFragment();
  appendText(content, 'div', planet.type, 'type-tag');
  appendText(content, 'p', planet.description, 'summary');
  const metrics = document.createElement('dl');
  metrics.className = 'metrics';
  for (const [label, value] of [['표면 중력', planet.gravity], ['평균 기온', planet.temperature], ['대기 조성', planet.air], ['자전 주기', planet.day]]) {
    const row = document.createElement('div');
    appendText(row, 'dt', label);
    appendText(row, 'dd', value);
    metrics.append(row);
  }
  content.append(metrics);
  appendText(content, 'h3', '확인된 자원');
  const resources = document.createElement('ul');
  resources.className = 'resources';
  for (const resource of planet.resources) appendText(resources, 'li', resource);
  content.append(resources);
  details.replaceChildren(content);
}

function selectPlanet(planet) {
  selection = planet;
  for (const [id, button] of cards) button.setAttribute('aria-pressed', String(id === planet.id));
  byId('viewer-title').textContent = planet.name;
  byId('planet-code').textContent = planet.code;
  byId('viewer-subtitle').textContent = planet.type;
  byId('readout-title').textContent = `${planet.name} · 행성 정보`;
  stage.closest('.game').style.setProperty('--planet-glow', `${planet.atmosphere}28`);
  canvas.setAttribute('aria-label', `${planet.name} 행성 지형`);
  renderDetails(planet);
  resetView();
}

function queueRender() {
  if (frame === null) frame = requestAnimationFrame(draw);
}

function invalidate() {
  needsRender = true;
  queueRender();
}

function fitCanvas(element) {
  const density = Math.min(window.devicePixelRatio || 1, 2);
  element.width = Math.max(1, Math.round(element.clientWidth * density));
  element.height = Math.max(1, Math.round(element.clientHeight * density));
}

function draw(time) {
  frame = null;
  const spinning = autoSpin && pointers.size === 0 && !detailsDialog.open;
  const elapsed = lastRender === undefined ? 0 : time - lastRender;
  if (needsRender || (spinning && elapsed >= 40)) {
    if (spinning) longitude += Math.min(elapsed, 100) * .00016;
    lastRender = time;
    needsRender = false;
    const diameter = Math.min(canvas.width * .76, canvas.height * .79) * zoom * atmosphereRadius;
    renderGlobe(getTexture(selection), selection, longitude, latitude);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(surface, (canvas.width - diameter) / 2, (canvas.height - diameter) / 2, diameter, diameter);
  }
  if (spinning) queueRender();
}

function drawStars() {
  const starContext = stars.getContext('2d');
  fitCanvas(stars);
  const { width, height } = stars;
  let seed = 671;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const amount = Math.min(350, Math.max(90, Math.round(stars.clientWidth * stars.clientHeight / 2500)));
  for (let i = 0; i < amount; i++) {
    const x = random() * width;
    const y = random() * height;
    const brightness = random();
    starContext.fillStyle = `rgba(193, 215, 243, ${.18 + brightness * .62})`;
    starContext.beginPath();
    starContext.arc(x, y, (.45 + brightness ** 5 * .8) * width / Math.max(1, stars.clientWidth), 0, 2 * Math.PI);
    starContext.fill();
  }
}

function updateZoom(value) {
  if (zoom !== value) invalidate();
  zoom = value;
  byId('zoom-value').value = `${Math.round(zoom * 100)}%`;
  byId('zoom-out').disabled = zoom <= minZoom;
  byId('zoom-in').disabled = zoom >= maxZoom;
}

function resetView() {
  longitude = startLongitude;
  latitude = startLatitude;
  updateZoom(1);
  invalidate();
}

function setAutoSpin(enabled) {
  autoSpin = enabled;
  lastRender = undefined;
  byId('auto-spin').setAttribute('aria-pressed', String(enabled));
  invalidate();
}

byId('planet-count').textContent = `${planets.length}개`;
for (const planet of planets) {
  const button = document.createElement('button');
  button.className = 'planet-card';
  button.type = 'button';
  const thumbnail = document.createElement('canvas');
  thumbnail.width = thumbnail.height = 86;
  thumbnail.setAttribute('aria-hidden', 'true');
  createGlobe(thumbnail)(getTexture(planet), planet, startLongitude, startLatitude);
  const label = document.createElement('span');
  appendText(label, 'strong', planet.name);
  appendText(label, 'small', planet.type);
  button.append(thumbnail, label);
  button.addEventListener('click', () => selectPlanet(planet));
  cards.set(planet.id, button);
  byId('planet-list').append(button);
}

byId('zoom-in').addEventListener('click', () => updateZoom(zoomBy(zoom, .1)));
byId('zoom-out').addEventListener('click', () => updateZoom(zoomBy(zoom, -.1)));
byId('reset-view').addEventListener('click', resetView);
byId('auto-spin').addEventListener('click', () => setAutoSpin(!autoSpin));
motionPreference.addEventListener('change', (event) => setAutoSpin(!event.matches));
byId('open-details').addEventListener('click', () => detailsDialog.showModal());
detailsDialog.addEventListener('close', () => {
  lastRender = undefined;
  invalidate();
});
detailsDialog.addEventListener('click', (event) => {
  if (event.target !== detailsDialog) return;
  const { left, top, right, bottom } = detailsDialog.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
    detailsDialog.close();
  }
});

canvas.addEventListener('wheel', (event) => {
  if (event.ctrlKey || !event.deltaY) return;
  const next = zoomBy(zoom, event.deltaY > 0 ? -.05 : .05);
  if (next === zoom) return;
  event.preventDefault();
  updateZoom(next);
}, { passive: false });

function pinchDistance() {
  const [first, second] = pointers.values();
  return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
}

canvas.addEventListener('pointerdown', (event) => {
  if (pointers.size >= 2 || event.button !== 0) return;
  if (pointers.size === 1 && (event.pointerType !== 'touch' || pointers.values().next().value.type !== 'touch')) return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
  canvas.setPointerCapture(event.pointerId);
  if (pointers.size === 2) pinch = { distance: pinchDistance(), zoom };
  canvas.classList.add('dragging');
});

canvas.addEventListener('pointermove', (event) => {
  const point = pointers.get(event.pointerId);
  if (!point) return;
  const dx = event.clientX - point.x;
  const dy = event.clientY - point.y;
  point.x = event.clientX;
  point.y = event.clientY;
  if (pinch) {
    updateZoom(zoomBy(0, pinch.zoom * pinchDistance() / pinch.distance));
    return;
  }
  const sensitivity = 3 / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
  longitude -= dx * sensitivity;
  latitude = clamp(latitude - dy * sensitivity, -1.45, 1.45);
  invalidate();
});

function releasePointer(event) {
  if (!pointers.delete(event.pointerId)) return;
  pinch = undefined;
  if (pointers.size) return;
  lastRender = undefined;
  canvas.classList.remove('dragging');
  invalidate();
}

for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(event, releasePointer);
}

canvas.addEventListener('keydown', (event) => {
  switch (event.key) {
    case 'ArrowLeft': longitude -= .16; break;
    case 'ArrowRight': longitude += .16; break;
    case 'ArrowUp': latitude = clamp(latitude - .16, -1.45, 1.45); break;
    case 'ArrowDown': latitude = clamp(latitude + .16, -1.45, 1.45); break;
    default: return;
  }
  event.preventDefault();
  invalidate();
});

const observer = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (target === stage) {
      fitCanvas(canvas);
      const orbit = Math.min(stage.clientWidth * .83, stage.clientHeight * .86);
      stage.style.setProperty('--orbit-size', `${orbit}px`);
      invalidate();
    } else {
      drawStars();
    }
  }
});
observer.observe(stage);
observer.observe(stars);
setAutoSpin(autoSpin);
selectPlanet(selection);
