const byId = (id) => document.getElementById(id);
const list = byId('list');
const tabs = [...document.querySelectorAll('[role=tab]')];
const connection = byId('connection');
const main = document.querySelector('main');
const environment = byId('environment');
const refreshBtn = document.getElementById('refreshBtn');
const metaBar = document.getElementById('metaBar');
const errorBox = document.getElementById('errorBox');
const expSearch = document.getElementById('expSearch');
const statusBar = document.getElementById('statusBar');
const state = {
  tabId: null,
  tabUrl: '',
  isProdHost: false,
  identity: { deviceId: null, userId: null, cookieName: null },
  settings: { apiKey: '', region: 'us', targetMode: 'device', tracked: {} },
  catalog: { deployments: [], experiments: [], totalCount: 0, eligibleCount: 0, fetchedAt: null },
  loading: false,
  error: null,
  live: {},
  busy: {},
  propagatingKeys: {},
  propagating: false,
  pendingChanges: {},
  query: '',
  highlight: 0,
  tab: 'saved',
  editing: false,
  checking: false,
};

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Injected into the active tab to read AMP_* device_id and amp_user_id cookies.
function readPageAmpContext() {
  const cookies = document.cookie ? document.cookie.split('; ') : [];
  let deviceId = null;
  let userId = null;
  let cookieName = null;
  for (const part of cookies) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq);
    const raw = part.slice(eq + 1);
    if (name === 'amp_user_id' && raw && !userId) {
      try {
        userId = decodeURIComponent(raw);
      } catch {
        userId = raw;
      }
    }
    if (name === 'userInformation' && raw && !userId) {
      try {
        const info = JSON.parse(decodeURIComponent(raw));
        const id = info?.id ?? info?.user?.id ?? info?.data?.id;
        if (id != null && id !== '') userId = String(id);
      } catch {
        /* ignore malformed userInformation cookie */
      }
    }
    if (cookieName || !/^AMP_[a-zA-Z0-9]{10}$/.test(name)) continue;
    try {
      const first = decodeURIComponent(raw);
      const b64 = atob(first);
      let jsonStr = b64;
      try {
        jsonStr = decodeURIComponent(b64);
      } catch {
        /* raw JSON inside base64 */
      }
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed === 'object') {
        cookieName = name;
        if (parsed.deviceId) deviceId = String(parsed.deviceId);
        if (parsed.userId) userId = String(parsed.userId);
      }
    } catch {
      /* ignore malformed cookie */
    }
  }
  return { identity: { deviceId, userId, cookieName } };
}

async function detectActiveTab() {
  state.loginUrl = '';
  state.isProdHost = false;
  state.identity = { deviceId: null, userId: null, cookieName: null };
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    state.tabId = tab.id;
    state.tabUrl = tab.url || '';
    const site = new URL(tab.url);
    if (
      !/^(https?:)$/.test(site.protocol) ||
      !/(^|\.)resortpass\.(com|net)$|^(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)$/.test(site.hostname)
    )
      return;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readPageAmpContext,
    });
    const ctx = results?.[0]?.result;
    if (ctx) {
      state.loginUrl = new URL('/users/account-details', site.origin).href;
      state.identity = ctx.identity || state.identity;
      state.isProdHost = site.hostname === 'www.resortpass.com' || site.hostname === 'resortpass.com';
    }
  } catch {
    // Active tab may be chrome:// or a non-permitted host; fallback gracefully.
  }
}

function webDeployment() {
  if (!state.loginUrl) return null;
  // Never fall back to a server deployment or a different environment.
  const label = state.isProdHost ? /^web[-_]prod(?:uction)?$/i : /^web[-_]staging$/i;
  return state.catalog.deployments.find((d) => d.key && label.test(d.label));
}

function eligibleExperiments() {
  const deployment = webDeployment();
  if (!deployment) return [];
  return state.catalog.experiments.filter((exp) =>
    exp.deployments?.includes(deployment.id) || exp.deploymentLabels?.includes(deployment.label)
  );
}

function matchesQuery(exp, q) {
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const haystack = `${exp.name || ''} ${exp.key || ''} ${exp.id || ''} ${exp.description || ''} ${(
    exp.deploymentLabels || []
  ).join(' ')}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function variantOptionsFor(exp) {
  if (Array.isArray(exp?.variantOptions) && exp.variantOptions.length) return exp.variantOptions;
  if (Array.isArray(exp?.variants) && exp.variants.length) {
    return exp.variants.map((v) =>
      typeof v === 'string' ? { key: v, name: v } : { key: v.key, name: v.name || v.key }
    );
  }
  return [
    { key: 'control', name: 'control' },
    { key: 'treatment', name: 'treatment' },
  ];
}

function isBinaryTreatmentExperiment(exp) {
  const opts = variantOptionsFor(exp);
  const nonControl = opts.filter((v) => v.key !== 'control' && v.key !== 'off');
  return opts.length <= 2 && nonControl.length === 1 && nonControl[0].key === 'treatment';
}

function binaryOffVariantFor(exp) {
  const opts = variantOptionsFor(exp);
  if (opts.some((v) => v.key === 'control')) return 'control';
  if (opts.some((v) => v.key === 'off')) return 'off';
  return null;
}

function desiredVariantFor(trackedEntry) {
  if (!trackedEntry) return null;
  if (Object.prototype.hasOwnProperty.call(trackedEntry, 'variant')) {
    return trackedEntry.variant || null;
  }
  return trackedEntry.treatment ? 'treatment' : null;
}

function formatVariantOptionLabel(opt) {
  if (!opt.name || opt.name.toLowerCase() === opt.key.toLowerCase()) return opt.key;
  return `${opt.name} (${opt.key})`;
}

function findExperiment(key) {
  return eligibleExperiments().find((e) => e.key === key);
}

function currentTypeaheadMatches() {
  return eligibleExperiments().filter((e) => matchesQuery(e, state.query.trim().toLowerCase()));
}

function amplitudeExperimentUrl(exp) {
  if (!exp?.id || !exp?.projectId) return null;
  const host = state.settings.region === 'eu' ? 'https://app.eu.amplitude.com' : 'https://app.amplitude.com';
  return `${host}/experiment/resortpass/${encodeURIComponent(exp.projectId)}/config/${encodeURIComponent(
    exp.id
  )}`;
}

// Keep a signed-in preference without targeting an absent user on a guest tab.
function currentTargetMode() {
  if (!state.identity.userId && state.identity.deviceId) return 'device';
  return state.settings.targetMode === 'user' ? 'user' : 'device';
}

function renderExperimentItem(exp, { showRemove = false, active = false } = {}) {
  const key = exp.key;
  const hasLive = Object.prototype.hasOwnProperty.call(state.live, key);
  const liveVariant = hasLive ? state.live[key] : undefined;

  const currentVariant = state.pendingChanges[key]?.variant ?? liveVariant;
  const busy = Boolean(state.busy[key]);
  const propagatingKey = Boolean(state.propagatingKeys[key]);
  const targetMode = currentTargetMode();
  const isUserBucketed = String(exp.bucketingKey || '').toLowerCase() === 'user_id';
  const missingId = targetMode === 'user' ? !state.identity.userId : !state.identity.deviceId;
  const disabled = busy || state.propagating || state.checking || !exp.id || missingId;
  const isBinary = isBinaryTreatmentExperiment(exp);
  const options = variantOptionsFor(exp);
  const detail = busy
    ? 'Saving…'
    : propagatingKey
    ? 'Confirming…'
    : isBinary && currentVariant
    ? currentVariant === 'treatment'
      ? '<strong>Treatment</strong>'
      : escapeHtml(currentVariant)
    : '';
  const tags = [detail, isUserBucketed ? 'User bucket' : ''].filter(Boolean).join(' · ');
  const missingTitle =
    targetMode === 'user'
      ? 'No user_id found on the active tab (sign in or switch to Device)'
      : 'Open a ResortPass / localhost tab with an AMP_* cookie';

  let controlHtml;
  if (isBinary) {
    const checked = currentVariant === 'treatment';
    const targetLabel = targetMode === 'user' ? 'user ID' : 'device ID';
    const offVariant = binaryOffVariantFor(exp);
    const switchTitle = missingId
      ? missingTitle
      : checked
      ? offVariant
        ? `In treatment (click to pin ${targetLabel} to ${offVariant})`
        : `In treatment tester group (click to remove ${targetLabel})`
      : `Add ${targetLabel} to treatment tester group`;
    controlHtml = `
      <label class="switch" title="${escapeHtml(switchTitle)}">
        <input type="checkbox" aria-label="Treatment for ${escapeHtml(key)}" data-amp-toggle="${escapeHtml(
      key
    )}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        <span class="track"></span>
      </label>
    `;
  } else {
    const selectTitle = missingId ? missingTitle : 'Choose variant tester group';
    const optKeys = new Set(options.map((o) => o.key));
    const allOpts =
      currentVariant && !optKeys.has(currentVariant)
        ? [...options, { key: currentVariant, name: currentVariant }]
        : options;
    const optionHtml = [
      `<option value=""${!currentVariant ? ' selected' : ''}>Default</option>`,
      ...allOpts.map(
        (opt) =>
          `<option value="${escapeHtml(opt.key)}"${
            currentVariant === opt.key ? ' selected' : ''
          }>${escapeHtml(formatVariantOptionLabel(opt))}</option>`
      ),
    ].join('');
    controlHtml = `
      <select class="variant-select" aria-label="Variant for ${escapeHtml(
        key
      )}" data-amp-variant="${escapeHtml(key)}" data-assigned="${Boolean(
      currentVariant
    )}" title="${escapeHtml(selectTitle)}" ${disabled ? 'disabled' : ''}>
        ${optionHtml}
      </select>
    `;
  }

  const subtitle = exp.name && exp.name !== key ? `<div class="exp-key">${escapeHtml(key)}</div>` : '';
  const url = amplitudeExperimentUrl(exp);
  const titleAttr = escapeHtml(exp.description || exp.name || key);
  const nameHtml = url
    ? `<a class="exp-link" href="${escapeHtml(
        url
      )}" target="_blank" rel="noopener noreferrer" title="${titleAttr}">${escapeHtml(exp.name || key)}</a>`
    : `<span title="${titleAttr}">${escapeHtml(exp.name || key)}</span>`;

  return `<div class="exp-item" data-exp-key="${escapeHtml(key)}"${active ? ' data-active="true"' : ''}>
    <div class="exp-info">
      <div class="exp-name">${nameHtml}</div>
      ${subtitle}<div class="detail">${tags}</div>
    </div>
    <div class="exp-ctl">
      ${
        showRemove
          ? `<button class="remove-btn" data-remove-key="${escapeHtml(key)}" ${
              disabled ? 'disabled' : ''
            } title="Clear tester override and remove from Override">Remove</button>`
          : controlHtml
      }
    </div>
  </div>`;
}

function render() {
  const eligible = eligibleExperiments();
  const trackedMap = state.settings.tracked || {};
  environment.hidden = !state.loginUrl;
  environment.textContent = state.isProdHost ? 'Production' : 'Staging';
  environment.dataset.production = String(state.isProdHost);
  refreshBtn.disabled = state.loading || state.propagating;
  document.querySelectorAll('[data-target-mode]').forEach((btn) => (btn.disabled = state.propagating));
  const user = currentTargetMode() === 'user';
  const id = user ? state.identity.userId : state.identity.deviceId;
  const showLogin = !state.identity.userId && Boolean(state.loginUrl) &&
    (user || state.showLoginHint);
  byId('loginHint').hidden = !showLogin;
  if (showLogin) byId('loginLink').href = state.loginUrl;
  byId('identity').hidden = showLogin && !id;
  byId('identity').textContent =
    id || (user ? 'Open a ResortPass page to see your user ID' : 'Open a ResortPass page with a device ID');
  byId('copyActiveId').hidden = !id;
  document
    .querySelectorAll('[data-target-mode]')
    .forEach((btn) => btn.setAttribute('aria-pressed', btn.dataset.targetMode === currentTargetMode()));
  // Error banner
  if (state.error) {
    errorBox.textContent = state.error;
    errorBox.hidden = false;
  } else {
    errorBox.hidden = true;
  }

  const groups = {
    saved: eligible.filter((e) => trackedMap[e.key]?.id === e.id),
    active: eligible.filter((e) => state.live[e.key] && !['control', 'off'].includes(state.live[e.key])),
    all: eligible,
  };
  const searching = !!state.query.trim();
  const selected = searching ? 'all' : state.tab;
  const rows = searching ? currentTypeaheadMatches() : groups[selected];
  tabs.forEach((tab) => {
    const current = tab.id === selected;
    tab.setAttribute('aria-selected', current);
    tab.tabIndex = current ? 0 : -1;
    tab.querySelector('span').textContent = (searching && current ? rows : groups[tab.id]).length;
  });
  list.setAttribute('aria-labelledby', selected);
  byId('tools').hidden = selected !== 'saved' || !rows.length;
  byId('edit').textContent = state.editing ? 'Done' : 'Edit';
  state.highlight = rows.length ? state.highlight % rows.length : 0;
  const empty = state.loading
    ? 'Loading experiments…'
    : searching
    ? 'No matching experiments.'
    : {
        saved: 'Choose a variant in All to add an override here.',
        active: state.checking ? 'Checking assignments…' : 'No active treatments for this identity.',
        all: 'No running experiments for this deployment.',
      }[selected];
  list.innerHTML =
    rows
      .map((exp, i) =>
        renderExperimentItem(exp, {
          showRemove: selected === 'saved' && state.editing,
          active: searching && i === state.highlight,
        })
      )
      .join('') || `<p class="note">${empty}</p>`;
  // Propagation status banner (hidden at rest)
  const hasBusy = Object.keys(state.busy).length > 0;
  if (hasBusy || state.propagating) {
    statusBar.textContent = hasBusy
      ? 'Saving to Amplitude…'
      : 'Checking Amplitude and the reloaded page…';
    statusBar.hidden = false;
  } else {
    statusBar.hidden = true;
    statusBar.textContent = '';
  }
}

async function loadCatalog({ force = false } = {}) {
  state.loading = true;
  state.live = {};
  state.error = null;
  render();
  const response = await chrome.runtime
    .sendMessage({ type: 'amp:catalog:get', force })
    .catch((error) => ({ ok: false, error: String(error) }));
  state.loading = false;
  if (!response?.ok) {
    state.catalog = { experiments: [], deployments: [] };
    state.error = response?.error || 'Failed to load Amplitude experiments';
    render();
    return;
  }
  state.catalog = response.catalog || state.catalog;
  render();
  await checkLiveTreatmentStatus();
}

let checkSequence = 0;
async function checkLiveTreatmentStatus() {
  const seq = ++checkSequence;
  state.live = {};
  if (!state.loginUrl || (webDeployment() && !state.identity.deviceId && !state.identity.userId)) {
    state.checking = false;
    render();
    return;
  }
  state.checking = true;
  render();
  const eligible = eligibleExperiments();
  const deployment = webDeployment();
  if (!deployment) {
    state.checking = false;
    state.error = `No ${state.isProdHost ? 'production' : 'staging'} web deployment is available with this API key.`;
    render();
    return;
  }
  const response = await chrome.runtime
    .sendMessage({
      type: 'amp:eval:check',
      deploymentKey: deployment.key,
      deploymentId: deployment.id,
      isProdHost: state.isProdHost,
      identity: state.identity,
      flagKeys: eligible.map((e) => e.key),
    })
    .catch(() => null);
  if (seq !== checkSequence) return;
  state.checking = false;
  if (response?.ok) state.live = response.live || {};
  else state.error = response?.error || 'Could not check assignments.';
  render();
}

const inFlightWrites = new Set();
let evalWaitSeq = 0;

function trackWrite(promise) {
  inFlightWrites.add(promise);
  promise.finally(() => inFlightWrites.delete(promise));
  return promise;
}

async function waitForPendingPropagation() {
  const expected = Object.values(state.pendingChanges);
  if (!expected.length || (!state.identity.deviceId && !state.identity.userId)) {
    state.propagating = false;
    state.propagatingKeys = {};
    render();
    return;
  }
  // If another write is still in flight, let it finish before starting the propagation wait + reload.
  if (Object.keys(state.busy).length > 0) return;

  const deployment = webDeployment();
  if (!deployment) {
    state.propagating = false;
    state.error = 'Reopen the extension on the original ResortPass page to check the assignment.';
    render();
    return;
  }
  const seq = ++evalWaitSeq;
  byId('retry').hidden = true;
  state.error = null;
  state.propagating = true;
  render();
  const result = await chrome.runtime
    .sendMessage({
      type: 'amp:wait-for-eval',
      expected,
      deploymentKey: deployment.key,
      deploymentId: deployment.id,
      isProdHost: state.isProdHost,
      identity: state.identity,
      autoReloadTabId: state.tabId,
      tabUrl: state.tabUrl,
    })
    .catch(() => null);
  if (seq !== evalWaitSeq) return;
  if (Object.keys(state.busy).length === 0) {
    state.propagating = false;
    state.propagatingKeys = {};
    if (result?.synced) {
      for (const item of expected) {
        const actual = result.variants?.[item.key];
        state.live[item.key] = actual?.metadata?.default ? null : actual?.key ?? actual?.value ?? null;
      }
      state.pendingChanges = {};
    } else if (!result?.superseded) {
      state.error = result?.error || 'Amplitude has not confirmed the change. The tab was left open.';
      byId('retry').hidden = false;
    }
  }
  render();
}

function setExperimentVariant(key, variant) {
  return trackWrite(doSetExperimentVariant(key, variant));
}

async function doSetExperimentVariant(key, rawVariant) {
  const exp = findExperiment(key);
  if (!exp || !(currentTargetMode() === 'user' ? state.identity.userId : state.identity.deviceId))
    return;
  if (state.propagating || state.checking) return;
  const variant = typeof rawVariant === 'string' && rawVariant.trim() ? rawVariant.trim() : null;
  state.busy[key] = true;
  state.propagating = true;
  state.propagatingKeys[key] = true;
  state.error = null;
  render();
  const response = await chrome.runtime
    .sendMessage({
      type: 'amp:treatment:set',
      targetMode: currentTargetMode(),
      experiment: exp,
      variant,
      enabled: Boolean(variant),
      identity: state.identity,
    })
    .catch((error) => ({ ok: false, error: String(error) }));
  delete state.busy[key];
  if (!response?.ok) {
    delete state.propagatingKeys[key];
    if (Object.keys(state.busy).length === 0 && Object.keys(state.pendingChanges).length === 0) {
      state.propagating = false;
    }
    state.error = response?.error || `Failed to update ${key}`;
    render();
    return;
  }
  if (response.settings) state.settings = response.settings;
  // Live assignments come from evaluation, not the management write.
  state.pendingChanges[key] = {
    key,
    id: exp.id || '',
    variant,
    treatment: variant === 'treatment',
    deployments: exp.deployments || [],
  };
  render();
  await waitForPendingPropagation();
}

function removeTracked(key) {
  return trackWrite(doRemoveTracked(key));
}

async function doRemoveTracked(key) {
  const exp = findExperiment(key);
  if (!exp || !(currentTargetMode() === 'user' ? state.identity.userId : state.identity.deviceId))
    return;
  const hadVariant = Boolean(desiredVariantFor(state.settings.tracked?.[key]));
  state.busy[key] = true;
  if (hadVariant) {
    state.propagating = true;
    state.propagatingKeys[key] = true;
  }
  state.error = null;
  render();
  const response = await chrome.runtime
    .sendMessage({
      type: 'amp:tracked:remove',
      targetMode: currentTargetMode(),
      experiment: exp,
      identity: state.identity,
    })
    .catch((error) => ({ ok: false, error: String(error) }));
  delete state.busy[key];
  if (!response?.ok) {
    delete state.propagatingKeys[key];
    if (Object.keys(state.busy).length === 0 && Object.keys(state.pendingChanges).length === 0) {
      state.propagating = false;
    }
    state.error = response?.error || `Failed to remove ${key}`;
    render();
    return;
  }
  if (response.settings) state.settings = response.settings;
  delete state.live[key];
  if (hadVariant) {
    state.pendingChanges[key] = {
      key,
      id: exp.id || '',
      variant: null,
      treatment: false,
      deployments: exp.deployments || [],
    };
    render();
    await waitForPendingPropagation();
    return;
  }
  render();
}

// Event listeners
expSearch.addEventListener('input', () => {
  state.editing = false;
  list.scrollTop = 0;
  state.query = expSearch.value;
  state.highlight = 0;
  render();
});

expSearch.addEventListener('keydown', (event) => {
  const matches = currentTypeaheadMatches();
  if (event.key === 'Escape') {
    if (state.query) {
      event.preventDefault();
      state.query = '';

      expSearch.value = '';
      render();
    }
    return;
  }
  if (!matches.length || !state.query.trim()) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    state.highlight =
      (state.highlight + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
    render();
    list.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (event.key === 'Enter' && state.query.trim()) {
    event.preventDefault();
    const exp = matches[state.highlight];
    if (!exp || state.propagating || state.checking) return;
    if (!isBinaryTreatmentExperiment(exp)) {
      list.querySelector('[data-active="true"] select')?.focus();
      return;
    }
    const currentVariant = state.live[exp.key];
    setExperimentVariant(exp.key, currentVariant === 'treatment' ? binaryOffVariantFor(exp) : 'treatment');
  }
});

refreshBtn.addEventListener('click', async () => {
  await detectActiveTab();
  await loadCatalog({ force: true });
});

document.body.addEventListener('change', (event) => {
  const toggleKey = event.target.dataset?.ampToggle;
  if (toggleKey) {
    const exp = findExperiment(toggleKey);
    const nextVariant = event.target.checked ? 'treatment' : binaryOffVariantFor(exp);
    setExperimentVariant(toggleKey, nextVariant);
    return;
  }
  const variantKey = event.target.dataset?.ampVariant;
  if (variantKey) {
    setExperimentVariant(variantKey, event.target.value || null);
  }
});

document.body.addEventListener('click', async (event) => {
  const modeBtn = event.target.closest('[data-target-mode]');
  if (modeBtn) {
    const nextMode = modeBtn.dataset.targetMode === 'user' ? 'user' : 'device';
    state.showLoginHint = nextMode === 'user' && !state.identity.userId;
    if (state.showLoginHint && state.identity.deviceId) {
      render();
      return;
    }
    if (nextMode !== state.settings.targetMode) {
      const response = await chrome.runtime
        .sendMessage({ type: 'amp:settings:set', patch: { targetMode: nextMode } })
        .catch(() => null);
      if (response?.ok && response.settings) {
        state.settings = response.settings;
      } else {
        state.settings = { ...state.settings, targetMode: nextMode };
      }
      state.error = null;
      render();
      await checkLiveTreatmentStatus();
    } else {
      render();
    }
    return;
  }
  const copyEl = event.target.closest('#copyActiveId');
  const activeId = currentTargetMode() === 'user' ? state.identity.userId : state.identity.deviceId;
  if (copyEl && activeId) {
    try {
      await navigator.clipboard.writeText(activeId);
      copyEl.textContent = 'Copied';
      setTimeout(() => (copyEl.textContent = 'Copy'), 1200);
    } catch {
      state.error = 'Select the ID to copy it manually.';
      render();
    }
    return;
  }
  const removeBtn = event.target.closest('[data-remove-key]');
  if (removeBtn) {
    removeTracked(removeBtn.dataset.removeKey);
    return;
  }
});
function selectTab(tab) {
  state.tab = tab.id;
  state.editing = false;
  state.query = expSearch.value = '';
  list.scrollTop = 0;
  render();
  tab.focus();
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (['ArrowRight', 'ArrowLeft'].includes(event.key)) {
      event.preventDefault();
      selectTab(tabs[(i + (event.key === 'ArrowRight' ? 1 : 2)) % 3]);
    }
  });
});
byId('edit').onclick = () => {
  state.editing = !state.editing;
  render();
};
byId('retry').onclick = waitForPendingPropagation;
function showConnection(open) {
  connection.hidden = !open;
  main.hidden = open;
  byId('forget').hidden = !state.settings.apiKey;
  byId('region').value = state.settings.region;
  byId('key').value = '';
  if (open) byId('key').focus();
}
async function configure(apiKey) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'amp:settings:set',
      patch: { apiKey, region: byId('region').value },
    });
    if (!response?.ok) throw new Error(response?.error || 'Unable to save connection.');
    location.reload();
  } catch (error) {
    byId('connectionError').textContent = error.message;
  }
}
connection.onsubmit = (event) => {
  event.preventDefault();
  configure(byId('key').value.trim());
};
byId('forget').onclick = () => configure('');
async function init() {
  const [, response] = await Promise.all([
    detectActiveTab(),
    chrome.runtime.sendMessage({ type: 'amp:settings:get' }),
  ]);
  if (response?.settings) state.settings = response.settings;
  showConnection(!state.settings.apiKey);
  if (main.hidden) return;
  if (!Object.keys(state.settings.tracked).length) state.tab = 'all';
  expSearch.focus();
  await loadCatalog({ force: true });
}
init();
