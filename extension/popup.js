const el = id => document.getElementById(id);
const originPattern = origin => new URL(origin).protocol + '//' + new URL(origin).hostname + '/*';

async function display() {
  const { device } = await chrome.storage.local.get('device');
  el('pair').hidden = !!device;
  el('tools').hidden = !device;
}

async function perform(action) {
  const buttons = document.querySelectorAll('button');
  buttons.forEach(button => button.disabled = true);
  el('status').textContent = 'Working…';
  try { el('status').textContent = await action(); }
  catch (error) { el('status').textContent = error.message; }
  finally {
    buttons.forEach(button => button.disabled = false);
    await display();
  }
}

el('pair').onsubmit = event => {
  event.preventDefault();
  perform(async () => {
    const input = el('connection').value.trim();
    if (!URL.canParse(input)) throw Error('Copy a new pairing code from Refill.');
    const api = new URL(input);
    const code = api.hash.slice(1);
    const local = api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname);
    if (!/^\d{13}\.[a-f0-9]{64}$/.test(code) || api.pathname !== '/' || api.search || api.username ||
        api.password || !(api.protocol === 'https:' || local)) throw Error('Copy a new pairing code from Refill.');
    const allowed = await chrome.permissions.request({ origins: [originPattern(api.origin)] });
    if (!allowed) throw Error('Allow access to your Refill server to connect.');
    const response = await fetch(api.origin + '/api/extension/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !/^[a-f0-9]{64}$/.test(data?.token || '')) throw Error(data?.error || 'Pairing failed. Check the server and code.');
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    await chrome.storage.local.set({ device: { origin: api.origin, token: data.token } });
    el('connection').value = '';
    return 'Connected. Open an application and click Refill.';
  });
};

async function call(type) {
  const result = await chrome.runtime.sendMessage({ type });
  if (!result?.ok) throw Error(result?.error || 'Reopen the extension and try again.');
  return result.data;
}

el('disconnect').onclick = () => perform(async () => {
  const { device } = await chrome.storage.local.get('device');
  let message = 'Disconnected.';
  try { await call('disconnect'); }
  catch { message = 'Removed locally. Revoke access in Refill → Extension too.'; }
  await chrome.storage.local.remove('device');
  if (device) await chrome.permissions.remove({ origins: [originPattern(device.origin)] });
  return message;
});

async function runOnForm(fill) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\//.test(tab.url || '') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(tab.url || '')) {
    throw Error('Open an HTTPS job application page first.');
  }
  const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })
    .catch(() => { throw Error('Open the employer’s application form in its own tab and try again.'); });
  const message = fill ? { type: 'REFILL_FILL', profile: await call('profile') } : { type: 'REFILL_TOGGLE_BOT' };
  const result = await chrome.tabs.sendMessage(tab.id, message, { documentId: frame.documentId });
  if (!fill) return 'Assistant opened. Choose a question or type one.';
  return result.count ? result.count + ' empty fields filled. Review before submitting.' : 'No empty contact fields found. Open the form directly if it is embedded.';
}

el('fill').onclick = () => perform(() => runOnForm(true));
el('bot').onclick = () => perform(() => runOnForm(false));
display();
