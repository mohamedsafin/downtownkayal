// Home page extras. Everything here is optional: if it is skipped, the page works the same.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;

// ---------- 3D bucket in the hero ----------
// Only on capable devices, and only after the page has shown. The photo stays until it is ready.
function canDo3D() {
  if (reduce) return false;
  const c = navigator.connection;
  if (c && (c.saveData || /2g/.test(c.effectiveType || ''))) return false;
  if ((navigator.deviceMemory || 8) < 3 || (navigator.hardwareConcurrency || 8) < 4) return false;
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}

function load3D() {
  const stage = document.getElementById('stage');
  if (!stage || !canDo3D()) return;
  import('/js/bucket3d.js')
    .then((m) => m.mount(stage, { onReady: () => stage.classList.add('is-3d') }))
    .catch(() => {}); // keep the photo
}
const later = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 600));
if (document.readyState === 'complete') later(load3D);
else addEventListener('load', () => later(load3D), { once: true });

// ---------- desktop only: cards lean towards the mouse, main button pulls a little ----------
if (fine && !reduce) {
  let cur = null;
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.item, .feat');
    if (cur && cur !== card) { cur.style.transform = ''; cur = null; }
    if (!card) return;
    cur = card;
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    card.style.transform = `perspective(900px) rotateX(${(-y * 5).toFixed(2)}deg) rotateY(${(x * 6).toFixed(2)}deg) translateY(-2px)`;
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (cur) cur.style.transform = ''; cur = null; });

  for (const btn of document.querySelectorAll('[data-magnet]')) {
    const zone = btn.parentElement;
    zone.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy);
      btn.style.transform = d < 140 ? `translate(${(dx * 0.18).toFixed(1)}px, ${(dy * 0.25).toFixed(1)}px)` : '';
    });
    zone.addEventListener('pointerleave', () => { btn.style.transform = ''; });
  }
}
