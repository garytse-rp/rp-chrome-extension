(() => {
  // Persistent registrations are the preferences. No background process or
  // page access is needed before a tester opts in.
  const matches = [
    'https://*.resortpass.com/*',
    'https://*.resortpass.net/*',
    'http://localhost/*',
    'http://127.0.0.1/*',
  ];
  const controls = [...document.querySelectorAll('.page-controls input')];
  const error = document.getElementById('control-error');

  async function readControls() {
    const registered = await chrome.scripting.getRegisteredContentScripts();
    for (const input of controls) {
      input.checked = registered.some((script) => script.id === input.id);
      input.disabled = false;
    }
  }

  async function change(input) {
    const { id, checked } = input;
    const js = [id + '.js'];
    if (checked) {
      const allowed = await chrome.permissions.request({ origins: matches });
      if (!allowed) throw new Error('Site access is required to enable this switch.');
      await chrome.scripting.registerContentScripts([{ id, js, matches, runAt: 'document_start' }]);
    } else {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
    // Apply now on the current page. Turning off also stops pending actions
    // on other open tabs without requiring a reload.
    const tabs = await chrome.tabs.query(
      checked ? { active: true, currentWindow: true, url: matches } : { url: matches }
    );
    await Promise.all(
      tabs.map((tab) =>
        chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            ...(checked ? { files: js } : { func: (key) => globalThis[key]?.(), args: [id] }),
          })
          .catch(() => {})
      )
    ); // A tab can close or navigate during the update.
  }

  function report(reason) {
    error.textContent = reason.message;
    error.hidden = false;
  }

  for (const input of controls) {
    input.addEventListener('change', async () => {
      error.hidden = true;
      for (const control of controls) control.disabled = true;
      try {
        await change(input);
      } catch (reason) {
        report(reason);
      }
      await readControls().catch(report);
    });
  }
  readControls().catch(report);
})();
