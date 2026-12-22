// Down Town chicken bucket for the home page hero.
// Built in code (no model file): a zigzag-wrapped bucket, the logo on the side,
// and crispy pieces that drop in when it appears.
// Build: npm run build:3d  ->  public/js/bucket3d.js (loaded lazily by public/fx.js)
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, LatheGeometry, SphereGeometry,
  CylinderGeometry, TorusGeometry, CircleGeometry, PlaneGeometry, MeshStandardMaterial, MeshBasicMaterial,
  HemisphereLight, DirectionalLight, CanvasTexture, Vector2, Color, SRGBColorSpace,
  ACESFilmicToneMapping, DoubleSide, BackSide, RepeatWrapping, MathUtils,
} from 'three';

const RED = '#e4252b', BUN = '#fff9f3';

// ---------- small value-noise for the crispy coating ----------
function hash(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v),
    l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v), w);
}
const fbm = (x, y, z) => noise(x, y, z) * 0.6 + noise(x * 2.3, y * 2.3, z * 2.3) * 0.28 + noise(x * 5.1, y * 5.1, z * 5.1) * 0.12;

// ---------- textures drawn on a canvas ----------
function wrapTexture(logo) {
  const W = 2048, H = 660, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = BUN; g.fillRect(0, 0, W, H);
  // red bands with a zigzag edge, like the takeaway boxes
  const band = (y0, y1, edgeY, dir) => {
    g.fillStyle = RED; g.beginPath(); g.moveTo(0, y0);
    const step = 64;
    for (let x = 0; x <= W; x += step) {
      g.lineTo(x, edgeY); g.lineTo(x + step / 2, edgeY + dir * 34);
    }
    g.lineTo(W, edgeY); g.lineTo(W, y0); g.closePath(); g.fill();
  };
  band(0, 0, 118, 1);
  band(H, H, H - 96, -1);
  // thin stripe under the top band
  g.fillStyle = RED;
  g.fillRect(0, 186, W, 8);
  // logo twice, so one side always faces the viewer
  if (logo) {
    const h = 290, w = h * (logo.width / logo.height);
    for (const cx of [W * 0.25, W * 0.75]) g.drawImage(logo, cx - w / 2, 230, w, h);
  }
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace; t.anisotropy = 4;
  t.wrapS = RepeatWrapping;
  return t;
}

function crumbTexture() {
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d'), img = g.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const x = i % S, y = (i / S) | 0;
    const n = fbm(x / 6, y / 6, 1.7) * 0.55 + hash(x, y, 3) * 0.45;
    const v = Math.max(0, Math.min(255, n * 255));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new CanvasTexture(cv);
  t.wrapS = t.wrapT = RepeatWrapping; t.repeat.set(5, 5);
  return t;
}

function shadowTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), r = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  r.addColorStop(0, 'rgba(70,6,8,.55)'); r.addColorStop(1, 'rgba(70,6,8,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(cv);
}

// ---------- pieces of chicken ----------
const GOLD = ['#c9782c', '#b8661f', '#d68b3b', '#c06f26'];
function crispy(r, scale, seed, mats) {
  const geo = new SphereGeometry(r, 80, 60);
  const p = geo.attributes.position, colors = [];
  const base = new Color(GOLD[seed % GOLD.length]), dark = new Color('#6a2c08'), lite = new Color('#f2bd6a');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = fbm(x * 2.4 + seed * 7, y * 2.4, z * 2.4 + seed);
    const f = noise(x * 9, y * 9 + seed, z * 9), ff = noise(x * 21 + seed, y * 21, z * 21);
    const k = 1 + (n - 0.45) * 0.42 + (f - 0.5) * 0.12 + (ff - 0.5) * 0.06;
    p.setXYZ(i, x * k * scale[0], y * k * scale[1], z * k * scale[2]);
    const ridge = f * 0.6 + ff * 0.4;
    const c = base.clone().lerp(ridge < 0.5 ? dark : lite, Math.min(1, Math.abs(ridge - 0.5) * 2.4));
    colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new (p.constructor)(new Float32Array(colors), 3));
  geo.computeVertexNormals();
  return new Mesh(geo, mats.crust);
}

function drumstick(seed, mats) {
  const g = new Group();
  const meat = crispy(0.42, [1, 0.82, 1.5], seed, mats);
  g.add(meat);
  const bone = new Mesh(new CylinderGeometry(0.07, 0.08, 0.6, 16), mats.bone);
  bone.rotation.x = Math.PI / 2; bone.position.z = -0.82;
  const knob = new Mesh(new SphereGeometry(0.12, 20, 16), mats.bone);
  knob.scale.set(1.25, 0.9, 0.9); knob.position.z = -1.12;
  g.add(bone, knob);
  return g;
}

// ---------- scene ----------
export async function mount(host, { onReady } = {}) {
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, fine ? 2 : 1.6));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const canvas = renderer.domElement;
  canvas.className = 'bucket-canvas';
  canvas.setAttribute('aria-hidden', 'true');

  const scene = new Scene();
  const camera = new PerspectiveCamera(28, 1, 0.1, 50);
  camera.position.set(0, 2.1, 10.2);
  camera.lookAt(0, 0.55, 0);

  scene.add(new HemisphereLight('#fff4e3', '#8a1d14', 1.35));
  const key = new DirectionalLight('#fff0d8', 2.6); key.position.set(4, 6, 6); scene.add(key);
  const rim = new DirectionalLight('#ffd27a', 1.6); rim.position.set(-5, 3, -4); scene.add(rim);

  const logo = await new Promise((res) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = '/img/logo.png';
  });

  const mats = {
    crust: new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0, bumpMap: crumbTexture(), bumpScale: 4 }),
    bone: new MeshStandardMaterial({ color: '#f1e4cf', roughness: 0.6 }),
  };

  // bucket body: a slightly tapered cylinder, open at the top
  const prof = [new Vector2(1.02, -1.25), new Vector2(1.38, 1.2)];
  const wrap = wrapTexture(logo);
  wrap.offset.x = 0.25; // a logo at the front
  const body = new Mesh(new LatheGeometry(prof, 96), new MeshStandardMaterial({ map: wrap, roughness: 0.55 }));
  const inner = new Mesh(new LatheGeometry(prof.map((v) => new Vector2(v.x * 0.97, v.y)), 64),
    new MeshStandardMaterial({ color: '#e6d3bd', roughness: 0.9, side: BackSide }));
  const floor = new Mesh(new CircleGeometry(1.02, 48), new MeshStandardMaterial({ color: '#d9c3a9', side: DoubleSide }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -1.25;
  const lip = new Mesh(new TorusGeometry(1.38, 0.055, 12, 96), new MeshStandardMaterial({ color: BUN, roughness: 0.45 }));
  lip.rotation.x = Math.PI / 2; lip.position.y = 1.2;
  const bucket = new Group();
  bucket.add(body, inner, floor, lip);

  // the pieces: where they rest in the bucket, and their order of falling
  const rest = [
    { m: crispy(0.62, [1.15, 0.78, 0.95], 1, mats), p: [-0.45, 1.25, -0.25], r: [0.3, 0.4, 0.2] },
    { m: crispy(0.58, [1, 0.8, 1.2], 2, mats), p: [0.5, 1.3, -0.35], r: [-0.2, 1.2, -0.3] },
    { m: drumstick(3, mats), p: [0.05, 1.55, 0.25], r: [-0.9, 0.5, 0.3] },
    { m: crispy(0.5, [1.2, 0.75, 0.9], 4, mats), p: [-0.6, 1.35, 0.55], r: [0.1, -0.6, 0.25] },
    { m: drumstick(5, mats), p: [0.7, 1.45, 0.45], r: [-1.1, -0.9, -0.2] },
    { m: crispy(0.45, [1, 0.85, 1.1], 6, mats), p: [-0.05, 1.85, -0.15], r: [0.6, 0.2, 0.5] },
  ];
  for (const it of rest) { it.m.rotation.set(...it.r); bucket.add(it.m); }

  const shadow = new Mesh(new PlaneGeometry(4.2, 4.2), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = -1.27;

  const rig = new Group();
  rig.add(bucket, shadow);
  rig.position.y = -0.35;
  scene.add(rig);

  host.appendChild(canvas);
  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  resize();
  new ResizeObserver(resize).observe(host);

  // ---------- motion ----------
  const t0 = performance.now();
  const bounce = (x) => {
    const n = 7.5625, d = 2.75;
    if (x < 1 / d) return n * x * x;
    if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
    if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
    return n * (x -= 2.625 / d) * x + 0.984375;
  };
  let tx = 0, ty = 0, rx = 0, ry = 0;
  if (fine) {
    addEventListener('pointermove', (e) => {
      ty = (e.clientX / innerWidth - 0.5) * 0.9;
      tx = (e.clientY / innerHeight - 0.5) * 0.3;
    }, { passive: true });
  }

  let visible = true, raf = 0, first = true;
  const frame = (now) => {
    raf = 0;
    const t = (now - t0) / 1000;
    // pieces drop in one after another
    rest.forEach((it, i) => {
      const k = MathUtils.clamp((t - 0.25 - i * 0.14) / 0.9, 0, 1);
      it.m.position.set(it.p[0], it.p[1] + (1 - bounce(k)) * 5, it.p[2]);
      it.m.visible = k > 0;
    });
    // bucket lands with a little squash
    const land = MathUtils.clamp(t / 0.7, 0, 1);
    bucket.position.y = (1 - bounce(land)) * 3.5;
    const squash = 1 - Math.sin(Math.min(1, Math.max(0, (t - 0.35) / 0.35)) * Math.PI) * 0.06;
    bucket.scale.set(2 - squash, squash, 2 - squash);
    shadow.material.opacity = land;

    if (!fine) {
      // phones: turn with the page scroll, plus a gentle sway
      ty = Math.min(scrollY, 900) * 0.0035;
      tx = 0;
    }
    rx += (tx - rx) * 0.07;
    ry += (ty - ry) * 0.07;
    rig.rotation.x = 0.06 + rx;
    rig.rotation.y = -0.35 + ry + Math.sin(t * 0.7) * 0.12;
    rig.position.y = -0.35 + Math.sin(t * 1.3) * 0.04;

    renderer.render(scene, camera);
    if (first) { first = false; onReady?.(); }
    if (visible && !document.hidden) raf = requestAnimationFrame(frame);
  };
  const start = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); }).observe(host);
  document.addEventListener('visibilitychange', start);
  start();
}
