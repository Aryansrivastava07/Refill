(() => {
  const normalize = s => (s || '').toLowerCase().replace(/_systemfield_/g,'').replace(/[^a-z0-9]+/g,' ').trim();
  const keys = {
    'name':'fullName','full name':'fullName','legal name':'fullName','name first':'first','first name':'first','given name':'first',
    'name last':'last','last name':'last','family name':'last','surname':'last','email':'email','email address':'email',
    'phone':'phone','tel':'phone','phone number':'phone','mobile phone':'phone','location':'location','current location':'location',
    'linkedin':'linkedinUrl','linkedin url':'linkedinUrl','linkedin profile':'linkedinUrl','urls linkedin':'linkedinUrl',
    'github':'githubUrl','github url':'githubUrl','github profile':'githubUrl','urls github':'githubUrl',
    'portfolio':'portfolioUrl','portfolio url':'portfolioUrl','website':'portfolioUrl','personal website':'portfolioUrl','urls portfolio':'portfolioUrl'
  };
  chrome.runtime.onMessage.addListener((message,sender,sendResponse) => {
    if (sender.id !== chrome.runtime.id || message.type !== 'REFERFILL_FILL' || !message.profile) return;
    const profile = message.profile;
    const names = (profile.fullName || '').trim().split(/\s+/);
    const values = {...profile,first:names[0],last:names.slice(1).join(' ')};
    let count = 0;
    for (const input of document.querySelectorAll('input')) {
      if (!['text','email','tel','url','search'].includes(input.type) || input.value || input.disabled || input.readOnly ||
          !input.getClientRects().length || getComputedStyle(input).visibility !== 'visible' || input.closest('[hidden],[inert],[aria-hidden="true"]')) continue;
      const hints = [input.autocomplete, input.getAttribute('aria-label'), ...[...input.labels || []].map(l => l.textContent), input.name,input.id,input.placeholder];
      const key = hints.map(h => keys[normalize(h)]).find(Boolean);
      if (!key || typeof values[key] !== 'string' || !values[key]) continue;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,values[key]);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
      count++;
    }
    sendResponse({count});
  });
})();
