// Light / dark theme. Loaded in <head> before the page draws, so there is no white flash.
// Follows the phone's own setting until the customer picks one with the sun/moon button.
(function () {
  var root = document.documentElement, KEY = 'dt_theme';
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function system() { return mq && mq.matches ? 'dark' : 'light'; }
  function apply(t) {
    root.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#170d0b' : '#e4252b');
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      btns[i].setAttribute('title', t === 'dark' ? 'Light mode' : 'Dark mode');
    }
  }
  apply(saved() || system());
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (!saved()) apply(system()); });
  document.addEventListener('DOMContentLoaded', function () { apply(root.getAttribute('data-theme')); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!b) return;
    var t = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, t); } catch (err) { /* private mode: still switch for this visit */ }
    root.classList.add('theme-fade');
    apply(t);
    setTimeout(function () { root.classList.remove('theme-fade'); }, 450);
  });
})();
