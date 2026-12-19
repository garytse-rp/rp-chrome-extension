const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function consentPage({ port = '8000', label = 'I agree', status = '' } = {}) {
  const clicks = [];
  const timers = new Set();
  const banner = {
    querySelector: () => ({ textContent: status }),
    querySelectorAll: () =>
      ['Manage preferences', 'Only essential', label].map((textContent) => ({
        textContent,
        click() {
          clicks.push(textContent);
        },
      })),
  };
  const document = { adoptedStyleSheets: [], querySelector: () => banner };
  const context = vm.createContext({
    location: { protocol: 'http:', port },
    document,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CSSStyleSheet: class {
      replaceSync(text) {
        this.text = text;
      }
    },
    setTimeout(callback) {
      timers.add(callback);
      return callback;
    },
    clearTimeout(callback) {
      timers.delete(callback);
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve('../auto-consent.js'), 'utf8'), context);
  function tick() {
    const [callback] = timers;
    if (!callback) return;
    timers.delete(callback);
    callback();
  }
  return { clicks, context, document, tick };
}

test('accepts only the banner agreement and stops retrying once it closes', () => {
  const { clicks, document, tick } = consentPage({ label: 'Acepto' });
  assert.match(document.adoptedStyleSheets[0].text, /cookie-consent-banner/);
  tick();
  document.querySelector = () => null;
  tick();
  tick();
  assert.deepEqual(clicks, ['Acepto', 'Acepto']);
});

test('unrecognized copy and failed saves restore the banner without choosing another button', () => {
  for (const props of [{ label: 'Continue' }, { status: 'Could not save' }]) {
    const { clicks, document, tick } = consentPage(props);
    for (let n = 0; n < 32; n++) tick();
    assert.equal(document.adoptedStyleSheets.length, 0);
    assert.deepEqual(clicks, []);
  }
});

test('disabling stops retries and restores the original document', () => {
  const { context, document, clicks, tick } = consentPage();
  context['auto-consent']();
  tick();
  assert.deepEqual(clicks, ['I agree']);
  assert.equal(document.adoptedStyleSheets.length, 0);
});

test('other local apps are left alone', () => {
  const { document, clicks } = consentPage({ port: '3000' });
  assert.equal(document.adoptedStyleSheets.length, 0);
  assert.deepEqual(clicks, []);
});
