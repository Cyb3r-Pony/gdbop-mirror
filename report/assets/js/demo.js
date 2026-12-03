// DEMO ONLY (GitHub Pages preview of report.gdbop.bg): nothing is sent.
// Answers the form's POST /api/report locally with a made-up reference number,
// uses Turnstile's public always-pass test key, and sends the "back to site"
// links to this mirror. Not part of the production build.
(function () {
  var realFetch = window.fetch.bind(window);
  var ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (/\/api\/report$/.test(url)) {
      var d = new Date(), id = 'MVR-GDBOP-' + d.toISOString().slice(0, 10).replace(/-/g, '') + '-';
      for (var i = 0; i < 5; i++) id += ABC[Math.floor(Math.random() * ABC.length)];
      return new Promise(function (ok) {
        setTimeout(function () {
          ok(new Response(JSON.stringify({ ok: true, id: id }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }, 900);
      });
    }
    return realFetch(input, init);
  };
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href="https://gdbop.bg/"]');
    if (a) { e.preventDefault(); location.href = '../'; }
  }, true);
})();
