(() => {
  if (location.protocol === 'http:' && !/^800\d$/.test(location.port)) return;
  if (globalThis['block-popups']) return;

  // The known campaign selectors work even when a vendor injects the
  // lightbox late, or serves the form in a cross-origin iframe.
  const overlays = [
    'body > [id^="lightbox-"]',
    '.fb_lightbox-overlay',
    '.preloaded_lightbox',
    '.fb_lightbox',
    '.bx-campaign',
    '.bx-slab',
    '.bx-curtain',
    '[id^="bx-campaign-"]',
    '[id^="digioh-lightbox"]',
    'iframe[src*="lightboxcdn.com/"]',
    'iframe[src*="zeropartyforms.com/"]',
    'iframe[title*="email capture" i]',
    'iframe[title*="newsletter" i]',
    '[role="dialog"][aria-label*="newsletter" i]',
    '[role="dialog"][aria-label*="email signup" i]',
    '[id*="newsletter-popup" i]',
    '[class*="newsletter-modal" i]',
    '[data-testid="email-capture-modal"]',
    '[data-rp-muted-promo]',
  ];
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :is(${overlays.join(',')}) {
      display: none !important;
      pointer-events: none !important;
    }
    [data-rp-muted-promo] + .modal-backdrop, .modal-backdrop:has(+ [data-rp-muted-promo]) {
      display: none !important;
    }
    :is(html,body):is([style*="overflow: hidden"],[style*="overflow:hidden"]):has(.fb_lightbox-overlay,.bx-curtain,[data-rp-muted-promo]):not(:has(dialog[open],[aria-modal="true"]:not([data-rp-muted-promo]))) {
      overflow: auto !important;
    }
  `);
  document.adoptedStyleSheets.push(sheet);

  // A new vendor may use a different container. Require a centered overlay
  // and promotional copy instead of suppressing every dialog on the site.
  const candidates =
    '[role="dialog"], [aria-modal="true"], [class*="popup" i], [class*="modal" i], [class*="overlay" i]';
  const promo =
    /newsletter|subscribe (?:now|to)|sign up (?:for|and get)|unlock (?:your|\d)|(?:\d+%|\$\d+) off|exclusive (?:deals|offers)/i;
  const protectedContent =
    'dialog, [data-testid="cookie-consent-banner"], input[type=password], input[autocomplete^="cc-"], [data-radix-focus-guard]';
  function check(node) {
    if (node.matches(protectedContent) || node.querySelector(protectedContent)) return;
    const text = node.textContent.trim();
    if (
      text.length > 1600 ||
      !promo.test(text) ||
      /log in|sign in|checkout|payment|privacy choices/i.test(text)
    )
      return;
    const { left, top, right, bottom } = node.getBoundingClientRect();
    if (left > innerWidth / 2 || right < innerWidth / 2 || top > innerHeight / 2 || bottom < innerHeight / 2)
      return;
    if (!['fixed', 'absolute'].includes(getComputedStyle(node).position)) return;
    node.setAttribute('data-rp-muted-promo', '');
  }
  const observer = new MutationObserver((records) => {
    const pending = new Set();
    for (const record of records) {
      const parent = record.target.closest?.(candidates);
      if (parent) pending.add(parent);
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(candidates)) pending.add(node);
        node.querySelectorAll(candidates).forEach((item) => pending.add(item));
      }
    }
    pending.forEach(check);
  });
  observer.observe(document, { subtree: true, childList: true });
  document.querySelectorAll(candidates).forEach(check);
  globalThis['block-popups'] = () => {
    observer.disconnect();
    document
      .querySelectorAll('[data-rp-muted-promo]')
      .forEach((node) => node.removeAttribute('data-rp-muted-promo'));
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
    delete globalThis['block-popups'];
  };
})();
