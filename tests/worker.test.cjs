const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function worker() {
  let now = 0;
  const reloads = [];
  const context = vm.createContext({
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      storage: { local: { get: async (defaults) => defaults } },
      tabs: { reload: (...args) => reloads.push(args) },
      scripting: {
        executeScript: async () => [{ result: { start: reloads.length + 1, status: 'matched' } }],
      },
    },
    Date: { now: () => now },
    setTimeout: (resolve, ms) => {
      now += ms;
      resolve();
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve('../background.js'), 'utf8'), context);
  return { context, reloads };
}
const request = {
  expected: [{ key: 'test', variant: 'treatment' }],
  identity: { deviceId: 'fixture' },
  deploymentKey: 'fixture',
  autoReloadTabId: 10,
  tabUrl: 'https://staging.resortpass.com/',
  timeoutMs: 4000,
};
test('only enabled running experiments can be selected', () => {
  const { context: c } = worker();
  const exp = { state: 'running', enabled: true, variants: ['control', 'treatment'] };
  assert.ok(c.isEligibleAmplitudeExperiment(exp));
  for (const invalid of [
    { state: 'planning' },
    { state: 'decision-made' },
    { state: '' },
    { enabled: false },
    { deleted: true },
    { archived: true },
    { variants: [] },
  ]) {
    assert.equal(c.isEligibleAmplitudeExperiment({ ...exp, ...invalid }), false);
  }
});
test('a transient match does not reload the tab', async () => {
  const { context: c, reloads } = worker();
  let reads = 0;
  c.fetchAmplitudeEvaluationVariants = async () => ({
    test: { key: ++reads === 2 ? 'control' : 'treatment' },
  });
  const result = await c.waitForAmplitudeEvaluation(request);
  assert.equal(reads, 5);
  assert.equal(result.synced, true);
  assert.equal(reloads.length, 1);
  assert.equal(reloads[0][0], 10);
  assert.ok(reloads[0][1].bypassCache);
});
test('timeouts, missing identity, absent deployment and evaluation errors never reload', async () => {
  const { context: c, reloads } = worker();
  c.fetchAmplitudeEvaluationVariants = async () => ({ test: { key: 'control' } });
  assert.ok((await c.waitForAmplitudeEvaluation(request)).timedOut);
  c.fetchAmplitudeEvaluationVariants = async () => {
    throw Error('offline');
  };
  assert.ok((await c.waitForAmplitudeEvaluation(request)).timedOut);
  for (const change of [{ identity: {} }, { deploymentKey: '' }, { expected: [] }]) {
    assert.equal((await c.waitForAmplitudeEvaluation({ ...request, ...change })).synced, false);
  }
  assert.equal(reloads.length, 0);
});
test('superseded wait cannot reload', async () => {
  const { context: c, reloads } = worker();
  c.fetchAmplitudeEvaluationVariants = async () => ({ test: { key: 'treatment' } });
  const [first, second] = await Promise.all([
    c.waitForAmplitudeEvaluation(request),
    c.waitForAmplitudeEvaluation(request),
  ]);
  assert.ok(first.superseded);
  assert.ok(second.synced);
  assert.equal(reloads.length, 1);
});

test('guest edits use the displayed device even when the saved preference is user', async () => {
  const { context: c } = worker();
  const exp = { id: '1', key: 'grid', variants: ['control', 'treatment'] };
  const settings = { targetMode: 'user', tracked: {}, apiKey: 'fixture' };
  const identity = { deviceId: 'guest' };
  c.getAmplitudeSettings = async () => settings;
  c.fetchAmplitudeCatalog = async () => ({ experiments: [exp] });
  c.saveAmplitudeSettings = async (patch) => Object.assign(settings, patch);
  const writes = [];
  c.removeTesterFromVariants = async (...args) => writes.push(args.at(-1));
  c.addVariantTester = async (...args) => writes.push(args.at(-1));
  await c.setAmplitudeVariant(exp, 'treatment', identity, 'device');
  await c.removeTrackedExperiment(exp, identity, 'device');
  assert.deepEqual(writes, ['guest', 'guest', 'guest']);
  assert.equal(settings.targetMode, 'user');
});

function renderedPage(c, reloads, variants) {
  c.location = { href: request.tabUrl };
  c.document = {
    readyState: 'complete',
    querySelectorAll() {
      const variant = variants[reloads.length - 1];
      if (variant === undefined) return [];
      const props = JSON.stringify({ experiments: { test: variant, other: 'control' } });
      return [props.slice(0, 12), props.slice(12)].map((chunk) => ({
        textContent: 'self.__next_f.push([1,' + JSON.stringify(chunk) + '])',
      }));
    },
  };
  c.chrome.scripting.executeScript = async ({ func, args }) => {
    c.performance = { timeOrigin: reloads.length + 1 };
    return [{ result: func(...args) }];
  };
  c.fetchAmplitudeEvaluationVariants = async () => ({ test: { key: 'treatment' } });
}

test('a stale server render gets one automatic retry and is checked again', async () => {
  const { context: c, reloads } = worker();
  renderedPage(c, reloads, ['control', 'treatment']);
  const result = await c.waitForAmplitudeEvaluation(request);
  assert.equal(result.synced, true);
  assert.equal(reloads.length, 2);
});
test('a fresh server render needs only one reload', async () => {
  const { context: c, reloads } = worker();
  renderedPage(c, reloads, ['treatment']);
  assert.ok((await c.waitForAmplitudeEvaluation(request)).synced);
  assert.equal(reloads.length, 1);
});
test('persistent mismatch and unavailable page data cannot loop or claim success', async () => {
  for (const variants of [['control', 'control'], []]) {
    const { context: c, reloads } = worker();
    renderedPage(c, reloads, variants);
    const result = await c.waitForAmplitudeEvaluation(request);
    assert.equal(result.synced, false);
    assert.ok(result.error);
    assert.equal(reloads.length, variants.length || 1);
  }
});
test('the retry leaves a different page alone', async () => {
  const { context: c, reloads } = worker();
  renderedPage(c, reloads, ['control']);
  const inspect = c.chrome.scripting.executeScript;
  c.chrome.scripting.executeScript = async (args) => {
    const response = await inspect(args);
    if (response[0].result.status === 'stale') c.location.href += 'different';
    return response;
  };
  assert.ok((await c.waitForAmplitudeEvaluation(request)).superseded);
  assert.equal(reloads.length, 1);
});
