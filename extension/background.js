function parseConnection(connection) {
  if (!connection) throw new Error('Connect your Refill pairing string in the extension popup first.');
  const api = new URL(connection);
  const token = api.hash.slice(1);
  const isLocalHttp = api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname);
  if (
    !/^[a-f0-9]{64}$/.test(token) ||
    api.pathname !== '/' ||
    api.search ||
    api.username ||
    api.password ||
    !(api.protocol === 'https:' || isLocalHttp)
  ) {
    throw new Error('Invalid pairing string. Generate a fresh one in Refill Integrations.');
  }
  return { origin: api.origin, token };
}

async function apiCall(path, method, body) {
  const { connection } = await chrome.storage.local.get('connection');
  const { origin, token } = parseConnection(connection);
  const headers = { Authorization: 'Bearer ' + token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(origin + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(30000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error || (response.status === 404 ? 'Parse your resume in Refill first.' : 'Request failed (' + response.status + ').'));
  }
  return payload;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;
  if (message.type === 'REFILL_ASK_BOT') {
    apiCall('/api/extension/answer-question', 'POST', message.payload)
      .then(data => sendResponse({ ok: true, data }))
      .catch(err => sendResponse({ ok: false, error: err?.message || 'Unable to answer right now.' }));
    return true;
  }
  if (message.type === 'REFILL_GET_PROFILE') {
    apiCall('/api/extension/profile', 'GET')
      .then(data => sendResponse({ ok: true, data }))
      .catch(err => sendResponse({ ok: false, error: err?.message || 'Unable to load profile.' }));
    return true;
  }
  return false;
});
