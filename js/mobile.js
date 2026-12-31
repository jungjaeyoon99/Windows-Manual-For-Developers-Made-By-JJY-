/* Windows Manual For Developers — mobile.html bootstrap */
(function () {
  'use strict';
  function start() {
    if (window.WM && typeof window.WM.boot === 'function') window.WM.boot('mobile');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
