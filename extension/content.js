(() => {
  if (globalThis.refillAssistantLoaded) return;
  globalThis.refillAssistantLoaded = true;
  const normalize = s => (s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/_systemfield_/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const keys = {
    'mobile': 'phone', 'mobile number': 'phone', 'contact number': 'phone', 'phone mobile': 'phone',
    'name': 'fullName', 'full name': 'fullName', 'legal name': 'fullName', 'name first': 'first', 'first name': 'first', 'given name': 'first',
    'name last': 'last', 'last name': 'last', 'family name': 'last', 'surname': 'last', 'email': 'email', 'email address': 'email',
    'phone': 'phone', 'tel': 'phone', 'phone number': 'phone', 'mobile phone': 'phone', 'location': 'location', 'current location': 'location',
    'linkedin': 'linkedinUrl', 'linkedin url': 'linkedinUrl', 'linkedin profile': 'linkedinUrl', 'urls linkedin': 'linkedinUrl',
    'github': 'githubUrl', 'github url': 'githubUrl', 'github profile': 'githubUrl', 'urls github': 'githubUrl',
    'portfolio': 'portfolioUrl', 'portfolio url': 'portfolioUrl', 'website': 'portfolioUrl', 'personal website': 'portfolioUrl', 'urls portfolio': 'portfolioUrl',
  };

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillContactFields(profile) {
    const names = (profile.fullName || '').trim().split(/\s+/);
    const values = { ...profile, first: names[0], last: names.slice(1).join(' ') };
    let count = 0;
    for (const input of document.querySelectorAll('input')) {
      if (
        !['text', 'email', 'tel', 'url'].includes(input.type) ||
        input.value ||
        input.matches(':disabled') || input.closest('form:has(input[type="password"])') ||
        /^(?:username|one-time-code|cc-.*)$/i.test(input.autocomplete) ||
        input.readOnly ||
        !input.getClientRects().length ||
        getComputedStyle(input).visibility !== 'visible' ||
        input.closest('[hidden],[inert],[aria-hidden="true"]')
      ) continue;
      const hints = [input.autocomplete, input.getAttribute('aria-label'), ...[...input.labels || []].map(l => l.textContent), input.name, input.id, input.placeholder];
      if (hints.some(h => /\b(?:reference|referrer|emergency|recruiter|manager|supervisor|parent|guardian|employer)\b/.test(normalize(h)))) continue;
      const key = hints.map(h => keys[normalize(h).replace(/ required$/, '')]).find(Boolean);
      if (!key || typeof values[key] !== 'string' || !values[key]) continue;
      setNativeValue(input, values[key]);
      count++;
    }
    return count;
  }

  function isVisibleElement(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (!el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false;
    if (el.closest('[hidden],[inert],[aria-hidden="true"],#refill-floating-bot-root')) return false;
    return true;
  }

  function extractPromptText(el) {
    const labelledBy = el.getAttribute('aria-labelledby');
    const byId = labelledBy ? labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim() : '';
    const labelsText = [...(el.labels || [])].map(l => l.textContent || '').join(' ').trim();
    const aria = el.getAttribute('aria-label') || '';
    let containerText = '';
    const wrapper = el.closest('.field, .form-group, .application-question, [data-automation-id], [role="listitem"], fieldset, li, div');
    if (wrapper) {
      const heading = wrapper.querySelector('label, legend, h3, h4, [role="heading"], .question, .prompt');
      if (heading && !heading.contains(el)) containerText = heading.textContent || '';
    }
    const raw = byId || labelsText || aria || containerText || el.placeholder || el.name || '';
    return raw.replace(/\s+/g, ' ').trim().slice(0, 400);
  }

  function scanQuestionFields() {
    const seenEl = new Set();
    const fields = [];
    for (const el of document.querySelectorAll('textarea, select, input[type="text"], input[type="number"], input:not([type])')) {
      if (seenEl.has(el) || !isVisibleElement(el)) continue;
      seenEl.add(el);
      const question = extractPromptText(el);
      if (!question || question.length < 3) continue;
      const norm = normalize(question);
      if (keys[norm] && el.tagName !== 'TEXTAREA') continue;
      if (/^(search|filter|keyword|location search)$/i.test(norm)) continue;

      const options = el.tagName === 'SELECT'
        ? [...el.options].map(o => o.textContent.trim().slice(0, 200)).filter(Boolean).slice(0, 40)
        : undefined;
      const fieldType = el.tagName === 'TEXTAREA' ? 'textarea' : el.tagName === 'SELECT' ? 'select' : el.type === 'number' ? 'number' : 'text';
      const maxLength = typeof el.maxLength === 'number' && el.maxLength >= 10 && el.maxLength <= 10000 ? el.maxLength : null;
      fields.push({ el, question, fieldType, options, maxLength });
      if (fields.length >= 25) break;
    }
    return fields;
  }

  function extractPageJobContext() {
    const title = (document.querySelector('h1')?.textContent || document.title || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    return {
      role: title,
      descriptionSnippet: metaDesc.slice(0, 1200) || undefined,
    };
  }

  let shadowRootRef = null;
  let scannedFields = [];
  let activeFieldIndex = -1;

  function ensureFloatingWidget(startOpen = false) {
    let host = document.getElementById('refill-floating-bot-root');
    if (host && shadowRootRef) {
      if (startOpen) {
        shadowRootRef.getElementById('rf-panel').hidden = false;
        shadowRootRef.getElementById('rf-launcher').hidden = true;
        refreshScannedList();
      }
      return shadowRootRef;
    }

    host = document.createElement('div');
    host.id = 'refill-floating-bot-root';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    shadowRootRef = root;

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: Inter, system-ui, -apple-system, sans-serif; z-index: 2147483647; position: fixed; right: 18px; bottom: 18px; }
      * { box-sizing: border-box; }
      .launcher { display: inline-flex; align-items: center; gap: 8px; padding: 10px 16px; border-radius: 999px; border: 1px solid #1b3b2b; background: #254d39; color: #f8faf6; font-weight: 650; font-size: 13px; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,0.25); }
      .launcher:hover { filter: brightness(1.1); }
      .panel { width: min(370px, calc(100vw - 24px)); max-height: 78vh; display: flex; flex-direction: column; background: #142019; color: #ecf2ea; border: 1px solid #3c5443; border-radius: 12px; box-shadow: 0 16px 40px rgba(0,0,0,0.38); overflow: hidden; }
      [hidden] { display: none !important; }
      .head { display: flex; align-items: center; justify-content: space-between; padding: 11px 14px; background: #1c2b22; border-bottom: 1px solid #34483a; }
      .head strong { font-size: 13px; letter-spacing: 0.01em; color: #def3ca; }
      .head-actions { display: flex; gap: 6px; }
      .icon-btn { background: transparent; border: 1px solid #425447; color: #ecf2ea; border-radius: 6px; padding: 4px 8px; font-size: 12px; cursor: pointer; }
      .body { padding: 12px 14px; overflow-y: auto; display: grid; gap: 10px; font-size: 13px; }
      label { display: grid; gap: 4px; font-weight: 600; font-size: 12px; color: #b5c7b9; }
      textarea, select, input { width: 100%; border: 1px solid #425447; background: #1c2b22; color: #ecf2ea; border-radius: 7px; padding: 7px 9px; font: inherit; font-size: 12.5px; }
      textarea { resize: vertical; }
      .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      .primary { background: #accfae; color: #142019; border: 0; border-radius: 7px; padding: 8px 12px; font-weight: 700; font-size: 12.5px; cursor: pointer; }
      .primary:disabled { opacity: 0.6; cursor: progress; }
      .secondary { background: #22352a; color: #ecf2ea; border: 1px solid #425447; border-radius: 7px; padding: 7px 11px; font-weight: 600; font-size: 12px; cursor: pointer; }
      .list { display: grid; gap: 5px; max-height: 120px; overflow-y: auto; }
      .field-chip { text-align: left; background: #1c2b22; border: 1px solid #3a4f40; color: #ecf2ea; padding: 6px 8px; border-radius: 6px; font-size: 12px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .field-chip.selected { border-color: #accfae; background: #284633; }
      .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 650; background: #284633; color: #def3ca; }
      .badge.warn { background: #4a2a19; color: #f6b896; }
      .status { font-size: 12px; color: #b5c7b9; margin: 0; }
      .note { font-size: 11.5px; color: #f6b896; margin: 0; }
    `;

    root.appendChild(style);
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <button id="rf-launcher" class="launcher" type="button" ${startOpen ? 'hidden' : ''}>Refill Apply Bot</button>
      <section id="rf-panel" class="panel" ${startOpen ? '' : 'hidden'} aria-label="Refill Application Assistant">
        <div class="head">
          <strong>Refill · Application assistant</strong>
          <div class="head-actions">
            <button id="rf-scan" class="icon-btn" type="button">Scan</button>
            <button id="rf-close" class="icon-btn" type="button">Minimize</button>
          </div>
        </div>
        <div class="body">
          <div id="rf-fields" class="list"></div>
          <label>Form question
            <textarea id="rf-question" rows="2" placeholder="Click a scanned question above or paste any application question here…"></textarea>
          </label>
          <div class="row">
            <select id="rf-tone" aria-label="Answer tone" style="flex:1">
              <option value="concise">Concise</option>
              <option value="star">Detailed / STAR</option>
              <option value="technical">Technical focus</option>
            </select>
            <button id="rf-draft" class="primary" type="button">Draft answer</button>
          </div>
          <div id="rf-result" hidden style="display:grid;gap:7px">
            <div class="row"><span id="rf-model-badge" class="badge"></span><span id="rf-conf-badge" class="badge"></span></div>
            <p id="rf-missing" class="note" hidden></p>
            <label>Drafted answer (review before inserting)
              <textarea id="rf-answer" rows="4"></textarea>
            </label>
            <div class="row">
              <button id="rf-insert" class="primary" type="button" hidden>Insert into field</button>
              <button id="rf-copy" class="secondary" type="button">Copy answer</button>
            </div>
          </div>
          <p id="rf-status" class="status">Ready. Answers stay grounded in your Refill resume and never auto-submit.</p>
        </div>
      </section>
    `;
    root.appendChild(wrap);

    const panel = root.getElementById('rf-panel');
    const launcher = root.getElementById('rf-launcher');
    const qInput = root.getElementById('rf-question');
    const aInput = root.getElementById('rf-answer');
    const resBox = root.getElementById('rf-result');
    const statusEl = root.getElementById('rf-status');
    const insertBtn = root.getElementById('rf-insert');
    const modelBadge = root.getElementById('rf-model-badge');
    const confBadge = root.getElementById('rf-conf-badge');
    const missingEl = root.getElementById('rf-missing');

    launcher.onclick = () => {
      launcher.hidden = true;
      panel.hidden = false;
      refreshScannedList();
    };
    root.getElementById('rf-close').onclick = () => {
      panel.hidden = true;
      launcher.hidden = false;
    };
    root.getElementById('rf-scan').onclick = () => refreshScannedList();

    root.getElementById('rf-draft').onclick = event => {
      if (!event.isTrusted) return;
      const question = qInput.value.trim();
      if (question.length < 2) {
        statusEl.textContent = 'Enter or select a form question first.';
        return;
      }
      const selectedField = activeFieldIndex >= 0 ? scannedFields[activeFieldIndex] : null;
      const draftBtn = root.getElementById('rf-draft');
      draftBtn.disabled = true;
      statusEl.textContent = 'Drafting from your resume…';
      chrome.runtime.sendMessage({
        type: 'REFILL_ASK_BOT',
        payload: {
          question,
          fieldType: selectedField ? selectedField.fieldType : 'textarea',
          options: selectedField?.options,
          maxLength: selectedField?.maxLength ?? undefined,
          pageUrl: location.origin + location.pathname,
          tone: root.getElementById('rf-tone').value,
          jobContext: extractPageJobContext(),
        },
      }, reply => {
        draftBtn.disabled = false;
        if (!reply?.ok) {
          statusEl.textContent = reply?.error || 'Could not reach Refill. Check extension pairing.';
          return;
        }
        const d = reply.data;
        draftedField = selectedField;
        resBox.hidden = false;
        resBox.style.display = 'grid';
        aInput.value = d.answer || '';
        modelBadge.textContent = d.fallbackUsed ? 'Fallback · ' + d.modelUsed : d.modelUsed;
        modelBadge.className = 'badge' + (d.fallbackUsed ? ' warn' : '');
        confBadge.textContent = d.confidence;
        if (d.missingFacts?.length) {
          missingEl.hidden = false;
          missingEl.textContent = 'Confirm: ' + d.missingFacts.join(', ');
        } else {
          missingEl.hidden = true;
        }
        insertBtn.hidden = !(selectedField && isVisibleElement(selectedField.el));
        statusEl.textContent = 'Draft ready. Review carefully before inserting.';
      });
    };

    let draftedField = null;
    insertBtn.onclick = () => {
      const target = activeFieldIndex >= 0 ? scannedFields[activeFieldIndex] : null;
      if (!target || target !== draftedField || !isVisibleElement(target.el) || !aInput.value.trim()) {
        statusEl.textContent = 'Select the original field and review the answer again.';
        return;
      }
      if (target.el.value && !window.confirm('Replace the current answer in this field?')) return;
      if (target.fieldType === 'select') {
        const wanted = aInput.value.trim().toLowerCase();
        const opt = [...target.el.options].find(o => !o.disabled && o.textContent.trim().toLowerCase() === wanted);
        if (!opt) { statusEl.textContent = 'Choose the matching option on the form.'; return; }
        setNativeValue(target.el, opt.value);
      } else {
        if (target.fieldType === 'number' && !Number.isFinite(Number(aInput.value))) {
          statusEl.textContent = 'Enter a number before inserting.'; return;
        }
        setNativeValue(target.el, aInput.value);
      }
      target.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      statusEl.textContent = 'Inserted draft into field. Review before submitting.';
    };

    root.getElementById('rf-copy').onclick = () => {
      navigator.clipboard.writeText(aInput.value)
        .then(() => { statusEl.textContent = 'Answer copied.'; })
        .catch(() => { statusEl.textContent = 'Select and copy the answer text manually.'; });
    };

    if (startOpen) refreshScannedList();
    return root;
  }

  function refreshScannedList() {
    if (!shadowRootRef) return;
    scannedFields = scanQuestionFields();
    const listEl = shadowRootRef.getElementById('rf-fields');
    const qInput = shadowRootRef.getElementById('rf-question');
    const statusEl = shadowRootRef.getElementById('rf-status');
    listEl.replaceChildren();
    activeFieldIndex = -1;
    shadowRootRef.getElementById('rf-result').hidden = true;
    if (!scannedFields.length) {
      statusEl.textContent = 'No open screening fields auto-detected on this view. Paste any question below.';
      return;
    }
    scannedFields.forEach((f, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'field-chip' + (idx === activeFieldIndex ? ' selected' : '');
      btn.textContent = f.question;
      btn.onclick = () => {
        shadowRootRef.getElementById('rf-result').hidden = true;
        activeFieldIndex = idx;
        qInput.value = f.question;
        for (const child of listEl.children) child.classList.remove('selected');
        btn.classList.add('selected');
      };
      listEl.appendChild(btn);
    });
    statusEl.textContent = `${scannedFields.length} question field(s) detected on page.`;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === 'REFILL_FILL' && message.profile) {
      sendResponse({ count: fillContactFields(message.profile) });
      return;
    }
    if (message.type === 'REFILL_TOGGLE_BOT') {
      ensureFloatingWidget(true);
      sendResponse({ opened: true, fields: scannedFields.length });
    }
  });

})();
