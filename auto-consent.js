(() => {
  if (location.protocol === 'http:' && !/^800\d$/.test(location.port)) return;
  if (globalThis['auto-consent']) return;

  // Install before the server-rendered banner can paint. Using the site's
  // button preserves its own consent version, GPC and account-save logic.
  const selector = '[data-testid="cookie-consent-banner"]';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(selector + ' { display: none !important; }');
  document.adoptedStyleSheets.push(sheet);

  let timer;
  let attempts = 0;
  const observer = new MutationObserver(check);
  function stop() {
    clearTimeout(timer);
    observer.disconnect();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
    delete globalThis['auto-consent'];
  }
  function check() {
    if (timer) return;
    const banner = document.querySelector(selector);
    if (!banner) return;
    // Never retry a rejected save or leave a broken banner hidden.
    if (banner.querySelector('[role="status"]')?.textContent.trim() || attempts >= 30) {
      stop();
      return;
    }
    const agree = [...banner.querySelectorAll('button')].find((button) =>
      /^(i agree|accept all(?: cookies)?|acepto|aceptar tod[ao]s|j['’]accepte|tout accepter)$/i.test(
        button.textContent.trim()
      )
    );
    // Clicks before React hydration can be ignored. Retry only while the
    // actual banner remains mounted, with at most one timer per document.
    attempts++;
    timer = setTimeout(() => {
      timer = null;
      check();
    }, 500);
    agree?.click();
  }

  globalThis['auto-consent'] = stop;
  observer.observe(document, { subtree: true, childList: true });
  check();
})();
