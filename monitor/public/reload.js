// While a new version starts, the page can still come from the old one and its script or stylesheet
// no longer be there, which would leave the page blank. Reload when the new one answers, a few times at most.
// This file has no hash in its name, so both versions have it, and it is not inline, as the CSP forbids that.
(function () {
  var KEY = 'reload-attempts';
  var DELAYS = [2000, 5000, 10000, 20000];
  var failed = false;
  var lang = navigator.language;
  try {
    lang = localStorage.getItem('lang') || lang;
  } catch (err) {
    // The browser's language it is.
  }
  var german = /^de/i.test(lang);

  function say(en, de) {
    var el = document.querySelector('#main .loading');
    if (el) el.textContent = german ? de : en;
  }

  // Errors of elements do not bubble, so this listens in the capture phase.
  window.addEventListener(
    'error',
    function (e) {
      var el = e.target;
      var isAsset = el instanceof HTMLScriptElement || (el instanceof HTMLLinkElement && el.rel === 'stylesheet');
      if (!isAsset || failed) return;
      failed = true;
      var delay;
      try {
        var n = Number(sessionStorage.getItem(KEY)) || 0;
        delay = DELAYS[n];
        sessionStorage.setItem(KEY, String(n + 1));
      } catch (err) {
        // Without storage the attempts cannot be counted, and an endless reload is worse than a message.
        delay = undefined;
      }
      if (delay === undefined) {
        document.addEventListener('DOMContentLoaded', giveUp);
        if (document.readyState !== 'loading') giveUp();
        return;
      }
      var wait = function () {
        say('A new version is being published. This page reloads in a moment …', 'Eine neue Version wird gerade veröffentlicht. Die Seite lädt gleich neu …');
      };
      document.addEventListener('DOMContentLoaded', wait);
      if (document.readyState !== 'loading') wait();
      setTimeout(reloadWhenBack, delay, Date.now() + 60000);
    },
    true,
  );

  // Until then the proxy has only an error page, and nothing on that would reload it again.
  function reloadWhenBack(end) {
    function again() {
      if (Date.now() < end) setTimeout(reloadWhenBack, 2000, end);
      else giveUp();
    }
    fetch(location.pathname, { cache: 'no-store' }).then(function (res) {
      if (res.ok) location.reload();
      else again();
    }, again);
  }

  function giveUp() {
    say('This page could not be loaded. Please reload it in a few minutes.', 'Die Seite konnte nicht geladen werden. Bitte laden Sie sie in ein paar Minuten neu.');
  }

  // Everything arrived: the next deploy starts counting anew. After giving up, so does a reload by hand.
  window.addEventListener('load', function () {
    try {
      if (!failed || Number(sessionStorage.getItem(KEY)) > DELAYS.length) sessionStorage.removeItem(KEY);
    } catch (err) {
      // Nothing was counted.
    }
  });
})();
