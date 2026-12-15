const el = id => document.getElementById(id);

async function sync(connection) {
  const api = new URL(connection);
  const token = api.hash.slice(1);
  if (
    !/^[a-f0-9]{64}$/.test(token) ||
    api.pathname !== '/' ||
    api.search ||
    api.username ||
    api.password ||
    !(api.protocol === 'https:' || (api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname)))
  ) {
    throw Error('Paste the pairing string from Refill Integrations.');
  }
  const response = await fetch(api.origin + '/api/extension/profile', {
    headers: { Authorization: 'Bearer ' + token },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error(response.status === 404 ? 'Parse your resume in Refill first.' : 'Check the connection or generate a new pairing string.');
  return response.json();
}

async function display() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const { connection } = await chrome.storage.local.get('connection');
  el('apply').hidden = el('bot').hidden = el('fill').hidden = el('disconnect').hidden = !connection;
  el('pair').hidden = !!connection;
}

async function perform(fn) {
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach(b => (b.disabled = true));
  try {
    el('status').textContent = await fn();
    await display();
  } catch (e) {
    el('status').textContent = e.message || 'Unable to sync profile.';
  } finally {
    buttons.forEach(b => (b.disabled = false));
  }
}

el('pair').onsubmit = e => {
  e.preventDefault();
  perform(async () => {
    const connection = el('connection').value.trim();
    await sync(connection);
    await chrome.storage.local.set({ connection });
    el('connection').value = '';
    return 'Profile connected. Floating bot ready on supported job forms.';
  });
};

el('disconnect').onclick = () =>
  perform(async () => {
    await chrome.storage.local.remove('connection');
    return 'Disconnected.';
  });

async function applyOrFill(submit) {
  perform(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw Error('Open a supported application page first.');
    const { connection } = await chrome.storage.local.get('connection');
    const profile = await sync(connection);
    const result = await chrome.tabs.sendMessage(tab.id, { type: submit ? 'REFILL_SUBMIT' : 'REFILL_FILL', profile }, { frameId: 0 }).catch(() => {
      throw Error('Refresh this job application tab and try again.');
    });
    return result.message || (result.count + ' empty fields filled. Review before submitting.');
  });

}
el('fill').onclick = () => applyOrFill(false);
el('apply').onclick = () => applyOrFill(true);

el('bot').onclick = () =>
  perform(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw Error('Open a job application page first.');
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'REFILL_TOGGLE_BOT' }, { frameId: 0 }).catch(() => {
      throw Error('Open a supported job site tab (or refresh the page) and try again.');
    });
    return `Floating assistant opened (${result.fields} fields scanned).`;
  });

display().catch(() => {
  el('status').textContent = 'Unable to access extension storage.';
});
