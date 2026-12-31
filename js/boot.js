/* If the app hasn't drawn anything after a few seconds, say so instead of
   leaving a blank screen, show what went wrong, and offer a way out. */
(function () {
  var errs = [];
  addEventListener('error', function (e) { errs.push((e.message || 'Error') + (e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : '')); }, true);
  addEventListener('unhandledrejection', function (e) { errs.push(String(e.reason && e.reason.message || e.reason)); });
  // stuck: the app never said it started, or it did and the page is still empty
  function stuck() {
    var app = document.getElementById('app');
    return !window.__brewlogReady || (app && !app.children.length && !document.querySelector('.sheet-backdrop'));
  }
  function check(again) {
    if (!stuck() || document.getElementById('boot-stuck')) { if (again) setTimeout(function () { check(false); }, 7000); return; }
    show();
  }
  setTimeout(function () { check(true); }, 8000);
  function show() {
    var d = document.createElement('div');
    d.id = 'boot-stuck';
    d.innerHTML = '<h2>Brewlog didn\u2019t start</h2><p>Try again first. If it keeps happening, Reset reloads the app\u2019s files (your entries stay).</p>'
      + '<pre></pre><button type="button" data-a="again">Try again</button><button type="button" data-a="reset">Reset app files</button>';
    d.querySelector('pre').textContent = errs.slice(-3).join('\n') || 'No error was reported.';
    d.addEventListener('click', function (e) {
      var a = e.target.getAttribute && e.target.getAttribute('data-a');
      if (a === 'again') location.replace(location.pathname + '?fresh=' + Date.now().toString(36) + location.hash);
      if (a === 'reset') {
        Promise.all([
          navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }) : null,
          window.caches ? caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }) : null,
        ]).catch(function () {}).then(function () { location.reload(); });
      }
    });
    document.body.appendChild(d);
  }
})();
