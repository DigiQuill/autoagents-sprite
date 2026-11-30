import * as THREE from './vendor/three.module.js';
import { spatialLayout } from './axis-layout.js';

const axisColors = { X: '#62d9ff', Y: '#ae93ff', Z: '#f192dd' };
const palette = {
  queued: '#aac3ed', working: '#71dfff', thinking: '#a692ff', delegated: '#68e5ff',
  tool: '#ffc37a', checking: '#f8d591', verified: '#ffdd91', returning: '#73e7cc',
  success: '#72e5ba', error: '#ff7eaa', waiting: '#a5b8df',
};
const views = {
  iso: { azimuth: 0.73, inclination: 1.12 },
  top: { azimuth: 0, inclination: 0.045 },
  front: { azimuth: 0, inclination: Math.PI / 2 },
  right: { azimuth: Math.PI / 2, inclination: Math.PI / 2 },
};
const DEPLOY_TIME = 860;
const EDGE_POINTS = 40;
const TWO_PI = Math.PI * 2;
const ease = value => 1 - (1 - value) ** 3;
const progress = value => THREE.MathUtils.clamp(value, 0, 1);
const directionColor = axis => axisColors[axis?.match(/[XYZ]/)?.[0]] ?? palette.working;

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,.84)');
  gradient.addColorStop(0.18, 'rgba(255,255,255,.24)');
  gradient.addColorStop(0.55, 'rgba(255,255,255,.05)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function luminous(color, opacity) {
  return new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

function halo(texture, color, width, opacity) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture, color, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sprite.scale.set(width, width, 1);
  return sprite;
}

function staticLine(coordinates, color, opacity) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(coordinates, 3));
  return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color, opacity, transparent: true, depthWrite: false,
  }));
}

function stageField() {
  const field = new THREE.Group();
  const fine = [];
  const major = [];
  for (let line = -20; line <= 20; line++) {
    const grid = line % 4 === 0 ? major : fine;
    grid.push(line, -1.65, -20, line, -1.65, 20, -20, -1.65, line, 20, -1.65, line);
  }
  field.add(staticLine(fine, '#7297ed', 0.075), staticLine(major, '#8cacfb', 0.14));
  for (const [dimension, key] of ['X', 'Y', 'Z'].entries()) {
    const coordinates = [];
    for (let tick = -12; tick < 12; tick += 0.43) {
      const start = [0, 0, 0];
      const end = [0, 0, 0];
      start[dimension] = tick;
      end[dimension] = tick + 0.18;
      coordinates.push(...start, ...end);
    }
    field.add(staticLine(coordinates, axisColors[key], key === 'Y' ? 0.28 : 0.19));
  }

  const dust = [];
  const tints = [];
  const color = new THREE.Color();
  // Fixed particle positions keep the same spatial reference when replaying a run.
  for (let index = 0; index < 240; index++) {
    const sample = salt => {
      const number = Math.sin((index + 1) * (187.193 + salt * 21.718)) * 43512.988;
      return number - Math.floor(number);
    };
    dust.push((sample(2) - 0.5) * 57, (sample(3) - 0.5) * 33, (sample(5) - 0.5) * 57);
    color.setHSL(.57 + sample(7) * .18, .54, .23 + sample(11) * .46);
    tints.push(color.r, color.g, color.b);
  }
  const stars = new THREE.BufferGeometry();
  stars.setAttribute('position', new THREE.Float32BufferAttribute(dust, 3));
  stars.setAttribute('color', new THREE.Float32BufferAttribute(tints, 3));
  field.add(new THREE.Points(stars, new THREE.PointsMaterial({
    vertexColors: true, size: 0.058, transparent: true, opacity: 0.57, depthWrite: false,
    blending: THREE.AdditiveBlending,
  })));
  return field;
}

function connect(view, scene) {
  const data = new Float32Array((EDGE_POINTS + 1) * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data, 3).setUsage(THREE.DynamicDrawUsage));
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color: view.color, opacity: .70, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  line.frustumCulled = false;
  const curve = new THREE.CubicBezierCurve3();
  const edge = { line, curve, from: new THREE.Vector3(Infinity), to: new THREE.Vector3(Infinity), data };
  scene.add(line);
  return edge;
}

function drawEdge(view, parent, birth, scratch) {
  const edge = view.edge;
  const start = parent.group.position;
  const end = view.target;
  if (!edge.from.equals(start) || !edge.to.equals(end)) {
    edge.from.copy(start);
    edge.to.copy(end);
    const travel = scratch.copy(end).sub(start);
    const horizontal = Math.abs(travel.y) <= Math.hypot(travel.x, travel.z) * .75;
    const curve = edge.curve;
    curve.v0.copy(start);
    curve.v1.copy(start).addScaledVector(travel, .27);
    curve.v2.copy(start).addScaledVector(travel, .69);
    curve.v3.copy(end);
    if (horizontal) {
      curve.v1.y += Math.min(.48, travel.length() * .13);
      curve.v2.y += .32;
    } else {
      curve.v1.x += .37;
      curve.v2.z -= .31;
    }
    for (let step = 0; step <= EDGE_POINTS; step++) {
      curve.getPoint(step / EDGE_POINTS, scratch).toArray(edge.data, step * 3);
    }
    edge.line.geometry.attributes.position.needsUpdate = true;
  }
  const length = Math.ceil(ease(progress(birth / .70)) * EDGE_POINTS);
  edge.line.visible = length > 0;
  edge.line.geometry.setDrawRange(0, length + 1);
  edge.line.material.opacity = birth < 1 ? .97 : .64;
}

function labelFor(container, onSelect, node, menu) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'axis-label';
  button.hidden = true;
  button.style.display = 'none';
  button.dataset.agentId = node.id;
  if (menu) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
  }
  const name = document.createElement('span');
  name.className = 'axis-label-name';
  const status = document.createElement('span');
  status.className = 'axis-label-state';
  button.append(name, status);
  button.addEventListener('click', event => onSelect(node.id, button, event));
  container.append(button);
  return { button, name, status };
}

function disposeVisual(object) {
  object.geometry?.dispose();
  object.material?.dispose();
}

export function createAxisSpace({ mount, labels, onSelect, onEmptySelect, onZoom = () => {}, onOrbit = () => {},
  reducedMotion, interactive = true, phaseLabels = false }) {
  const motionOff = () => typeof reducedMotion === 'boolean' ? reducedMotion : Boolean(reducedMotion?.matches);
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x080b1c, 0);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.65));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  const canvas = renderer.domElement;
  const stage = mount.parentElement;
  canvas.className = 'axis-canvas';
  if (interactive) {
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Agent space camera. Arrow keys orbit. Plus and minus zoom. Home fits all agents.');
  } else {
    canvas.setAttribute('aria-hidden', 'true');
  }
  mount.append(canvas);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#121328', .02);
  const camera = new THREE.PerspectiveCamera(40, 1, .1, 105);
  const ambient = new THREE.HemisphereLight('#cadfff', '#39235f', 1.10);
  const light = new THREE.DirectionalLight('#c9e6ff', 3.2);
  light.position.set(5, 10, 8);
  const fill = new THREE.DirectionalLight('#bb8aff', 2.10);
  fill.position.set(-8, 0, -7);
  const bounce = new THREE.DirectionalLight('#6783ff', .48);
  bounce.position.set(-3, -8, 5);
  const field = stageField();
  scene.add(ambient, light, fill, bounce, field);

  const geometry = {
    core: new THREE.IcosahedronGeometry(1, 1),
    satellite: new THREE.IcosahedronGeometry(1, 0),
    ring: new THREE.TorusGeometry(1, .015, 7, 64),
    trim: new THREE.TorusGeometry(1, .042, 7, 56, Math.PI * .63),
    mote: new THREE.IcosahedronGeometry(.065, 1),
    signal: new THREE.OctahedronGeometry(.12, 0),
  };
  const texture = glowTexture();
  const objects = new Map();
  const effects = [];
  const pickers = [];
  const scratch = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const hitPoint = new THREE.Vector2();
  const ray = new THREE.Raycaster();
  const cameraTarget = new THREE.Vector3();
  const look = new THREE.Vector3();
  const cameraInput = { ...views.iso, distance: 13.4 };
  const cameraDisplay = { ...cameraInput };
  const hands = new Map();
  let homeDistance = 13.4;
  let lastZoom = 0;
  let width = 1;
  let height = 1;
  let workspaceInsets = [58, 14];
  let carriedRun;
  let usedControls = false;
  let frame = 0;
  let lastFrame = 0;
  let pausedAt = null;
  let pausedDuration = 0;
  let gesture = null;
  let disposed = false;
  let onscreen = true;
  let hover;
  let suppressClick = false;
  const acceptsGesture = target => target === canvas || labels.contains(target);

  function markDirty() {
    if (onscreen && !frame && !disposed) frame = requestAnimationFrame(render);
  }

  function sceneTime(now = performance.now()) {
    return (pausedAt ?? now) - pausedDuration;
  }

  function setPaused(paused) {
    if (paused === (pausedAt !== null)) return;
    const now = performance.now();
    if (paused) pausedAt = now;
    else {
      pausedDuration += now - pausedAt;
      pausedAt = null;
    }
    markDirty();
  }

  function updateWorkspaceInsets() {
    const insets = stage.dataset.workspaceInsets?.split(',').map(Number);
    if (insets?.length !== 2 || !insets.every(Number.isFinite)) return;
    workspaceInsets = insets;
    markDirty();
  }

  function createObject(node, position, showMotion, slot) {
    const root = !node.parentId;
    const shape = root ? geometry.core : geometry.satellite;
    const direction = directionColor(position.axis);
    const group = new THREE.Group();
    const appearance = new THREE.Group();
    const material = new THREE.MeshPhysicalMaterial({
      color: root ? '#5868c5' : '#45538a', emissive: direction, emissiveIntensity: .18,
      roughness: .24, metalness: .36, clearcoat: .9, clearcoatRoughness: .14, flatShading: true,
    });
    const solid = new THREE.Mesh(shape, material);
    solid.scale.setScalar(root ? .62 : .43);
    solid.rotation.set(.43, .26, .55);
    const cage = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({
      color: direction, wireframe: true, transparent: true, opacity: root ? .54 : .37, depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    cage.scale.setScalar(root ? .90 : .60);
    cage.userData.agentId = node.id;
    pickers.push(cage);
    const orbit = new THREE.Mesh(geometry.ring, luminous(direction, .67));
    orbit.rotation.set(-Math.PI * .64, .15, 0);
    orbit.scale.setScalar(root ? 1.06 : .73);
    const trim = new THREE.Mesh(geometry.trim, luminous(direction, .69));
    trim.rotation.set(-Math.PI * .64, .15, -.45);
    trim.scale.copy(orbit.scale);
    const selectRing = new THREE.Mesh(geometry.ring, luminous(direction, .60));
    selectRing.rotation.x = -Math.PI / 2;
    selectRing.position.y = root ? -.67 : -.47;
    selectRing.scale.setScalar(root ? 1.13 : .79);
    const glow = halo(texture, direction, root ? 5.1 : 3.67, root ? .53 : .42);
    const mote = new THREE.Mesh(geometry.mote, luminous(direction, 1));
    appearance.add(glow, solid, cage, orbit, trim, selectRing, mote);
    group.add(appearance);
    const target = new THREE.Vector3(position.x, position.y, position.z);
    const parent = objects.get(node.parentId);
    group.position.copy(showMotion && parent ? parent.group.position : target);
    if (showMotion) appearance.scale.setScalar(.01);
    scene.add(group);
    return {
      node, group, appearance, solid, cage, orbit, trim, selectRing, glow, mote, target,
      label: labelFor(labels, (id, button, event) => {
        if (event.detail === 0 || !suppressClick) onSelect(id, button, event);
      }, node, interactive),
      color: direction, accent: direction, axis: position.axis, phase: 'waiting', selected: false,
      born: showMotion ? sceneTime() + slot * 76 : -Infinity, edge: null, active: false,
    };
  }

  function deleteObject(view) {
    view.label.button.remove();
    scene.remove(view.group);
    for (const object of view.appearance.children) object.material?.dispose();
    const index = pickers.indexOf(view.cage);
    if (index !== -1) pickers.splice(index, 1);
    if (view.edge) {
      scene.remove(view.edge.line);
      disposeVisual(view.edge.line);
    }
  }

  function positionLabel(view, visible, reservations) {
    const label = view.label.button;
    if (!visible) {
      label.hidden = true;
      label.style.display = 'none';
      return;
    }
    projected.copy(view.group.position).project(camera);
    if (Math.abs(projected.x) > 1.06 || Math.abs(projected.y) > 1.09 || projected.z > 1) {
      label.hidden = true;
      label.style.display = 'none';
      return;
    }
    const distance = view.group.position.distanceTo(camera.position);
    const worldDiameter = view.node.parentId ? 1.12 : 1.53;
    const pixelRadius = worldDiameter * .5 * height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * distance);
    const center = (projected.x * .5 + .5) * width;
    const anchor = (-projected.y * .5 + .5) * height;
    const rawY = anchor + Math.max(14, pixelRadius) + 7;
    label.hidden = false;
    label.style.display = '';
    // Measure only when the text or viewport changes. Text widths vary across agents and devices.
    const { width: boxWidth, height: boxHeight } = view.labelSize ??=
      { width: label.offsetWidth, height: label.offsetHeight };
    const left = boxWidth / 2 + 6;
    const right = width - left;
    const x = THREE.MathUtils.clamp(center, left, right);
    const labelTop = Math.min(workspaceInsets[0], height * .38);
    const bottomInset = Math.min(Math.max(workspaceInsets[1], width < 480 ? 37 : 14), height * .50);
    const labelFloor = Math.max(labelTop, height - boxHeight - bottomInset);
    const row = THREE.MathUtils.clamp(rawY, labelTop, labelFloor);
    const gap = 5;
    const clear = (nextX, nextY) => !reservations.some(other =>
      Math.abs(other.x - nextX) < (other.width + boxWidth) / 2 + gap &&
      nextY < other.y + other.height + gap && other.y < nextY + boxHeight + gap);
    let point = { x, y: row };
    if (!clear(x, row)) {
      let closest = Infinity;
      const columns = [x, Math.max(left, x - boxWidth - gap), Math.min(right, x + boxWidth + gap), left, right];
      const rows = [row, labelFloor];
      for (let nextY = labelTop; nextY <= labelFloor; nextY += boxHeight + gap) rows.push(nextY);
      for (const nextX of columns) {
        for (const nextY of rows) {
          const distanceFromNode = Math.abs(nextX - x) * 1.15 + Math.abs(nextY - row);
          if (distanceFromNode < closest && clear(nextX, nextY)) {
            closest = distanceFromNode;
            point = { x: nextX, y: nextY };
          }
        }
      }
    }
    reservations.push({ ...point, width: boxWidth, height: boxHeight });
    label.style.transform = 'translate3d(' + Math.round(point.x) + 'px,' + Math.round(point.y) + 'px,0) translateX(-50%)';
    label.style.setProperty('--axis-label-layer', String((view.selected ? 250 : 100) - Math.min(90, Math.floor(distance))));
  }

  function updateObject(view, now, reduce) {
    const birth = reduce ? 1 : progress((now - view.born) / DEPLOY_TIME);
    const parent = objects.get(view.node.parentId);
    const travel = parent ? ease(progress((birth - .23) / .77)) : ease(birth);
    if (parent && view.edge) {
      drawEdge(view, parent, birth, scratch);
      view.edge.curve.getPoint(travel, view.group.position);
    } else {
      view.group.position.copy(view.target);
    }
    const gain = view.active && !reduce ? Math.sin(now / 540 + view.target.x) * .12 : 0;
    const appear = parent ? ease(progress((birth - .26) / .72)) : ease(birth);
    view.appearance.scale.setScalar(Math.max(.001, appear) * (1 + gain * .33));
    if (!reduce && view.active) {
      view.cage.rotation.y = now / 3400 + view.target.z;
      view.cage.rotation.z = now / 7700 + view.target.x;
      view.solid.rotation.y = now / 6400 + view.target.z;
      view.trim.rotation.z = now / (view.phase === 'thinking' ? 430 : 970) + view.target.x;
      const angle = now / (view.phase === 'tool' ? 540 : 900) + view.target.x + view.target.z;
      const orbit = view.node.parentId ? .72 : 1.05;
      view.mote.position.set(Math.cos(angle) * orbit, Math.sin(angle) * orbit * .42, Math.sin(angle) * orbit * .85);
    }
    view.glow.material.opacity = (view.selected ? .51 : view.node.parentId ? .28 : .50) + gain;
    view.selectRing.visible = view.selected || view.node.id === hover;
    view.selectRing.material.opacity = view.selected ? .75 : .38;
    view.mote.visible = view.active && !reduce;
    return { moving: birth < 1 || (view.active && !reduce), labeled: birth > .68 };
  }

  function queueEffect(view, kind, delay, duration, edge, reverse = false) {
    if (!view || motionOff()) return;
    while (effects.length >= 48) dropEffect(effects.shift());
    const color = kind === 'dispatch' ? view.color : (palette[kind] ?? palette.working);
    const group = new THREE.Group();
    const pieces = [];
    if (edge) {
      const head = new THREE.Mesh(geometry.signal, luminous(color, 1));
      const glow = halo(texture, color, 1.24, .84);
      group.add(glow, head);
      pieces.push(head);
      for (let index = 0; index < 6; index++) {
        const bead = new THREE.Mesh(geometry.mote, luminous(color, .66 - index * .078));
        group.add(bead);
        pieces.push(bead);
      }
    } else {
      const count = ({ verified: 3, error: 2, success: 3, thinking: 2, tool: 2, delegated: 2 })[kind] ?? 1;
      for (let index = 0; index < count; index++) {
        const ring = new THREE.Mesh(index === 1 && kind === 'error' ? geometry.trim : geometry.ring, luminous(color, .82));
        ring.rotation.set(index === 1 && kind !== 'verified' ? .52 : -Math.PI / 2 + .20 * index, .72 * index, .31);
        group.add(ring);
        pieces.push(ring);
      }
      const glow = halo(texture, color, kind === 'verified' ? 5.4 : 3.8, .44);
      group.add(glow);
      pieces.push(glow);
    }
    group.visible = false;
    scene.add(group);
    effects.push({ group, pieces, view, kind, edge, reverse, start: sceneTime() + delay, duration });
    markDirty();
  }

  function dropEffect(effect) {
    scene.remove(effect.group);
    for (const child of effect.group.children) child.material?.dispose();
  }

  function updateEffects(now) {
    for (let index = effects.length - 1; index >= 0; index--) {
      const effect = effects[index];
      if (!objects.has(effect.view.node.id) || now > effect.start + effect.duration) {
        dropEffect(effect);
        effects.splice(index, 1);
        continue;
      }
      if (now < effect.start) continue;
      const fraction = progress((now - effect.start) / effect.duration);
      effect.group.visible = true;
      if (effect.edge) {
        const direction = effect.reverse ? -1 : 1;
        const offset = effect.reverse ? 1 : 0;
        const lead = offset + direction * fraction;
        effect.edge.curve.getPoint(progress(lead), effect.pieces[0].position);
        effect.group.children[0].position.copy(effect.pieces[0].position);
        effect.pieces[0].rotation.y = now / 100;
        for (const [step, bead] of effect.pieces.slice(1).entries()) {
          const at = lead - direction * (step + 1) * .037;
          bead.visible = at >= 0 && at <= 1;
          if (bead.visible) effect.edge.curve.getPoint(at, bead.position);
        }
      } else {
        effect.group.position.copy(effect.view.group.position);
        const glow = effect.pieces.at(-1);
        glow.material.opacity = Math.sin(Math.PI * fraction) * .62;
        for (const [step, ring] of effect.pieces.slice(0, -1).entries()) {
          const wave = progress(fraction * 1.33 - step * .19);
          const width = effect.kind === 'success' || effect.kind === 'verified' ? 2.50 : 1.56;
          ring.scale.setScalar(.51 + ease(wave) * width);
          ring.material.opacity = wave > 0 && wave < 1 ? Math.sin(Math.PI * wave) * .86 : 0;
          if (effect.kind === 'tool' || effect.kind === 'thinking') ring.rotation.y += .025;
          if (effect.kind === 'error') ring.rotation.z = Math.sin(fraction * 17) * .22;
        }
      }
    }
  }

  function render(timestamp) {
    frame = 0;
    if (disposed || !onscreen) return;
    const now = sceneTime(timestamp);
    const reduce = motionOff();
    if (reduce && effects.length) clearEffects();
    const time = Math.min(42, lastFrame ? now - lastFrame : 17);
    lastFrame = now;
    const interpolation = reduce ? 1 : 1 - Math.exp(-time / 90);
    let moving = false;
    for (const key of ['azimuth', 'inclination', 'distance']) {
      const gap = cameraInput[key] - cameraDisplay[key];
      cameraDisplay[key] += Math.abs(gap) < .001 ? gap : gap * interpolation;
      moving ||= Math.abs(gap) >= .001;
    }
    look.lerp(cameraTarget, interpolation);
    if (look.distanceToSquared(cameraTarget) < .00002) look.copy(cameraTarget);
    else moving = true;
    camera.position.setFromSphericalCoords(cameraDisplay.distance, cameraDisplay.inclination, cameraDisplay.azimuth).add(look);
    camera.lookAt(look);
    camera.updateMatrixWorld();
    const reservations = [];
    for (const view of objects.values()) {
      const status = updateObject(view, now, reduce);
      view.labelReady = status.labeled;
      moving ||= status.moving;
    }
    for (const view of [...objects.values()].sort((a, b) => Number(b.selected) - Number(a.selected))) {
      positionLabel(view, view.labelReady, reservations);
    }
    updateEffects(now);
    renderer.render(scene, camera);
    if (pausedAt === null && (moving || effects.length)) markDirty();
  }

  function setCameraDistance(distance) {
    cameraInput.distance = THREE.MathUtils.clamp(distance, Math.max(1.7, homeDistance * .28), Math.min(88, homeDistance * 2.85));
    const zoom = Math.round(homeDistance / cameraInput.distance * 100);
    if (lastZoom !== zoom) {
      lastZoom = zoom;
      onZoom(zoom);
    }
    markDirty();
  }

  function fit(animated = true) {
    const box = new THREE.Box3();
    for (const view of objects.values()) box.expandByPoint(view.target);
    if (box.isEmpty()) box.expandByPoint(new THREE.Vector3());
    box.getCenter(cameraTarget);
    const radius = Math.max(1.9, box.getSize(scratch).length() / 2 + 1.28);
    // The vertical field of view is fixed. Fit a little more loosely on narrow phones.
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect);
    homeDistance = THREE.MathUtils.clamp(radius / half * 1.10, 8.2, 55);
    setCameraDistance(homeDistance);
    if (!animated || motionOff()) {
      Object.assign(cameraDisplay, cameraInput);
      look.copy(cameraTarget);
    }
    markDirty();
  }

  function selectView(name) {
    if (!views[name]) return;
    const view = views[name];
    const turns = Math.round((cameraInput.azimuth - view.azimuth) / TWO_PI);
    cameraInput.azimuth = view.azimuth + turns * TWO_PI;
    cameraInput.inclination = view.inclination;
    usedControls = true;
    fit();
  }

  function resize() {
    width = Math.max(1, mount.clientWidth);
    height = Math.max(1, mount.clientHeight);
    for (const view of objects.values()) view.labelSize = undefined;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    if (!usedControls) fit(false);
    markDirty();
  }

  function zoomBy(multiplier) {
    usedControls = true;
    setCameraDistance(cameraInput.distance / multiplier);
  }

  function orbitBy(x, y) {
    usedControls = true;
    cameraInput.azimuth -= x;
    cameraInput.inclination = THREE.MathUtils.clamp(cameraInput.inclination - y, .032, Math.PI - .032);
    onOrbit();
    markDirty();
  }

  function panBy(dx, dy) {
    usedControls = true;
    const worldPerPixel = cameraInput.distance * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / height;
    scratch.setFromMatrixColumn(camera.matrixWorld, 0);
    cameraTarget.addScaledVector(scratch, -dx * worldPerPixel);
    scratch.setFromMatrixColumn(camera.matrixWorld, 1);
    cameraTarget.addScaledVector(scratch, dy * worldPerPixel);
    markDirty();
  }

  function focusedNode(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    hitPoint.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    ray.setFromCamera(hitPoint, camera);
    const picked = ray.intersectObjects(pickers, false)
      .find(({ object }) => anchorFor(object.userData.agentId));
    return picked?.object.userData.agentId;
  }

  function anchorFor(id) {
    const button = objects.get(id)?.label.button;
    if (button && !button.hidden) return button;
  }

  function handState() {
    const [a, b] = hands.values();
    if (!a) return null;
    if (!b) return { x: a.clientX, y: a.clientY, distance: 0 };
    return {
      x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    };
  }

  function pointerDown(event) {
    if (!acceptsGesture(event.target) || (event.button !== 0 && event.button !== 2)) return;
    const first = hands.size === 0;
    if (first) suppressClick = false;
    hands.set(event.pointerId, event);
    const target = event.target === canvas ? canvas : event.target.closest('.axis-label');
    target?.setPointerCapture(event.pointerId);
    const next = handState();
    gesture = {
      ...next, startX: next.x, startY: next.y, target,
      clickId: first && target === canvas ? focusedNode(event) : null,
      labelBox: target !== canvas ? target?.getBoundingClientRect() : null,
      pan: event.shiftKey || event.button === 2,
    };
    // A mesh click is handled on release. Keep menu focus until we know which agent was activated.
    if (gesture.clickId && !gesture.pan) event.preventDefault();
    if (hands.size > 1 || gesture.pan) suppressClick = true;
    canvas.dataset.dragging = String(suppressClick);
  }

  function moved(event, next) {
    const threshold = event.pointerType === 'touch' ? 10 : 5;
    return Math.hypot(next.x - gesture.startX, next.y - gesture.startY) > threshold;
  }

  function pointerMove(event) {
    if (!hands.has(event.pointerId) || !gesture) {
      if (event.pointerType === 'mouse') {
        const next = event.target === canvas ? focusedNode(event)
          : event.target.closest('.axis-label')?.dataset.agentId;
        if (next !== hover) {
          hover = next;
          canvas.dataset.hovering = String(Boolean(next));
          markDirty();
        }
      }
      return;
    }
    hands.set(event.pointerId, event);
    const next = handState();
    const dx = next.x - gesture.x;
    const dy = next.y - gesture.y;
    if (moved(event, next)) {
      suppressClick = true;
      canvas.dataset.dragging = 'true';
    }
    if (next.distance && gesture.distance) {
      zoomBy(next.distance / gesture.distance);
      panBy(dx, dy);
    } else if (gesture.pan || event.shiftKey) {
      panBy(dx, dy);
    } else if (suppressClick) {
      orbitBy(dx * .008, dy * .008);
    }
    gesture = { ...gesture, ...next };
  }

  function pointerUp(event) {
    if (!hands.has(event.pointerId) || !gesture) return;
    if (event.type !== 'pointerup' || moved(event, { x: event.clientX, y: event.clientY })) suppressClick = true;
    hands.delete(event.pointerId);
    const next = handState();
    const wasGesture = gesture;
    gesture = next && { ...next, startX: next.x, startY: next.y, pan: false };
    canvas.dataset.dragging = String(Boolean(next));
    if (next || suppressClick || event.button !== 0) return;
    if (wasGesture.target === canvas) {
      const button = anchorFor(wasGesture.clickId);
      if (button) onSelect(wasGesture.clickId, button, event);
      else if (!wasGesture.clickId) onEmptySelect?.();
    } else if (wasGesture.labelBox) {
      const box = wasGesture.labelBox;
      // Pointer capture can deliver a native click to a pill even after release outside it.
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) suppressClick = true;
    }
  }

  function onKey(event) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    switch (event.key) {
      case 'ArrowLeft': orbitBy(.21, 0); break;
      case 'ArrowRight': orbitBy(-.21, 0); break;
      case 'ArrowUp': orbitBy(0, .17); break;
      case 'ArrowDown': orbitBy(0, -.17); break;
      case '+':
      case '=': zoomBy(1.16); break;
      case '-': zoomBy(1 / 1.16); break;
      case 'Home': usedControls = false; fit(); break;
      default: return;
    }
    event.preventDefault();
  }

  const listeners = new AbortController();
  const listener = { signal: listeners.signal };
  if (interactive) {
    stage.addEventListener('pointerdown', pointerDown, listener);
    stage.addEventListener('pointermove', pointerMove, listener);
    stage.addEventListener('pointerup', pointerUp, listener);
    stage.addEventListener('pointercancel', pointerUp, listener);
    stage.addEventListener('lostpointercapture', pointerUp, listener);
    stage.addEventListener('pointerleave', () => {
      hover = undefined;
      canvas.dataset.hovering = 'false';
      markDirty();
    }, listener);
    stage.addEventListener('contextmenu', event => {
      if (acceptsGesture(event.target)) event.preventDefault();
    }, listener);
    canvas.addEventListener('keydown', onKey, listener);
    stage.addEventListener('wheel', event => {
      if (acceptsGesture(event.target) && (event.ctrlKey || !event.shiftKey)) {
        event.preventDefault();
        const magnitude = event.deltaMode === 1 ? 15 : event.deltaMode === 2 ? 390 : 1;
        zoomBy(Math.exp(-event.deltaY * magnitude * .0017));
      }
    }, { ...listener, passive: false });
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    mount.dispatchEvent(new Event('axis-space-lost', { bubbles: true }));
  }, listener);
  stage.addEventListener('axis:workspace-layout', updateWorkspaceInsets, listener);
  reducedMotion?.addEventListener?.('change', markDirty, listener);
  const size = new ResizeObserver(resize);
  size.observe(mount);
  const visibility = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
    onscreen = entry.isIntersecting;
    if (onscreen) markDirty();
  });
  visibility?.observe(mount);

  function clearEffects() {
    for (const effect of effects.splice(0)) dropEffect(effect);
  }

  function sync(nodes, phases, { selectedId, menuAgentId, animate: showMotion, runId } = {}) {
    const switched = runId !== carriedRun;
    if (switched) {
      clearEffects();
      for (const view of objects.values()) deleteObject(view);
      objects.clear();
      Object.assign(cameraInput, views.iso);
      usedControls = false;
      carriedRun = runId;
    }
    const found = new Map(nodes.map(node => [node.id, node]));
    let changed = switched;
    for (const [id, view] of objects) {
      if (found.has(id)) continue;
      deleteObject(view);
      objects.delete(id);
      changed = true;
    }

    const layout = spatialLayout(nodes);
    let slot = 0;
    for (const [id, position] of layout) {
      const node = found.get(id);
      const phase = phases.get(id);
      const kind = phase?.kind ?? phase?.tone ?? (node.status === 'completed' ? 'success' : node.status);
      const status = phaseLabels && phase?.label ? phase.label : phase?.tone === 'running' ? 'Working'
        : String(node.status || 'Queued').replace(/^./, initial => initial.toUpperCase());
      let view = objects.get(id);
      if (!view) {
        view = createObject(node, position, showMotion && !motionOff(), slot++);
        objects.set(id, view);
        changed = true;
      }
      view.node = node;
      view.target.set(position.x, position.y, position.z);
      view.selected = id === selectedId;
      view.axis = position.axis;
      view.phase = kind;
      view.active = Boolean(showMotion) && (['running', 'active', 'working', 'in-progress'].includes(node.status)
        || ['tool', 'checking'].includes(kind));
      if (!showMotion) view.born = -Infinity;
      view.accent = palette[kind] ?? view.color;
      for (const feature of [view.cage, view.orbit, view.trim, view.glow, view.mote, view.selectRing]) {
        feature.material.color.set(view.accent);
      }
      view.solid.material.emissive.set(view.accent);
      if (node.parentId && !view.edge && objects.has(node.parentId)) view.edge = connect(view, scene);
      const label = view.label;
      const name = String(node.title || (node.parentId ? 'Agent' : 'Lead agent'));
      if (label.name.textContent !== name) {
        label.name.textContent = name;
        view.labelSize = undefined;
      }
      if (label.status.textContent !== status) {
        label.status.textContent = status;
        view.labelSize = undefined;
      }
      label.button.dataset.tone = phase?.tone ?? kind;
      label.button.dataset.phase = kind;
      label.button.dataset.root = String(!node.parentId);
      label.button.dataset.axis = position.axis || '';
      label.button.setAttribute('aria-pressed', String(view.selected));
      if (interactive) {
        label.button.setAttribute('aria-expanded', String(id === menuAgentId));
        if (id === menuAgentId) label.button.setAttribute('aria-controls', 'agent-menu');
        else label.button.removeAttribute('aria-controls');
      }
      label.button.setAttribute('aria-label', [name, status, position.axis && position.axis !== 'origin' ? 'Axis ' + position.axis : 'Origin'].join(', '));
      label.button.title = [name, status, position.axis].filter(Boolean).join(' · ');
      label.button.style.setProperty('--axis-node-color', view.accent);
    }
    if (changed && !usedControls) fit(!switched);
    markDirty();
  }

  function animate(event, delay = 0) {
    if (!event || motionOff()) return;
    const data = event.data ?? {};
    const view = objects.get(event.nodeId) ?? (event.type.startsWith('run.')
      ? [...objects.values()].find(item => !item.node.parentId) : null);
    if (!view) return;
    const parent = objects.get(view.node.parentId);
    const bad = ['failed', 'error', 'interrupted', 'canceled', 'timeout'].includes(data.node?.status ?? data.status);
    switch (event.type) {
      case 'node.created':
        if (view.edge) {
          // The signal starts where the parent work was dispatched, then leads the new agent along its route.
          const start = Math.max(delay, view.born - sceneTime() + 105);
          queueEffect(view, 'dispatch', start, 590, view.edge);
          queueEffect(view, 'working', start + 600, 465);
        } else {
          queueEffect(view, 'working', delay + 300, 760);
        }
        break;
      case 'node.delegated':
        queueEffect(view, 'delegated', delay, 630);
        break;
      case 'node.updated':
        if (data.node?.status === 'completed') {
          queueEffect(view, 'returning', delay, 710);
          if (parent && view.edge) {
            queueEffect(view, 'returning', delay + 85, 690, view.edge, true);
            queueEffect(parent, 'returning', delay + 760, 495);
          }
        } else if (bad) {
          queueEffect(view, 'error', delay, 810);
          if (parent && view.edge) queueEffect(view, 'error', delay + 85, 690, view.edge, true);
        } else if (data.node?.status === 'running') {
          queueEffect(view, 'working', delay, 420);
        }
        break;
      case 'model.queued':
        queueEffect(view, 'queued', delay, 365);
        break;
      case 'model.started':
        queueEffect(view, 'thinking', delay, 1120);
        break;
      case 'model.finished':
        queueEffect(view, bad ? 'error' : 'returning', delay, 640);
        break;
      case 'tool.started':
        queueEffect(view, 'queued', delay, 440);
        break;
      case 'tool.running':
        queueEffect(view, /verif|check/i.test(data.name ?? data.tool ?? '') ? 'checking' : 'tool', delay, 1040);
        break;
      case 'tool.finished':
        queueEffect(view, bad || data.output?.passed === false ? 'error'
          : data.output?.passed === true ? 'verified' : 'returning', delay, data.output?.passed === true ? 1240 : 700);
        break;
      case 'node.decision':
        queueEffect(view, data.action === 'invalid' ? 'error' : 'working', delay, 520);
        break;
      case 'run.started':
        queueEffect(view, 'working', delay, 740);
        break;
      case 'run.finished':
        queueEffect(view, bad ? 'error' : 'success', delay, 1330);
        break;
      default:
        break;
    }
  }

  function dispose() {
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    listeners.abort();
    size.disconnect();
    visibility?.disconnect();
    clearEffects();
    for (const view of objects.values()) deleteObject(view);
    objects.clear();
    for (const item of field.children) disposeVisual(item);
    for (const item of Object.values(geometry)) item.dispose();
    texture.dispose();
    renderer.dispose();
    canvas.remove();
  }

  updateWorkspaceInsets();
  resize();
  return {
    sync, animate, clearEffects, setPaused, zoomBy, setView: selectView, dispose, anchorFor,
    focusAgent(id) {
      const view = objects.get(id);
      if (!view) return;
      usedControls = true;
      cameraTarget.copy(view.target);
      setCameraDistance(Math.min(cameraInput.distance, Math.max(4.5, homeDistance * .48)));
    },
    positionFor(id) {
      const view = objects.get(id);
      if (!view) return undefined;
      const { x, y, z } = view.target;
      return { x, y, z, axis: view.axis };
    },
    fit() {
      usedControls = false;
      fit();
    },
  };
}
