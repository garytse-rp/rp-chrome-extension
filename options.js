const byId = (id) => document.getElementById(id);
const connection = byId('connection');
async function showConnection() {
  const { settings } = await chrome.runtime.sendMessage({ type: 'amp:settings:get' });
  connection.hidden = false;

  byId('forget').hidden = !settings.apiKey;
  byId('region').value = settings.region;
  byId('key').value = '';
  byId('key').focus();
}
async function configure(apiKey) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'amp:settings:set',
      patch: { apiKey, region: byId('region').value },
    });
    if (!response?.ok) throw new Error(response?.error || 'Unable to save connection.');
    if (apiKey) {
      connection.hidden = true;
      document.querySelector('h1').textContent = 'Key saved. Open the extension to view experiments.';
    } else {
      location.reload();
    }
  } catch (error) {
    byId('connectionError').textContent = error.message;
  }
}
connection.onsubmit = (event) => {
  event.preventDefault();
  configure(byId('key').value.trim());
};
byId('forget').onclick = () => configure('');
showConnection();
