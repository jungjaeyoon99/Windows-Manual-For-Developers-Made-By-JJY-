/* Windows Manual For Developers — desktop.html bootstrap */
(function () {
  'use strict';
  function start() {
    if (window.WM && typeof window.WM.boot === 'function') window.WM.boot('desktop');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
