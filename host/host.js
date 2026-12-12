(() => {
  const expansion = document.querySelector('#drop-box');
  const form = document.querySelector('#drop-form');
  const fields = document.querySelector('#drop-fields');
  const readiness = document.querySelector('#drop-readiness');
  const result = document.querySelector('#drop-result');
  const flyers = document.querySelector('#flyers');
  const flyerPermission = document.querySelector('#drop-flyer-permission');
  const flyerGrant = document.querySelector('#drop-flyer-grant');
  const extra = document.querySelector('#drop-extra');
  const source = document.querySelector('#source');
  const eventType = document.querySelector('#event-type');
  const method = document.querySelector('#contact-method');
  const contact = document.querySelector('#contact');
  const contactLabel = document.querySelector('#contact-label');
  const draft = document.querySelector('#drop-draft');
  const draftTitle = document.querySelector('#drop-draft-title');
  const summary = document.querySelector('#drop-summary');
  const widgetSlot = document.querySelector('#drop-turnstile');
  const checkStatus = document.querySelector('#drop-check-status');
  const checkRetry = document.querySelector('#drop-check-retry');
  const edit = document.querySelector('#drop-edit');
  const send = document.querySelector('#drop-send');
  const maxFileBytes = window.FourUsFlyers.inputLimit;
  const previews = document.querySelector('#drop-flyer-previews');
  const preparedFiles = new WeakMap();
  let previewUrls = [];
  let preparing = false;
  let requestKey;
  let checking = false;
  let siteKey = '';
  let pending;
  let sending = false;
  let widgetLoad;
  let widgetId;
  let botToken = '';

  function setReadiness(message) {
    readiness.hidden = !message;
    readiness.textContent = message;
  }

  // Drop Box sends straight to the 4Us database (Supabase): one row per submission, flyers in a private folder.
  const SUPABASE_URL = 'https://gcjzdqdzbodxauoafsib.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_3urRBcADosXQdIuSAPKAFg_GvT22ErM';
  const supabaseHeaders = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY };

  async function checkAvailability() {
    siteKey = 'ready';
    fields.disabled = false;
    setReadiness('');
  }

  async function sendToSupabase(data, id) {
    const paths = [];
    const files = data.getAll('flyers').filter(file => file && file.size);
    for (const [index, file] of files.entries()) {
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = id + '/' + (index + 1) + '.' + ext;
      const upload = await fetch(SUPABASE_URL + '/storage/v1/object/dropbox-flyers/' + path, {
        method: 'POST', headers: { ...supabaseHeaders, 'content-type': file.type || 'image/jpeg', 'x-upsert': 'false' },
        body: file, signal: AbortSignal.timeout(60_000),
      });
      if (!upload.ok && upload.status !== 409) return upload.status === 413 ? 413 : upload.status === 415 || upload.status === 400 ? 415 : 500;
      paths.push(path);
    }
    const text = key => String(data.get(key) ?? '').trim() || null;
    const row = {
      id, source_url: text('sourceUrl'), admission: text('eventType'), notes: text('notes'),
      contact_method: text('contactMethod'), contact: text('contact'), flyer_paths: paths,
      flyer_display_ok: data.get('flyerWebAppConsent') === '4us-flyer-web-app-v2',
    };
    const insert = await fetch(SUPABASE_URL + '/rest/v1/dropbox_submissions', {
      method: 'POST', headers: { ...supabaseHeaders, 'content-type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(row), signal: AbortSignal.timeout(20_000),
    });
    if (insert.ok || insert.status === 409) return 202;
    return insert.status === 400 ? 409 : 500;
  }

  function report(message, received = false) {
    result.hidden = !message;
    result.dataset.received = String(received);
    result.textContent = message;
    if (received) result.focus();
  }

  function updateContact() {
    const settings = {
      email: ['Email address', 'email', 'email', 'email'],
      instagram: ['Instagram username', 'text', 'text', 'off'],
      phone: ['Phone number', 'tel', 'tel', 'tel'],
    };
    const [label, type, inputMode, autocomplete] = settings[method.value] ?? ['Contact information', 'text', 'text', 'off'];
    contact.disabled = !method.value;
    contact.required = !!method.value;
    contactLabel.textContent = label;
    contact.type = type;
    contact.inputMode = inputMode;
    contact.autocomplete = autocomplete;
    contact.setCustomValidity('');
    contact.placeholder = method.value === 'instagram' ? '@username' : '';
  }

  function validateFiles() {
    const files = [...flyers.files];
    flyerPermission.hidden = !files.length;
    flyerGrant.disabled = !files.length;
    flyerGrant.required = !!files.length;
    if (!files.length) flyerGrant.checked = false;
    const problem = files.length > 3 ? 'Choose up to three original flyer images.'
      : files.some(file => !['image/jpeg', 'image/png'].includes(file.type)) ? 'Choose JPG or PNG images.'
      : files.some(file => file.size < 1 || file.size > maxFileBytes) ? 'Each screenshot must be between 1 byte and 30 MB.'
      : '';
    flyers.setCustomValidity(problem);
  }

  function validateSource() {
    const raw = source.value.trim();
    let normalized = '';
    try {
      const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(raw);
      if (raw && !/[\s\\\x00-\x1f\x7f]|%(?:00|0a|0d)/i.test(raw) && (hasScheme ? /^https:\/\//i.test(raw) : !raw.startsWith('/'))) {
        const url = new URL(hasScheme ? raw : 'https://' + raw);
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
            /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname)) {
          normalized = url.href.replaceAll("'", '%27');
        }
      }
    } catch {}
    if (normalized.length > 500) normalized = '';
    source.setCustomValidity(normalized ? '' : 'Enter a public event or organizer link.');
    return normalized;
  }

  function validateContact() {
    const value = contact.value.trim();
    const valid = !method.value ? true : method.value === 'instagram' ? /^@?[a-z0-9._]{1,30}$/i.test(value)
      : method.value === 'phone' ? /^\+?[\d ().-]+$/.test(value) && /^[1-9]\d{6,14}$/.test(value.replace(/\D/g, ''))
      : value.length > 0;
    contact.setCustomValidity(valid ? '' : 'Enter the contact information for your selected method.');
  }

  function summarize(entries) {
    const labels = [];
    for (const [name, value] of entries) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = name;
      description.textContent = value;
      labels.push(term, description);
    }
    summary.replaceChildren(...labels);
  }

  function setBotState(message, retry = false) {
    checkStatus.textContent = message;
    checkRetry.hidden = !retry;
    send.disabled = sending || !botToken;
  }

  async function startBotCheck() {
    botToken = pending ? 'ready' : '';
    setBotState('');
  }

  function openEditor() {
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    previewUrls = [];
    previews.replaceChildren();
    pending = undefined;
    draft.hidden = true;
    form.hidden = false;
    fields.disabled = !siteKey;
  }

  expansion.addEventListener('toggle', checkAvailability);
  method.addEventListener('change', updateContact);
  flyers.addEventListener('change', validateFiles);
  source.addEventListener('input', validateSource);
  contact.addEventListener('input', validateContact);
  form.addEventListener('input', () => { requestKey = undefined; });
  form.addEventListener('change', () => { requestKey = undefined; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fields.disabled || preparing) return;
    validateFiles();
    const url = validateSource();
    validateContact();
    if (extra.querySelector(':invalid')) extra.open = true;
    if (!form.reportValidity()) return;

    const data = new FormData(form);
    data.set('sourceUrl',url);
    data.set('mediaConsent','false');
    for (const key of ['eventType','notes','contactMethod','contact']) {
      if (!String(data.get(key) ?? '').trim()) data.delete(key);
    }
    if (!method.value) data.delete('contact');
    if (!flyers.files.length) data.delete('flyerWebAppConsent');
    preparing = true;
    fields.disabled = true;
    if (flyers.files.length) report('Preparing your screenshots on this device…');
    const prepared = [];
    try {
      for (const file of flyers.files) {
        let image = preparedFiles.get(file);
        if (!image) {
          image = await window.FourUsFlyers.prepareFlyer(file);
          preparedFiles.set(file,image);
        }
        prepared.push(image);
      }
      data.delete('flyers');
      previewUrls.forEach(url => URL.revokeObjectURL(url));
      previewUrls = [];
      previews.replaceChildren();
      for (const image of prepared) {
        data.append('flyers',image.file);
        const details = document.createElement('details');
        const label = document.createElement('summary');
        label.textContent = 'Preview ' + image.file.name + (image.changed ? ' (optimized)' : ' (original)');
        const preview = document.createElement('img');
        preview.alt = 'Prepared flyer: ' + image.file.name;
        preview.src = URL.createObjectURL(image.file);
        previewUrls.push(preview.src);
        const scroll = document.createElement('div');
        scroll.className = 'host-flyer-scroll';
        scroll.append(preview);
        const zoom = document.createElement('button');
        zoom.type = 'button';
        zoom.textContent = 'View full size';
        zoom.setAttribute('aria-pressed','false');
        zoom.addEventListener('click', () => {
          const fullSize = scroll.classList.toggle('full-size');
          zoom.textContent = fullSize ? 'Fit preview' : 'View full size';
          zoom.setAttribute('aria-pressed',String(fullSize));
        });
        const hint = document.createElement('p');
        hint.textContent = 'Check the date, address and small print. View full size to read the text, then scroll across the image if needed.';
        details.append(label,hint,zoom,scroll);
        previews.append(details);
      }
    } catch (error) {
      previewUrls.forEach(url => URL.revokeObjectURL(url));
      previewUrls = [];
      previews.replaceChildren();
      report(error.message || 'We couldn’t prepare this image. Your original is unchanged; try a smaller JPG or PNG.');
      return;
    } finally {
      preparing = false;
      fields.disabled = !siteKey;
    }
    summarize([
      ['Event link',url],
      ['Admission',eventType.value ? eventType.selectedOptions[0].textContent : ''],
      ['Flyers',[...flyers.files].map(file => file.name).join(', ')],
      ['Image preparation',prepared.map(image => image.changed
        ? (image.originalSize / 1024 ** 2).toFixed(1) + ' MB → ' + (image.file.size / 1024 ** 2).toFixed(1) + ' MB; ' + image.width + ' × ' + image.height + ' pixels'
        : 'Original file preserved').join('; ')],
      ['Event details',data.get('notes')],
      ['Contact',method.value ? contact.value.trim() : ''],
    ].filter(([,value]) => value));
    pending = data;
    form.hidden = true;
    draft.hidden = false;
    report('');
    draftTitle.focus();
    startBotCheck();
  });

  edit.addEventListener('click', () => {
    if (sending) return;
    openEditor();
    report('');
    source.focus();
  });
  checkRetry.addEventListener('click', startBotCheck);

  send.addEventListener('click', async () => {
    if (!pending || !botToken || sending) return;
    requestKey ??= crypto.randomUUID();
    const submittedProof = botToken;
    sending = true;
    edit.disabled = true;
    send.disabled = true;
    report('Sending your event…');
    try {
      const status = await sendToSupabase(pending, requestKey);
      const response = { status, headers: new Headers() };
      const data = status === 202 ? { status: 'received', receiptId: requestKey.slice(0, 8).toUpperCase() } : null;
      if (response.status === 202 && data?.status === 'received') {
        openEditor();
        form.reset();
        extra.open = false;
        validateFiles();
        summary.replaceChildren();
        updateContact();
        requestKey = undefined;
        report('We received your event for review. Reference: ' + data.receiptId, true);
      } else if (data?.code === 'SOURCE_URL_REQUIRED') {
        report('Use a public event, registration, ticketing or organizer link.');
      } else if (data?.code === 'CONTACT_REQUIRED') {
        report('Check the contact information for your selected method.');
      } else if (response.status === 415) {
        report('We couldn’t open one of the flyers. Choose an original JPG or PNG image.');
      } else if (response.status === 413) {
        report('The prepared upload was too large. Go back to editing and crop unused screenshot space, then try again.');
      } else if (response.status === 408) {
        report('The upload timed out. Your information is still in the form. Try sending it again.');
      } else if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        report(Number.isInteger(seconds) && seconds > 0 && seconds <= 600
          ? 'The Drop Box is busy. Try again in ' + seconds + (seconds === 1 ? ' second.' : ' seconds.')
          : 'The Drop Box is busy. Please wait before trying again.');
      } else if (response.status === 403) {
        report('Complete a fresh bot check before trying again.');
      } else if (response.status === 409) {
        report('Review your event link and details before trying again.');
      } else {
        report('We couldn’t confirm receipt. Your information is still in the form, so you can try again.');
      }
    } catch {
      report('We couldn’t confirm receipt. Your information is still in the form, so you can try again.');
    } finally {
      sending = false;
      edit.disabled = false;
      botToken = '';
      if (pending) startBotCheck();
    }
  });

  // Same source URL checks as public intake; a supplied link is only a draft field.
  function sharedSource(value) {
    if (!/^https:\/\//i.test(value) || value.length > 500 || /[\s\\\x00-\x1f\x7f]|%(?:00|0a|0d)/i.test(value))
      return '';
    let url;
    try { url = new URL(value); } catch { return ''; }
    const {hostname} = url;
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(hostname) ||
        /(?:^|\.)(?:example\.(?:com|net|org)|internal|localhost|local|lan|corp|home|onion|test|invalid|example)$/i.test(hostname) ||
        /(?:^|\.)(?:private-lab(?:-[a-z0-9-]+)?\.4us\.co|explore-feed\.4us\.co|(?:drive|docs|accounts|console\.cloud)\.google\.com|googleusercontent\.com|googleapis\.com)$/i.test(hostname) ||
        [...url.searchParams.keys()].some(key => /token|secret|signature|password|authorization|credential|(?:^|[-_])(?:key|sig)(?:$|[-_])|^(?:code|invite|session|auth)$|api.?key/i.test(key))) {
      return '';
    }
    // The Control Panel accepts canonical, bounded URLs and decodes query keys
    // before displaying a submitted link. Keep intake within that same contract.
    const canonical = url.href.replaceAll("'", '%27');
    const malformedQueryKey = url.search.slice(1).split('&').some(param => {
      try { decodeURIComponent(param.split('=')[0].replaceAll('+', ' ')); return false; }
      catch { return true; }
    });
    if (canonical.length > 500 || malformedQueryKey) return '';
    return canonical;
  }

  function openDropBoxFromLink() {
    const hash = window.location.hash;
    if (hash === '#drop-box') { expansion.open = true; return; }
    const prefix = '#drop-box?source=';
    if (!hash.startsWith(prefix)) return;
    expansion.open = true;
    // Remove link material from the address before interacting with any external widget.
    try { window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + '#drop-box'); }
    catch { return; }
    if (source.value || pending || preparing || sending || hash.length > 1600) return;
    const raw = hash.slice(prefix.length);
    let canonical = '';
    if (raw && !raw.includes('&')) {
      try { canonical = sharedSource(decodeURIComponent(raw)); } catch {}
    }
    if (canonical) source.value = canonical;
    else report('The shared link could not be filled in. Paste a public event link to continue.');
  }

  updateContact();
  window.addEventListener('hashchange', openDropBoxFromLink);
  openDropBoxFromLink();
  if (expansion.open) checkAvailability();
})();
