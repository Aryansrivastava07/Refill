chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

async function request(path, method, body) {
  const { device } = await chrome.storage.local.get('device');
  if (!device) throw Error('Connect your profile in the extension first.');
  const response = await fetch(device.origin + '/api/extension/' + path, {
    method, credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + device.token, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => null);
  if (response.status === 401) await chrome.storage.local.remove('device');
  if (!response.ok) throw Error(data?.error || 'Unable to reach the Refill API.');
  if (!data && method !== 'DELETE') throw Error('Check your Refill server address.');
  return data;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  let task;
  if (popup && message.type === 'profile') task = request('profile', 'GET');
  else if (popup && message.type === 'disconnect') task = request('connection', 'DELETE');
  else if (sender.tab && sender.frameId === 0 && message.type === 'REFILL_ASK_BOT') {
    task = request('answer-question', 'POST', message.payload);
  } else return false;
  task.then(data => reply({ ok: true, data })).catch(err => reply({ ok: false, error: err.message }));
  return true;
});
