chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'amp:settings:get') {
    getAmplitudeSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === 'amp:settings:set') {
    saveAmplitudeSettings(message.patch || {})
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === 'amp:catalog:get') {
    fetchAmplitudeCatalog({ force: Boolean(message.force) })
      .then((catalog) => sendResponse({ ok: true, catalog }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:testers:check') {
    checkAmplitudeTesters(message.experiments || [], message.identity || {})
      .then((live) => sendResponse({ ok: true, live }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:treatment:set') {
    const variant =
      message.variant !== undefined ? message.variant : message.enabled ? AMP_TREATMENT_VARIANT : null;
    setAmplitudeVariant(message.experiment, variant, message.identity || {}, message.targetMode)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:tracked:remove') {
    removeTrackedExperiment(message.experiment, message.identity || {}, message.targetMode)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:tracked:sync') {
    syncTrackedExperiments(message.identity || {})
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:wait-for-eval') {
    waitForAmplitudeEvaluation(message)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (message?.type === 'amp:eval:check') {
    checkAmplitudeEvalStatus(message)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
});
const AMP_SETTINGS_KEY = 'amplitudeSettings';
const AMP_DEFAULT_API_KEY = '';
const AMP_CATALOG_TTL_MS = 60_000;
const AMP_MAX_PAGES = 10;
const AMP_TREATMENT_VARIANT = 'treatment';

const DEFAULT_AMP_SETTINGS = {
  apiKey: AMP_DEFAULT_API_KEY,
  region: 'us',
  deploymentId: '',
  targetMode: 'device',
  tracked: {},
};

let ampCatalogCache = null;

function ampBaseUrl(region) {
  return region === 'eu' ? 'https://experiment.eu.amplitude.com' : 'https://experiment.amplitude.com';
}

function ampEvalBaseUrl(region) {
  return region === 'eu' ? 'https://api.lab.eu.amplitude.com' : 'https://api.lab.amplitude.com';
}

function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function normalizeVariantOptions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    const key = typeof v === 'string' ? v.trim() : typeof v?.key === 'string' ? v.key.trim() : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const name =
      typeof v === 'object' && v && typeof v.name === 'string' && v.name.trim() ? v.name.trim() : key;
    out.push({ key, name });
  }
  return out;
}

function normalizeTrackedEntry(entry, fallbackKey) {
  if (!entry || typeof entry !== 'object') return null;
  const key = String(entry.key || fallbackKey || '').trim();
  if (!key) return null;
  let variant = null;
  if (Object.prototype.hasOwnProperty.call(entry, 'variant')) {
    variant = entry.variant ? String(entry.variant) : null;
  } else if (entry.treatment) {
    variant = AMP_TREATMENT_VARIANT;
  }
  const variants = normalizeVariantOptions(entry.variantOptions || entry.variants);
  return {
    id: entry.id != null ? String(entry.id) : '',
    projectId: entry.projectId != null ? String(entry.projectId) : '',
    key,
    name: String(entry.name || key),
    variant,
    treatment: Boolean(variant && variant !== 'control'),
    variants: variants.map((v) => v.key),
    variantOptions: variants,
    bucketingKey: entry.bucketingKey ? String(entry.bucketingKey) : '',
    deployments: Array.isArray(entry.deployments) ? entry.deployments.map(String) : [],
    deploymentLabels: Array.isArray(entry.deploymentLabels) ? entry.deploymentLabels.map(String) : [],
    updatedAt: Number(entry.updatedAt) || Date.now(),
  };
}

function normalizeAmplitudeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const tracked = {};
  if (src.tracked && typeof src.tracked === 'object') {
    for (const [k, v] of Object.entries(src.tracked)) {
      const normalized = normalizeTrackedEntry(v, k);
      if (normalized) tracked[normalized.key] = normalized;
    }
  }
  const rawKey = typeof src.apiKey === 'string' ? src.apiKey.trim() : '';
  return {
    apiKey: rawKey || AMP_DEFAULT_API_KEY,
    region: src.region === 'eu' ? 'eu' : 'us',
    deploymentId: typeof src.deploymentId === 'string' ? src.deploymentId : '',
    targetMode: src.targetMode === 'user' ? 'user' : 'device',
    tracked,
  };
}

async function getAmplitudeSettings() {
  const stored = await chrome.storage.local.get({ [AMP_SETTINGS_KEY]: DEFAULT_AMP_SETTINGS });
  return normalizeAmplitudeSettings(stored[AMP_SETTINGS_KEY]);
}

async function saveAmplitudeSettings(patch) {
  const current = await getAmplitudeSettings();
  const next = normalizeAmplitudeSettings({
    ...current,
    ...(patch || {}),
    tracked:
      patch && Object.prototype.hasOwnProperty.call(patch, 'tracked') ? patch.tracked : current.tracked,
  });
  if (next.apiKey !== current.apiKey || next.region !== current.region) {
    ampCatalogCache = null;
  }
  await chrome.storage.local.set({ [AMP_SETTINGS_KEY]: next });
  return next;
}

async function ampFetch(apiKey, region, path, { method = 'GET', body = undefined } = {}) {
  if (!apiKey) {
    throw new Error('Amplitude Management API key is not configured.');
  }
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${ampBaseUrl(region)}${path}`, init);
  const text = await response.text();
  let parsed = text;
  const trimmed = text.trim();
  if (trimmed && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) {
    const detail =
      (parsed && typeof parsed === 'object' && (parsed.message || parsed.error || parsed.detail)) ||
      trimmed ||
      response.statusText;
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Amplitude auth failed (${response.status}) — check your Management API key.`);
    }
    const err = new Error(`Amplitude API ${response.status}: ${detail}`);
    err.status = response.status;
    throw err;
  }
  return parsed;
}

async function ampFetchAllPages(apiKey, region, basePath, listKey) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < AMP_MAX_PAGES; page += 1) {
    const sep = basePath.includes('?') ? '&' : '?';
    const url = `${basePath}${sep}limit=1000${
      cursor != null ? `&cursor=${encodeURIComponent(String(cursor))}` : ''
    }`;
    const data = await ampFetch(apiKey, region, url);
    const batch = Array.isArray(data) ? data : Array.isArray(data?.[listKey]) ? data[listKey] : [];
    items.push(...batch);
    const nextCursor = data && typeof data === 'object' ? data.nextCursor : null;
    if (!nextCursor || nextCursor === cursor || batch.length === 0) break;
    cursor = nextCursor;
  }
  return items;
}

function isEligibleAmplitudeExperiment(exp) {
  if (!exp || typeof exp !== 'object') return false;
  if (exp.deleted || exp.archived || exp.enabled !== true || exp.state !== 'running') return false;
  return normalizeVariantOptions(exp.variants).length > 0;
}

async function fetchAmplitudeCatalog({ force = false } = {}) {
  const settings = await getAmplitudeSettings();
  if (!settings.apiKey) {
    return {
      deployments: [],
      experiments: [],
      totalCount: 0,
      eligibleCount: 0,
      fetchedAt: null,
    };
  }

  const cacheKey = `${settings.region}:${settings.apiKey}`;
  if (
    !force &&
    ampCatalogCache &&
    ampCatalogCache.cacheKey === cacheKey &&
    Date.now() - ampCatalogCache.fetchedAt < AMP_CATALOG_TTL_MS
  ) {
    return ampCatalogCache.data;
  }

  const [rawDeployments, rawExperiments] = await Promise.all([
    ampFetchAllPages(settings.apiKey, settings.region, '/api/1/deployments', 'deployments').catch(() => []),
    ampFetchAllPages(
      settings.apiKey,
      settings.region,
      '/api/1/experiments?includeArchived=false',
      'experiments'
    ),
  ]);

  const deployments = rawDeployments
    .filter((d) => d && !d.deleted)
    .map((d) => ({
      id: String(d.id),
      label: String(d.label || d.key || d.id),
      key: d.key ? String(d.key) : '',
      projectId: d.projectId != null ? String(d.projectId) : '',
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const deploymentLookup = new Map();
  for (const dep of deployments) {
    deploymentLookup.set(dep.id, dep);
    deploymentLookup.set(dep.label, dep);
    if (dep.key) deploymentLookup.set(dep.key, dep);
  }

  const experiments = [];
  for (const exp of rawExperiments) {
    if (!isEligibleAmplitudeExperiment(exp)) continue;
    const rawDeps = Array.isArray(exp.deployments) ? exp.deployments : [];
    const depIds = [];
    const depLabels = [];
    for (const rawDep of rawDeps) {
      const ref =
        typeof rawDep === 'object' && rawDep ? String(rawDep.id || rawDep.label || '') : String(rawDep || '');
      if (!ref) continue;
      const found = deploymentLookup.get(ref);
      depIds.push(found ? found.id : ref);
      depLabels.push(found ? found.label : ref);
    }
    const isWeb =
      String(exp.deliveryMethod || '').toLowerCase() === 'web' ||
      depLabels.some((label) => /web/i.test(label));
    const variantOptions = normalizeVariantOptions(exp.variants);
    const variants = variantOptions.map((v) => v.key);

    experiments.push({
      id: String(exp.id),
      projectId: exp.projectId != null ? String(exp.projectId) : '',
      key: String(exp.key),
      name: String(exp.name || exp.key),
      description: typeof exp.description === 'string' ? exp.description : '',
      state: String(exp.state || (exp.enabled ? 'active' : '')),
      enabled: Boolean(exp.enabled),
      bucketingKey: String(exp.bucketingKey || 'device_id'),
      deployments: depIds,
      deploymentLabels: depLabels,
      isWeb,
      variants,
      variantOptions,
    });
  }

  experiments.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  const data = {
    deployments,
    experiments,
    totalCount: rawExperiments.length,
    eligibleCount: experiments.length,
    fetchedAt: Date.now(),
  };

  ampCatalogCache = { cacheKey, fetchedAt: data.fetchedAt, data };
  return data;
}

function resolveTesterId(experiment, identity, targetMode = 'device') {
  if (targetMode === 'user') {
    if (identity?.userId) return String(identity.userId);
    throw new Error('No user_id found on this page — sign in first or switch to Device ID.');
  }
  if (identity?.deviceId) return String(identity.deviceId);
  throw new Error('No AMP_* device_id cookie found on this page yet.');
}

function extractInclusionList(data) {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.inclusions)
    ? data.inclusions
    : Array.isArray(data?.users)
    ? data.users
    : [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        return item.user_id || item.userId || item.device_id || item.deviceId || item.id || '';
      }
      return '';
    })
    .filter(Boolean);
}

async function getVariantInclusions(apiKey, region, experimentId, variantKey) {
  const data = await ampFetch(
    apiKey,
    region,
    `/api/1/experiments/${encodeURIComponent(experimentId)}/variants/${encodeURIComponent(variantKey)}/users`
  );
  return extractInclusionList(data);
}

async function addVariantTester(apiKey, region, experimentId, variantKey, testerId) {
  await ampFetch(
    apiKey,
    region,
    `/api/1/experiments/${encodeURIComponent(experimentId)}/variants/${encodeURIComponent(variantKey)}/users`,
    {
      method: 'POST',
      body: { inclusions: [testerId] },
    }
  );
}

async function removeVariantTester(apiKey, region, experimentId, variantKey, testerId) {
  const basePath = `/api/1/experiments/${encodeURIComponent(experimentId)}/variants/${encodeURIComponent(
    variantKey
  )}`;
  let bulkOk = false;
  try {
    await ampFetch(apiKey, region, `${basePath}/bulk-delete-users`, {
      method: 'DELETE',
      body: { users: [testerId] },
    });
    bulkOk = true;
  } catch {
    /* fall through to index-based removal below */
  }

  // Verify / fallback: check the live inclusion list and delete by index if still present.
  // (Handles bulk-delete endpoint differences, 400/404/405 responses, or duplicate entries.)
  let list;
  try {
    list = await getVariantInclusions(apiKey, region, experimentId, variantKey);
  } catch (err) {
    if (bulkOk) return;
    throw err;
  }

  // Delete from highest index down so earlier indices don't shift.
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] === testerId) {
      await ampFetch(apiKey, region, `${basePath}/users/${i}`, { method: 'DELETE' });
    }
  }
}

async function removeTesterFromVariants(apiKey, region, experimentId, variantKeys, testerId) {
  const unique = [...new Set((variantKeys || []).filter(Boolean))];
  const errors = [];
  await Promise.all(
    unique.map((variantKey) =>
      removeVariantTester(apiKey, region, experimentId, variantKey, testerId).catch((err) => {
        if (err?.status !== 404) {
          errors.push(`${variantKey}: ${err?.message || String(err)}`);
        }
      })
    )
  );
  if (errors.length) {
    throw new Error(`Could not remove tester from variant (${errors.join('; ')})`);
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const i = nextIndex;
      nextIndex += 1;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

function knownVariantKeysFor(experiment, existingTracked = null) {
  const fromExp = normalizeVariantOptions(experiment?.variantOptions || experiment?.variants).map(
    (v) => v.key
  );
  const fromTracked = normalizeVariantOptions(
    existingTracked?.variantOptions || existingTracked?.variants
  ).map((v) => v.key);
  const extras = [existingTracked?.variant, experiment?.variant].filter(Boolean);
  const merged = [...new Set([...fromExp, ...fromTracked, ...extras])];
  return merged.length ? merged : [AMP_TREATMENT_VARIANT];
}

async function checkAmplitudeTesters(experiments, identity) {
  const settings = await getAmplitudeSettings();
  if (!settings.apiKey || !Array.isArray(experiments) || experiments.length === 0) return {};
  const live = {};
  await runWithConcurrency(experiments, 4, async (exp) => {
    if (!exp?.id || !exp?.key) return;
    let testerId;
    try {
      testerId = resolveTesterId(exp, identity, settings.targetMode);
    } catch {
      return;
    }
    const existing = settings.tracked[exp.key];
    const variantKeys = knownVariantKeysFor(exp, existing);
    let matched = null;
    for (const vKey of variantKeys) {
      try {
        const list = await getVariantInclusions(settings.apiKey, settings.region, exp.id, vKey);
        if (list.includes(testerId)) {
          matched = vKey;
          break;
        }
      } catch {
        /* ignore individual variant error */
      }
    }
    live[exp.key] = matched;
  });
  return live;
}

async function setAmplitudeVariant(experiment, rawVariant, identity, targetMode) {
  if (!experiment?.id || !experiment?.key) {
    throw new Error('Missing experiment id or key.');
  }
  const settings = await getAmplitudeSettings();
  const catalog = await fetchAmplitudeCatalog({ force: true });
  const running = catalog.experiments.find((e) => e.id === experiment.id && e.key === experiment.key);
  if (!running || (rawVariant && !running.variants.includes(rawVariant))) {
    throw new Error('This experiment or variant is no longer available. Refresh experiments.');
  }
  experiment = running;
  const existing = settings.tracked[experiment.key] || null;
  const testerId = resolveTesterId(experiment, identity, targetMode ?? settings.targetMode);
  const variantKey = typeof rawVariant === 'string' && rawVariant.trim() ? rawVariant.trim() : null;
  const allVariants = knownVariantKeysFor(experiment, existing);

  if (variantKey) {
    // Amplitude rejects duplicate inclusions across variants, so clear other variants first.
    const otherVariants = allVariants.filter((v) => v !== variantKey);
    if (otherVariants.length) {
      await removeTesterFromVariants(
        settings.apiKey,
        settings.region,
        experiment.id,
        otherVariants,
        testerId
      );
    }
    await addVariantTester(settings.apiKey, settings.region, experiment.id, variantKey, testerId);
  } else {
    await removeTesterFromVariants(settings.apiKey, settings.region, experiment.id, allVariants, testerId);
  }

  const nextTracked = {
    ...settings.tracked,
    [experiment.key]: normalizeTrackedEntry(
      {
        ...existing,
        ...experiment,
        variant: variantKey,
        treatment: Boolean(variantKey && variantKey !== 'control'),
        updatedAt: Date.now(),
      },
      experiment.key
    ),
  };
  const updated = await saveAmplitudeSettings({ tracked: nextTracked });
  return {
    settings: updated,
    key: experiment.key,
    variant: variantKey,
    inTreatment: Boolean(variantKey && variantKey !== 'control'),
    testerId,
  };
}

async function removeTrackedExperiment(experiment, identity, targetMode) {
  if (!experiment?.key) {
    throw new Error('Missing experiment key.');
  }
  const settings = await getAmplitudeSettings();
  const existing = settings.tracked[experiment.key];
  const target = { ...existing, ...experiment };
  if (settings.apiKey && target.id && (existing?.variant || existing?.treatment)) {
    const testerId = resolveTesterId(target, identity, targetMode ?? settings.targetMode);
    const variantKeys = existing?.variant ? [existing.variant] : knownVariantKeysFor(target, existing);
    await removeTesterFromVariants(settings.apiKey, settings.region, target.id, variantKeys, testerId);
  }
  const nextTracked = { ...settings.tracked };
  delete nextTracked[experiment.key];
  const updated = await saveAmplitudeSettings({ tracked: nextTracked });
  return { settings: updated, key: experiment.key };
}

async function syncTrackedExperiments(identity) {
  const settings = await getAmplitudeSettings();
  if (!settings.apiKey) {
    throw new Error('Amplitude Management API key is not configured.');
  }
  const catalog = await fetchAmplitudeCatalog({ force: true });
  const entries = catalog.experiments.flatMap((exp) => {
    const saved = settings.tracked[exp.key];
    return saved?.id === exp.id && exp.variants.includes(saved.variant)
      ? [{ ...exp, variant: saved.variant }]
      : [];
  });
  const live = {};
  const errors = [];
  await runWithConcurrency(entries, 4, async (entry) => {
    try {
      const testerId = resolveTesterId(entry, identity, settings.targetMode);
      const otherVariants = knownVariantKeysFor(entry, entry).filter((v) => v !== entry.variant);
      if (otherVariants.length) {
        await removeTesterFromVariants(settings.apiKey, settings.region, entry.id, otherVariants, testerId);
      }
      await addVariantTester(settings.apiKey, settings.region, entry.id, entry.variant, testerId);
      live[entry.key] = entry.variant;
    } catch (error) {
      errors.push(`${entry.key}: ${error?.message || String(error)}`);
    }
  });
  return { settings, live, errors };
}

function evalMatchesExpected(variantObj, expectedItem) {
  const key =
    variantObj && typeof variantObj === 'object' ? variantObj.key ?? variantObj.value ?? null : null;
  const meta =
    variantObj &&
    typeof variantObj === 'object' &&
    variantObj.metadata &&
    typeof variantObj.metadata === 'object'
      ? variantObj.metadata
      : null;
  const isDefault = meta?.default === true;
  const expectedVariant =
    expectedItem && Object.prototype.hasOwnProperty.call(expectedItem, 'variant')
      ? expectedItem.variant || null
      : expectedItem?.treatment
      ? AMP_TREATMENT_VARIANT
      : null;

  if (expectedVariant) {
    return !isDefault && key === expectedVariant;
  }
  // Cleared from tester slots: propagated once unassigned, default, or no longer from individual inclusion.
  if (!key || isDefault) return true;
  const seg = typeof meta?.segmentName === 'string' ? meta.segmentName : '';
  if (seg && !/individual|inclusion|tester/i.test(seg)) return true;
  return false;
}

async function resolveEvalDeploymentKey({ deploymentKey, deploymentId, isProdHost, expected }) {
  if (deploymentKey) return deploymentKey;
  const catalog = await fetchAmplitudeCatalog({ force: false }).catch(() => null);
  const deployments = catalog?.deployments || [];
  if (!deployments.length) return '';

  const findByRef = (ref) =>
    deployments.find((d) => d.key && (d.id === ref || d.label === ref || d.key === ref));

  if (deploymentId && deploymentId !== '__web__' && deploymentId !== '__all__') {
    const chosen = findByRef(deploymentId);
    if (chosen?.key) return chosen.key;
  }

  const preferred = isProdHost
    ? deployments.find((d) => d.key && /^web[-_]?prod/i.test(d.label)) ||
      deployments.find((d) => d.key && /web.*prod/i.test(d.label))
    : deployments.find((d) => d.key && /^web[-_]?stag/i.test(d.label)) ||
      deployments.find((d) => d.key && /web.*stag/i.test(d.label));
  if (preferred?.key) return preferred.key;

  for (const item of expected || []) {
    for (const ref of item.deployments || []) {
      const match = findByRef(ref);
      if (match?.key) return match.key;
    }
  }
  return deployments.find((d) => d.key)?.key || '';
}

async function fetchAmplitudeEvaluationVariants({ region, deploymentKey, identity, flagKeys }) {
  const user = {};
  if (identity?.deviceId) user.device_id = String(identity.deviceId);
  if (identity?.userId) user.user_id = String(identity.userId);
  const headers = {
    Authorization: `Api-Key ${deploymentKey}`,
    'X-Amp-Exp-User': toBase64Url(JSON.stringify(user)),
    'X-Amp-Exp-Track': 'no-track',
    'X-Amp-Exp-Exposure-Track': 'no-track',
  };
  if (Array.isArray(flagKeys) && flagKeys.length) {
    headers['X-Amp-Exp-Flag-Keys'] = toBase64Url(JSON.stringify(flagKeys));
  }
  const response = await fetch(`${ampEvalBaseUrl(region)}/sdk/v2/vardata?v=0`, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`Amplitude eval ${response.status}`);
  }
  return response.json();
}

// Runs in the tab's isolated world. Only return whether the server-rendered
// assignments agree, never the page payload or the user's cookies.
function inspectExperimentPage(url, expected, previousStart) {
  if (location.href !== url) return { status: 'navigated' };
  const start = performance.timeOrigin;
  if (!expected) return { start };
  if (start === previousStart || document.readyState !== 'complete') return { status: 'loading' };

  // Next can split the serialized props across multiple inline Flight chunks.
  let flight = '';
  for (const script of document.querySelectorAll('script:not([src])')) {
    const chunks = script.textContent.matchAll(/self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g);
    for (const [, chunk] of chunks) {
      try {
        flight += JSON.parse(chunk);
      } catch {
        return { status: 'unknown' };
      }
    }
  }
  for (const [, json] of flight.matchAll(/"experiments":(\{[^{}]*\})/g)) {
    let assignments;
    try {
      assignments = JSON.parse(json);
    } catch {
      continue;
    }
    if (!Object.values(assignments).every((value) => value === null || typeof value === 'string')) continue;
    if (!Object.keys(assignments).length) continue;
    const matches = expected.every(({ key, value }) => (assignments[key] ?? null) === value);
    return { start, status: matches ? 'matched' : 'stale' };
  }
  return { status: 'unknown' };
}

async function reloadAndCheckPage(tabId, url, expected, isSuperseded) {
  const inspect = async (items, start) => {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      func: inspectExperimentPage,
      args: [url, items, start],
    });
    return frame?.result;
  };
  let page = await inspect(null, null);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!page?.start || isSuperseded()) return { synced: false, reloaded: attempt > 0, superseded: true };
    const previousStart = page.start;
    await chrome.tabs.reload(tabId, { bypassCache: true });
    const deadline = Date.now() + 12000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (isSuperseded()) return { synced: false, reloaded: true, superseded: true };
      // During navigation the old document may be gone before the new one exists.
      page = await inspect(expected, previousStart).catch(() => null);
      if (page && page.status !== 'loading') break;
    } while (Date.now() < deadline);

    if (page?.status === 'matched') return { synced: true, reloaded: true };
    if (page?.status !== 'stale') {
      return {
        synced: false,
        reloaded: true,
        error: 'Amplitude updated, but the page assignment could not be verified.',
      };
    }
    if (attempt === 0) {
      // Give hydration time to finish. Never retry on a different page or document.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const current = await inspect(null, null).catch(() => null);
      if (current?.start !== page.start) return { synced: false, reloaded: true, superseded: true };
    }
  }
  return {
    synced: false,
    reloaded: true,
    error:
      'Amplitude updated, but ResortPass still returned a different variant. Check the current ID and try again.',
  };
}

const tabEvalWaitSeq = new Map();

async function waitForAmplitudeEvaluation({
  expected = [],
  deploymentKey = '',
  deploymentId = '',
  isProdHost = false,
  identity = {},
  autoReloadTabId = null,
  tabUrl = null,
  timeoutMs = 20_000,
  pollIntervalMs = 600,
} = {}) {
  const items = Array.isArray(expected) ? expected.filter((item) => item && item.key) : [];
  let seq = null;
  if (autoReloadTabId != null) {
    seq = (tabEvalWaitSeq.get(autoReloadTabId) || 0) + 1;
    tabEvalWaitSeq.set(autoReloadTabId, seq);
  }
  const isSuperseded = () => autoReloadTabId != null && tabEvalWaitSeq.get(autoReloadTabId) !== seq;
  if (!items.length || (!identity?.deviceId && !identity?.userId)) {
    return { synced: false, reloaded: false, reason: 'Missing experiment or identity' };
  }

  const settings = await getAmplitudeSettings();
  const key = await resolveEvalDeploymentKey({
    deploymentKey,
    deploymentId: deploymentId || settings.deploymentId,
    isProdHost,
    expected: items,
  });
  if (!key) return { synced: false, reloaded: false, reason: 'No deployment key' };
  // Match the server's full evaluation. Require a stable result across separate reads.
  let matchingSince = null;
  const startedAt = Date.now();
  let attempts = 0;
  let lastVariants = null;

  while (true) {
    if (isSuperseded()) {
      return {
        synced: false,
        superseded: true,
        reloaded: false,
        attempts,
        elapsedMs: Date.now() - startedAt,
      };
    }
    attempts += 1;
    try {
      lastVariants = await fetchAmplitudeEvaluationVariants({
        region: settings.region,
        deploymentKey: key,
        identity,
      });
      if (isSuperseded()) {
        return {
          synced: false,
          superseded: true,
          reloaded: false,
          attempts,
          elapsedMs: Date.now() - startedAt,
        };
      }
      const matches =
        lastVariants &&
        typeof lastVariants === 'object' &&
        !Array.isArray(lastVariants) &&
        items.every((item) => evalMatchesExpected(lastVariants[item.key], item));
      if (!matches) matchingSince = null;
      else matchingSince ??= Date.now();
    } catch {
      matchingSince = null;
    }
    if (matchingSince !== null && Date.now() - matchingSince >= 1200) {
      const expectedPage = items.map(({ key }) => {
        const actual = lastVariants[key];
        return { key, value: actual?.value ?? actual?.key ?? null };
      });
      const result =
        autoReloadTabId == null
          ? { synced: true, reloaded: false }
          : await reloadAndCheckPage(autoReloadTabId, tabUrl, expectedPage, isSuperseded);
      return { ...result, attempts, elapsedMs: Date.now() - startedAt, variants: lastVariants };
    }
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      return {
        synced: false,
        timedOut: true,
        reloaded: false,
        attempts,
        elapsedMs: Date.now() - startedAt,
        variants: lastVariants,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining)));
  }
}

async function resolveEvalDeploymentKeys({ deploymentKey, deploymentId, isProdHost }) {
  if (deploymentKey) return [deploymentKey];
  const catalog = await fetchAmplitudeCatalog({ force: false }).catch(() => null);
  const deployments = (catalog?.deployments || []).filter((d) => d.key);
  if (!deployments.length) return [];

  if (deploymentId === '__all__') {
    return deployments.slice(0, 6).map((d) => d.key);
  }
  if (deploymentId === '__web__') {
    const web = deployments.filter((d) => /web/i.test(d.label));
    return (web.length ? web : deployments).slice(0, 6).map((d) => d.key);
  }
  if (deploymentId) {
    const chosen = deployments.find(
      (d) => d.id === deploymentId || d.label === deploymentId || d.key === deploymentId
    );
    if (chosen?.key) return [chosen.key];
  }
  const preferred = isProdHost
    ? deployments.find((d) => /^web[-_]?prod/i.test(d.label)) ||
      deployments.find((d) => /web.*prod/i.test(d.label))
    : deployments.find((d) => /^web[-_]?stag/i.test(d.label)) ||
      deployments.find((d) => /web.*stag/i.test(d.label));
  if (preferred?.key) return [preferred.key];
  const web = deployments.filter((d) => /web/i.test(d.label));
  return (web.length ? web : deployments).slice(0, 4).map((d) => d.key);
}

async function checkAmplitudeEvalStatus({
  deploymentKey = '',
  deploymentId = '',
  isProdHost = false,
  identity = {},
  flagKeys = [],
} = {}) {
  if (!identity?.deviceId && !identity?.userId) return { live: {}, variants: {} };
  const settings = await getAmplitudeSettings();
  const keys = await resolveEvalDeploymentKeys({
    deploymentKey,
    deploymentId: deploymentId || settings.deploymentId,
    isProdHost,
  });
  if (!keys.length) throw new Error('No Amplitude deployment available.');
  let evaluated = false;

  const live = {};
  const variants = {};
  if (Array.isArray(flagKeys)) {
    for (const k of flagKeys) {
      if (k) live[k] = null;
    }
  }

  await Promise.all(
    keys.map(async (depKey) => {
      try {
        const result = await fetchAmplitudeEvaluationVariants({
          region: settings.region,
          deploymentKey: depKey,
          identity,
          flagKeys: Array.isArray(flagKeys) && flagKeys.length && keys.length === 1 ? flagKeys : undefined,
        });
        if (!result || typeof result !== 'object') return;
        evaluated = true;
        for (const [flagKey, variant] of Object.entries(result)) {
          variants[flagKey] = variant;
          const val = variant && typeof variant === 'object' ? variant.key ?? variant.value ?? null : null;
          const isDefault = Boolean(
            variant && typeof variant === 'object' && variant.metadata?.default === true
          );
          if (!isDefault && typeof val === 'string' && val) {
            live[flagKey] = val;
          } else if (!(flagKey in live)) {
            live[flagKey] = null;
          }
        }
      } catch {
        /* ignore single deployment eval failure */
      }
    })
  );

  if (!evaluated) throw new Error('Could not evaluate this identity. Refresh to try again.');
  return { live, variants };
}
