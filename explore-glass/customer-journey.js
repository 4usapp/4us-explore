const SCHEMA = '4us.public.website.events.v1';
// Events come straight from the 4Us app's database (the same list the app shows).
const SUPABASE_URL = 'https://gcjzdqdzbodxauoafsib.supabase.co';
const SUPABASE_KEY = 'sb_publishable_3urRBcADosXQdIuSAPKAFg_GvT22ErM'; // public, read-only key (same one the app ships)
const TIX_ORIGIN = 'https://tix.4us.co';
const FEED_FIELDS = 'id,title,venue,address,starts_at,ends_at,image_url,external_link,free,kind,description';
export const publicEventId = (id) => `evt_${String(id).padStart(12, '0')}`;
function cityOf(address) {
  const parts = String(address || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3 && /^\d{5}(?:-\d{4})?$/.test(parts.at(-1))) return `${parts.at(-3)}, ${parts.at(-2)}`;
  if (parts.length >= 2) return parts.slice(-2).join(', ');
  return null;
}
function iso(value) { return new Date(value).toISOString(); }
// Pull up / RSVP / Get tickets, the same rule as the app:
// sold on 4Us or a paid organizer link = Get tickets; free organizer link = RSVP; no link = Pull up.
export function feedRow(event) {
  const startAt = Date.parse(event.starts_at);
  let endAt = event.ends_at ? Date.parse(event.ends_at) : null;
  if (endAt !== null && !(endAt > startAt)) endAt = null;
  const expiresAt = endAt ?? startAt + 6 * 3_600_000;
  const onFourUs = event.kind === 'ticketed' && !event.external_link;
  const ticketUrl = onFourUs ? `${TIX_ORIGIN}/${event.id}` : (event.external_link || null);
  const admissionStatus = onFourUs ? 'ticketed' : ticketUrl ? (event.free ? 'rsvp' : 'ticketed') : 'free_entry';
  const title = String(event.title || '').replace(/\s+/g, ' ').trim().slice(0, 250);
  return {
    id: publicEventId(event.id), revision: 1, title,
    startAt: iso(startAt), endAt: endAt === null ? null : iso(endAt), expiresAt: iso(expiresAt),
    venue: event.venue ? String(event.venue).trim().slice(0, 250) : null,
    city: cityOf(event.address), address: event.address ? String(event.address).trim().slice(0, 300) : null,
    description: event.description ? String(event.description).slice(0, 3_000) : null,
    ticketUrl, admissionStatus,
    artwork: /^https:\/\//i.test(event.image_url || '') ? { url: event.image_url, alt: `Flyer for ${title}`.slice(0, 180) } : null,
  };
}
async function loadSupabaseSnapshot(fetcher, signal) {
  const now = Date.now();
  const rows = [];
  for (let offset = 0; offset < 1_000; offset += 200) {
    const query = `select=${FEED_FIELDS}&status=eq.published&visibility=eq.public&ends_at=gt.${new Date(now).toISOString()}&order=starts_at.asc,id.asc&offset=${offset}&limit=200`;
    const response = await fetcher(`${SUPABASE_URL}/rest/v1/events?${query}`, {
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, Accept: 'application/json' },
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
    });
    if (!response.ok) invalidFeed();
    const page = await response.json();
    if (!Array.isArray(page)) invalidFeed();
    rows.push(...page);
    if (page.length < 200) break;
  }
  const events = rows.filter((event) => event && event.title && event.starts_at && !Number.isNaN(Date.parse(event.starts_at))).map(feedRow);
  return { schema: SCHEMA, generatedAt: new Date(now).toISOString(), validUntil: new Date(now + 85_000).toISOString(), events };
}
const EVENT_ID = /^evt_[A-Za-z0-9_-]{12,64}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SNAPSHOT_KEYS = new Set(['schema', 'generatedAt', 'validUntil', 'events']);
const EVENT_KEYS = new Set([
  'id', 'revision', 'title', 'startAt', 'endAt', 'expiresAt', 'venue', 'city',
  'address', 'description', 'ticketUrl', 'admissionStatus', 'artwork', 'guestArtwork',
]);
const ARTWORK_KEYS = new Set(['url', 'alt']);
const SECRET_PARAMETER = /^(?:access_token|api[_-]?key|auth|credential|key|password|secret|session|sig(?:nature)?|token|x-amz-.+|x-goog-.+)$/i;
const DATE_LABEL = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const DATE_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
const PACIFIC_HOUR = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23',
});
const EXPLORE_TITLE = 'Explore Los Angeles events — 4Us';
const POCKET_TITLE = 'Pocket: your saved events — 4Us';
const PUBLIC_ORIGIN = 'https://explore.4us.co';
const SAVED_KEY = '4us.public.pocket.ids';
const APPEARANCE_KEY = '4us.public.appearance';
const SAVED_LIMIT = 200;
// Publicly verified addresses tied to the exact current approval revision.
const PUBLIC_VENUE_ADDRESSES = {
  "evt_s7lV7N-KTc34WxuYBOxm78-i:2": "7850 Melrose Ave, Los Angeles, CA 90046",
  "evt_tOGVP9kFE2bRVCrKJWQQ_Haa:1": "9637 S Western Ave, Los Angeles, CA 90047",
  "evt_BrKa42CeOa41afDYcpjY60rD:2": "450 S Market St, Inglewood, CA 90301",
  "evt_2V_Hz854a9GIal67sQYdcmey:2": "312 E Queen St, Inglewood, CA 90301"
};
// Existing Event Ops Contact Host evidence: exact approved event + revision.
// These are organizer contacts, never substitutes for ticket/RSVP destinations.
const PUBLIC_HOST_CONTACTS = {
  'evt_2V_Hz854a9GIal67sQYdcmey:2': 'https://blackbeingla.org/',
  'evt_WZ4kUzo9wBi5iZD6zYFKet0f:2': 'https://www.instagram.com/leimertparkla/',
  'evt_dfie3zWVmGC9tYCB9ez3lPz9:2': 'https://www.reachla.info/contact',
};
const MAP_PROVIDERS = [
  ['Apple Maps', 'https://maps.apple.com/directions?destination='],
  ['Google Maps', 'https://www.google.com/maps/dir/?api=1&destination='],
  ['Waze', 'https://waze.com/ul?q='],
];
const QUICK_DATES = new Set(['any', 'tonight', 'tomorrow', 'weekend']);
const REFRESH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

// Desktop title groupings for known event formats; never infer categories from a venue,
// performer, arbitrary tags or a ticket URL. Unmapped listings remain in All events.
// This is a presentation bridge until the approved feed exposes category metadata.
const DESKTOP_CATEGORY_SAMPLES = [
  ['art', 'Art & Culture', ['DTLA ArtNight', 'Covers For Lovers', 'Easy Mo Bee: ICONIC BEATS', 'Cult Classics Cinema Presents DREAMGIRLS']],
  ['community', 'Community', ['The Blackout Game Night', 'First Saturdays in Leimert', "LLBA’s Holiday Mixer", 'Speaker Series: Ori', 'AACCLB Kwanzaa Celebration']],
  ['music', 'Live Music', ['MOODHAUS', 'BOOMBOX 20 YEAR', 'Rhythm & JUNGLE vol. 4']],
  ['nightlife', 'Nightlife', ['SKANKING SWEET', 'IF YOU LOVE ME', 'Dat R&B Party', 'Playback', 'PGL TRAP MUSIC', 'REDD CHRISTMAS PARTY', 'An R&B Christmas Party For The Culture', 'SOCA IN THE CITY LA']],
];
const categoryTitle = (value) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function desktopCategoryGroups(events) {
  return DESKTOP_CATEGORY_SAMPLES.map(([id, name, samples]) => ({
    id, name, events: events.filter((event) => samples.some((sample) => {
      const title = categoryTitle(event.title), prefix = categoryTitle(sample);
      return title === prefix || title.startsWith(prefix + ' ');
    })),
  }));
}

function invalidFeed() {
  throw new TypeError('Invalid public event snapshot');
}

function hasOnlyKeys(value, allowed) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => allowed.has(key));
}

function readTimestamp(value) {
  if (typeof value !== 'string' || !UTC_TIME.test(value)) invalidFeed();
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) invalidFeed();
  return time;
}

function readText(value, maximum) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    invalidFeed();
  }
  return value.trim() || null;
}

function readTicket(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value) || /[\s\\]/.test(value)) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port || url.hash
      || !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i.test(url.hostname)
      || /(?:^|\.)(?:localhost|local|internal|test|example|invalid|corp)$/i.test(url.hostname)
      || /^(?:drive|docs)\.google\.com$/i.test(url.hostname)
      || (/(?:^|\.)4us\.co$/i.test(url.hostname) && /^\/(?:api|private)(?:\/|$)/i.test(url.pathname))
      || [...url.searchParams.keys()].some((key) => SECRET_PARAMETER.test(key))) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function readArtwork(value, id, revision) {
  if (!hasOnlyKeys(value, ARTWORK_KEYS) || typeof value.url !== 'string' || value.url.length > 2048
    || !/^https:\/\/[^\s\\]+$/i.test(value.url)
    || typeof value.alt !== 'string' || value.alt.length > 180
    || /[\u0000-\u001F\u007F]/.test(value.alt)) {
    return null;
  }
  return { url: value.url, alt: value.alt.trim() };
}

export function readPublicSnapshot(payload) {
  if (!hasOnlyKeys(payload, SNAPSHOT_KEYS) || payload.schema !== SCHEMA
    || !Array.isArray(payload.events) || payload.events.length > 1_000) invalidFeed();
  const generatedAt = readTimestamp(payload.generatedAt);
  const validUntil = readTimestamp(payload.validUntil);
  if (validUntil <= generatedAt || validUntil - generatedAt > 90_000) invalidFeed();
  const ids = new Set();
  const events = payload.events.map((row) => {
    if (!hasOnlyKeys(row, EVENT_KEYS) || typeof row.id !== 'string' || !EVENT_ID.test(row.id)
      || ids.has(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1) invalidFeed();
    ids.add(row.id);
    const title = readText(row.title, 250);
    const startAt = readTimestamp(row.startAt);
    const endAt = row.endAt == null ? null : readTimestamp(row.endAt);
    const expiresAt = readTimestamp(row.expiresAt);
    if (!title || expiresAt < startAt || (endAt !== null && (endAt <= startAt || expiresAt === startAt))) invalidFeed();
    const ticketUrl=readTicket(row.ticketUrl);
    const admissionStatus=row.admissionStatus==='free_entry' && row.ticketUrl==null ? 'free_entry'
      : ticketUrl && (row.admissionStatus==='rsvp' || row.admissionStatus==='ticketed') ? row.admissionStatus : null;
    return {
      id: row.id, revision: row.revision, title, startAt, endAt, expiresAt,
      venue: readText(row.venue, 250), city: readText(row.city, 150), address: readText(row.address, 300),
      description: readText(row.description, 3_000), ticketUrl, admissionStatus,
      artwork: readArtwork(row.artwork, row.id, row.revision),
    };
  });
  return { generatedAt, validUntil, events };
}

function eventExpiry(event) {
  return Math.min(event.expiresAt, event.endAt ?? Infinity);
}

export function currentPublicEvents(snapshot, now) {
  if (!snapshot || snapshot.validUntil <= now) return [];
  return snapshot.events
    .filter((event) => eventExpiry(event) > now)
    .sort((left, right) => left.startAt - right.startAt || left.id.localeCompare(right.id));
}

function eventDay(startAt) {
  const parts = new Map(DATE_PARTS.formatToParts(startAt).map(({ type, value }) => [type, value]));
  return [parts.get('year'), parts.get('month'), parts.get('day')].join('-');
}

function dayOffset(day, amount) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function filterQuickDate(events, quickDate, now) {
  if (quickDate === 'any' || !QUICK_DATES.has(quickDate)) return events;
  const today = eventDay(now);
  if (quickDate === 'tonight') {
    const evening = dayOffset(today, Number(PACIFIC_HOUR.format(now)) < 6 ? -1 : 0);
    const morning = dayOffset(evening, 1);
    return events.filter(({ startAt }) => {
      const day = eventDay(startAt);
      const hour = Number(PACIFIC_HOUR.format(startAt));
      return (day === evening && hour >= 17) || (day === morning && hour < 6);
    });
  }
  if (quickDate === 'tomorrow') {
    const tomorrow = dayOffset(today, 1);
    return events.filter(({ startAt }) => eventDay(startAt) === tomorrow);
  }
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  const saturday = dayOffset(today, weekday === 0 ? -1 : 6 - weekday);
  const sunday = dayOffset(saturday, 1);
  return events.filter(({ startAt }) => {
    const day = eventDay(startAt);
    return day === saturday || day === sunday;
  });
}

function searchText(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function publicCity(value) {
  return (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/,\s*California$/i, ', CA');
}

export function filterPublicEvents(events, { query, from, through, venue, city }) {
  const terms = searchText(query).split(/\s+/u).filter(Boolean);
  return events.filter((event) => {
    if (venue && event.venue !== venue) return false;
    if (city && publicCity(event.city) !== city) return false;
    if (from || through) {
      const day = eventDay(event.startAt);
      if (from && day < from || through && day > through) return false;
    }
    if (!terms.length) return true;
    const searchable = searchText([event.title, event.venue, event.city, event.description].filter(Boolean).join(' '));
    return terms.every((term) => searchable.includes(term));
  });
}

function eventLink(document, href, text) {
  const link = document.createElement('a');
  link.href = href;
  link.textContent = text;
  return link;
}

function eventAction(document, className, title, listener) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = title;
  button.addEventListener('click', listener);
  return button;
}

function showSavedState(button, event, saved) {
  button.textContent = saved ? 'Saved' : 'Save';
  button.setAttribute('aria-pressed', String(saved));
  button.setAttribute('aria-label', `${saved ? 'Remove from Pocket' : 'Save to Pocket'}: ${event.title}`);
}

function readSaved(window) {
  try {
    const value = window.localStorage?.getItem(SAVED_KEY);
    if (!value || value.length > (SAVED_LIMIT + 1) * 72) return new Set();
    const ids = JSON.parse(value);
    if (Array.isArray(ids)) {
      return new Set(ids.slice(0, SAVED_LIMIT).filter((id) => typeof id === 'string' && EVENT_ID.test(id)));
    }
  } catch {
    // A browser may block local storage. Browse and ticket links still work.
  }
  return new Set();
}

function publicMapAddress(document, event) {
  const address = event.address || PUBLIC_VENUE_ADDRESSES[event.id + ':' + event.revision];
  if (!address) return null;
  const text = document.createElement('p');
  text.className = 'public-event-location';
  text.textContent = address;
  if (!/^\d+[\p{L}\d-]*\s+\p{L}/u.test(address)) return text;
  const chooser = document.createElement('details');
  chooser.className = 'public-venue-directions';
  const label = document.createElement('summary');
  label.textContent = address;
  label.setAttribute('aria-label', 'Get directions to ' + address);
  const choices = document.createElement('div');
  choices.className = 'public-venue-options';
  for (const [name, url] of MAP_PROVIDERS) {
    const link = eventLink(document, url + encodeURIComponent(address), name);
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    choices.append(link);
  }
  chooser.append(label, choices);
  return chooser;
}

export function createArtworkRecovery({now = Date.now, schedule = setTimeout} = {}) {
  const attempts = new WeakMap();
  let nextRetryAt = 0;
  return function recover(image, url, errorEvent) {
    const count = attempts.get(image) ?? 0;
    if (!image.isConnected || count >= 2) {
      image.remove();
      return;
    }
    attempts.set(image, count + 1);
    // Keep existing modal error handling for the final failure. Space retries
    // across the page so a gallery burst does not immediately repeat itself.
    errorEvent?.stopImmediatePropagation();
    const time = now();
    const retryAt = Math.max(time + 1500, nextRetryAt);
    nextRetryAt = retryAt + 1300;
    schedule(() => {
      if (!image.isConnected) return;
      image.removeAttribute('src');
      image.src = url;
    }, retryAt - time);
  };
}

const recoverArtwork = createArtworkRecovery();

function publicArtwork(document, event) {
  if (!event.artwork) return null;
  const image = document.createElement('img');
  image.className = 'public-card-art-image';
  image.alt = event.artwork.alt;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.draggable = false;
  image.addEventListener('load', () => image.setAttribute('data-orbit-loaded', ''), { once: true });
  image.addEventListener('error', error => recoverArtwork(image, event.artwork.url, error));
  image.src = event.artwork.url;
  return image;
}

function publicArtworkPanel(document, event, artwork, compact, fallbackMark = '/explore-glass/4us-blue-yellow.png', detail = false) {
  const panel = document.createElement('div');
  panel.className = compact ? 'public-card-art public-pocket-art' : 'public-card-art';
  const surface = compact || detail ? document.createElement('div') : eventLink(document, `/events/${event.id}/`, '');
  surface.className = 'public-card-art-link';
  surface.setAttribute(compact ? 'aria-hidden' : 'aria-label', compact ? 'true' : `Open details for ${event.title}`);
  const fallback = document.createElement('span');
  fallback.className = 'public-card-fallback';
  fallback.setAttribute('aria-hidden', 'true');
  const mark = document.createElement('img');
  mark.className = 'public-card-art-brand';
  mark.src = fallbackMark;
  mark.alt = '';
  mark.draggable = false;
  fallback.append(mark);
  if (!compact) {
    const title = document.createElement('span');
    title.className = 'public-card-art-title';
    title.textContent = event.title;
    const note = document.createElement('span');
    note.className = 'public-flyer-note';
    note.textContent = 'Flyer unavailable';
    fallback.append(title, note);
  }
  surface.append(fallback);
  if (artwork) surface.append(artwork);
  panel.append(surface);
  return panel;
}

function artworkEnlarge(document, event, actions) {
  const enlarge = eventAction(document, 'public-enlarge-artwork', 'Enlarge flyer', () => actions.enlarge(event));
  enlarge.setAttribute('aria-label', 'Enlarge flyer for ' + event.title);
  return enlarge;
}

function publicArtworkActions(document, event, actions, compact = false) {
  const wrapper = document.createElement('div');
  wrapper.className = 'public-card-actions';
  if (!compact) {
    const share = eventAction(document, 'public-share-action', 'Share', () => actions.share(event));
    share.setAttribute('aria-label', `Share ${event.title}`);
    wrapper.append(share);
  }
  const save = eventAction(document, 'public-save-action', 'Save', () => actions.toggle(event, save));
  showSavedState(save, event, actions.saved.has(event.id));
  wrapper.append(save);
  return wrapper;
}

function publicCard(document, event, detail, actions, presentation) {
  const entry = document.createElement(detail ? 'article' : 'li');
  entry.className = detail ? 'public-event-card public-event-detail' : 'public-event-card';
  const compact = presentation === 'pocket';
  const copyOnly = presentation === 'deck-copy';
  const isDeck = presentation === 'deck' || copyOnly;
  const isGrid = presentation === 'grid';
  const artwork = copyOnly ? null : publicArtwork(document, event);
  let copy = entry;
  let panel;
  if (isDeck || isGrid || compact) {
    copy = document.createElement('div');
    copy.className = 'public-card-copy';
    if (!copyOnly) {
      panel = publicArtworkPanel(document, event, artwork, compact);
      entry.append(panel);
    }
    entry.append(copy);
  } else if (detail) {
    panel = publicArtworkPanel(document, event, artwork, false, '/explore-glass/4us-blue-yellow.png', true);
    panel.className = 'public-card-art public-detail-art';
    entry.append(panel);
  } else if (artwork) {
    entry.append(artwork);
  }
  const title = document.createElement(detail ? 'h1' : 'h3');
  if (detail) {
    title.textContent = event.title;
  } else {
    title.append(eventLink(document, `/events/${event.id}/`, event.title));
  }
  const time = document.createElement('time');
  time.dateTime = new Date(event.startAt).toISOString();
  time.textContent = DATE_LABEL.format(event.startAt);
  copy.append(title, time);
  if (!compact && (event.venue || event.city)) {
    const location = document.createElement('p');
    location.className = 'public-event-location';
    location.textContent = [event.venue, event.city].filter(Boolean).join(' · ');
    copy.append(location);
  }
  if (detail) {
    const address = publicMapAddress(document, event);
    if (address) entry.append(address);
  }
  if (artwork && actions?.enlarge && (isDeck || isGrid || detail)) {
    (isDeck || isGrid ? panel : entry).append(artworkEnlarge(document, event, actions));
  }
  if (detail && event.endAt !== null) {
    const end = document.createElement('p');
    end.textContent = `Ends ${DATE_LABEL.format(event.endAt)}`;
    entry.append(end);
  }
  if (!isDeck && !isGrid && !compact && event.description) {
    const description = document.createElement('p');
    description.textContent = event.description;
    entry.append(description);
  }
  if (isDeck || isGrid) {
    const link = eventLink(document, `/events/${event.id}/`, 'See event');
    link.className = 'public-card-cta';
    copy.append(link);
  } else if (!compact && event.admissionStatus === 'free_entry') {
    const note = document.createElement('p');
    note.className = 'public-ticket-link-status';
    note.textContent = 'Just Pull Up · No RSVP required';
    copy.append(note);
  } else if (!compact && event.ticketUrl) {
    const label = event.admissionStatus === 'ticketed' ? 'Get Tickets'
      : event.admissionStatus === 'rsvp' ? 'RSVP' : 'Organizer listing';
    const link = eventLink(document, event.ticketUrl, label);
    link.referrerPolicy = 'no-referrer';
    link.rel = 'noreferrer';
    link.setAttribute('aria-label', `${label} for ${event.title}`);
    link.className = 'public-card-cta';
    copy.append(link);
  } else if (detail) {
    const note = document.createElement('p');
    note.className = 'public-ticket-link-status';
    note.textContent = 'No verified ticket or RSVP link is available for this listing yet.';
    copy.append(note);
    const host = PUBLIC_HOST_CONTACTS[`${event.id}:${event.revision}`];
    if (host && actions?.current) {
      const contact = eventLink(document, host, 'Contact host');
      contact.className = 'public-host-contact public-card-cta';
      contact.setAttribute('aria-label', `Contact host for ${event.title}`);
      contact.rel = 'noopener noreferrer';
      contact.target = '_blank';
      contact.referrerPolicy = 'no-referrer';
      contact.addEventListener('click', (click) => { if (!actions.current(event)) click.preventDefault(); });
      copy.append(contact);
    }
  }
  if (actions && !copyOnly) {
    (isDeck || isGrid ? panel : entry).append(publicArtworkActions(document, event, actions, compact));
  }
  return entry;
}

const COVERFLOW = { neighbors: 2, stride: .55, threshold: .22, lookahead: .1, settleMs: 300, wheelIdleMs: 160 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const loopIndex = (index, length) => ((index % length) + length) % length;

function coverflowPose(distance, width, reduced) {
  const magnitude = Math.abs(distance);
  if (reduced) return { x: distance * width * .30, y: 0, turn: 0, scale: 1, opacity: magnitude > 1 ? 0 : 1 };
  return {
    x: Math.sin(distance * .70) * width * .44,
    y: (1 - Math.cos(distance * .70)) * 20 - distance * 12,
    turn: -distance * 27,
    scale: Math.max(.70, 1 - .155 * magnitude),
    opacity: clamp(1 - .19 * magnitude, 0, 1),
  };
}

export function mountCoverflow(surface, window, { createCover, commitSelection, setBusy, activateCover }) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let records = [];
  let catalogKey = '';
  let position = 0;
  let target = 0;
  let active = 0;
  let width = surface.clientWidth;
  let swipe;
  let wheelGesture;
  let wheelTimer;
  let frame = 0;
  let settling = false;
  let suppressClickUntil = 0;
  const covers = new Map();

  function stop() {
    window.cancelAnimationFrame(frame);
    frame = 0;
    settling = false;
  }

  function paint() {
    const moving = Boolean(swipe?.horizontal || wheelGesture || settling);
    if (surface.dataset.moving !== String(moving)) {
      surface.dataset.moving = String(moving);
      setBusy(moving);
    }
    if (!records.length) return;

    const radius = Math.min(COVERFLOW.neighbors, records.length - 1);
    const center = Math.round(position);
    const first = center - radius;
    const last = center + radius;
    for (const [index, panel] of covers) {
      if (index >= first && index <= last) continue;
      panel.remove();
      covers.delete(index);
    }
    for (let index = first; index <= last; index++) {
      const event = records[loopIndex(index, records.length)];
      let panel = covers.get(index);
      if (!panel) {
        panel = createCover(event);
        panel.dataset.orbitPanel = event.id;
        panel.inert = true;
        panel.setAttribute('aria-hidden', 'true');
        covers.set(index, panel);
        surface.append(panel);
      }
      const distance = index - position;
      const { x, y, turn, scale, opacity } = coverflowPose(distance, width, reduce.matches);
      panel.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) rotateY(${turn.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      panel.style.opacity = opacity.toFixed(3);
      panel.style.zIndex = String(200 - Math.round(Math.abs(distance) * 60));
      const selected = index === active && !moving;
      if (panel.inert === selected) {
        panel.inert = !selected;
        panel.setAttribute('aria-hidden', String(!selected));
        if (selected) activateCover(panel, event);
      }
    }
  }

  function commit(index, notify) {
    settling = false;
    position = target = active = index;
    paint();
    if (notify && records.length) commitSelection(records[loopIndex(active, records.length)]);
  }

  function settle(next) {
    stop();
    target = next;
    if (reduce.matches || Math.abs(position - next) < .002) return commit(next, true);
    const start = position;
    const began = window.performance.now();
    settling = true;
    paint();
    function tick(now) {
      const t = clamp((now - began) / COVERFLOW.settleMs, 0, 1);
      if (t >= 1 || reduce.matches) {
        frame = 0;
        commit(next, true);
        return;
      }
      position = start + (next - start) * (1 - (1 - t) ** 3);
      paint();
      frame = window.requestAnimationFrame(tick);
    }
    frame = window.requestAnimationFrame(tick);
  }

  function releaseWheel() {
    if (wheelTimer !== undefined) window.clearTimeout(wheelTimer);
    wheelTimer = undefined;
    const gesture = wheelGesture;
    wheelGesture = undefined;
    return gesture;
  }

  function settleWheel() {
    const gesture = releaseWheel();
    if (!gesture) return;
    // Select at most one card after the whole wheel burst. Trackpad momentum
    // and a direction change belong to that same burst until it goes quiet.
    const advance = Math.abs(gesture.travel) >= gesture.threshold ? Math.sign(gesture.travel) : 0;
    settle(gesture.anchor + advance);
  }

  function step(direction) {
    if (records.length < 2 || swipe?.horizontal) return;
    const anchor = wheelGesture ? Math.round(position) : target;
    releaseWheel();
    settle(anchor + direction);
  }

  surface.addEventListener('wheel', (event) => {
    if (records.length < 2 || !width || swipe?.horizontal || event.ctrlKey || event.metaKey || event.deltaZ ||
      !Number.isFinite(event.deltaX) || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.2) return;
    if (!wheelGesture && !event.cancelable) return;
    if (event.cancelable) event.preventDefault();

    if (!wheelGesture) {
      stop();
      wheelGesture = { origin: position, anchor: Math.round(position), travel: 0,
        stride: width * COVERFLOW.stride, threshold: clamp(width * .09, 26, 44) };
    }
    const gesture = wheelGesture;
    const pixels = event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1);
    gesture.travel = clamp(gesture.travel + pixels, -gesture.stride, gesture.stride);
    position = gesture.origin + gesture.travel / gesture.stride;
    paint();

    if (wheelTimer !== undefined) window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(settleWheel, COVERFLOW.wheelIdleMs);
  }, { passive: false });

  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || swipe || records.length < 2 || !width) return;
    const control = event.target.closest('a, button, input');
    if (control && !control.classList.contains('public-card-art-link')) return;
    suppressClickUntil = 0;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: position, horizontal: false,
      lastX: event.clientX, lastTime: event.timeStamp, velocity: 0 };
  });
  surface.addEventListener('pointermove', (event) => {
    if (event.pointerId !== swipe?.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.horizontal) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        swipe = undefined;
        return;
      }
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.18) return;
      releaseWheel();
      stop();
      swipe.horizontal = true;
      swipe.origin = position;
      surface.setPointerCapture(event.pointerId);
    }
    const elapsed = event.timeStamp - swipe.lastTime;
    if (elapsed > 0) {
      const velocity = (event.clientX - swipe.lastX) / elapsed;
      swipe.velocity = elapsed > 70 || Math.sign(velocity) !== Math.sign(swipe.velocity)
        ? velocity : (velocity * .7 + swipe.velocity * .3);
    }
    swipe.lastX = event.clientX;
    swipe.lastTime = event.timeStamp;
    position = swipe.origin - dx / (width * COVERFLOW.stride);
    paint();
  });

  function finish(event, cancelled = false) {
    if (event.pointerId !== swipe?.id) return;
    const gesture = swipe;
    swipe = undefined;
    if (!gesture.horizontal) return;
    suppressClickUntil = window.performance.now() + 320;
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
    const visible = Math.round(position);
    if (cancelled) return settle(visible);
    const delta = gesture.origin - (event.clientX - gesture.x) / (width * COVERFLOW.stride);
    const velocity = event.timeStamp - gesture.lastTime > 85 ? 0 : -gesture.velocity * 1000 / (width * COVERFLOW.stride);
    const anchor = Math.round(gesture.origin);
    const projected = delta + clamp(velocity * COVERFLOW.lookahead, -.46, .46);
    const move = projected - anchor;
    const next = Math.abs(move) >= COVERFLOW.threshold ? anchor + Math.sign(move) : anchor;
    settle(next);
  }

  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', (event) => finish(event, true));
  surface.addEventListener('lostpointercapture', (event) => {
    // Touch initially captures on the flyer link. Transferring capture to the
    // carousel must not cancel that gesture when the link reports the loss.
    if (event.target === surface) finish(event, true);
  });
  surface.addEventListener('pointerleave', (event) => {
    if (event.pointerId === swipe?.id && !swipe.horizontal) swipe = undefined;
  });
  surface.addEventListener('dragstart', (event) => event.preventDefault());
  surface.addEventListener('click', (event) => {
    if (event.detail && window.performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  surface.addEventListener('keydown', (event) => {
    if (event.target !== surface || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    step(event.key === 'ArrowRight' ? 1 : -1);
  });
  const resize = () => {
    width = surface.clientWidth;
    paint();
  };
  if (window.ResizeObserver) new window.ResizeObserver(resize).observe(surface);
  else window.addEventListener('resize', resize);
  reduce.addEventListener('change', () => {
    if (reduce.matches && settling) { stop(); commit(target, true); }
    else paint();
  });

  return {
    step,
    repaintActive() {
      if (records.length && !settling && !swipe?.horizontal && !wheelGesture) {
        const panel = covers.get(active);
        if (panel) activateCover(panel, records[loopIndex(active, records.length)]);
      }
    },
    update(next, selectedId) {
      const key = JSON.stringify(next.map(({ id, revision, title, artwork }) => [id, revision, title, artwork]));
      if (key === catalogKey) return;
      catalogKey = key;
      releaseWheel();
      stop();
      const pointer = swipe?.id;
      swipe = undefined;
      if (pointer !== undefined && surface.hasPointerCapture(pointer)) surface.releasePointerCapture(pointer);
      covers.clear();
      surface.replaceChildren();
      records = next;
      surface.hidden = !next.length;
      surface.toggleAttribute('data-wheel-enabled', next.length > 1);
      width = surface.clientWidth;
      commit(Math.max(0, next.findIndex(({ id }) => id === selectedId)), false);
    },
  };
}

function browseControls(document) {
  const fields = {
    query: document.querySelector('#explore-query'),
    from: document.querySelector('#explore-from'),
    through: document.querySelector('#explore-through'),
    venue: document.querySelector('#explore-venue'),
  };
  if (!Object.values(fields).every(Boolean)) return null;
  const city = document.querySelector('#explore-city');
  return city ? { ...fields, city } : fields;
}

function syncVenues(document, select, events, field = 'venue') {
  const values = [...new Set(events.map((event) => field === 'city' ? publicCity(event.city) : event[field]).filter(Boolean))];
  const selected = values.includes(select.value) ? select.value : '';
  values.sort((left, right) => left.localeCompare(right));
  const labels = ['', ...values];
  if (labels.length !== select.options.length || labels.some((value, index) => value !== select.options[index].value)) {
    select.replaceChildren(...labels.map((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value || (field === 'city' ? 'All cities' : 'All venues');
      return option;
    }));
  }
  select.value = selected;
}

export function mountPublicEvents(document, window) {
  const list = document.querySelector('#public-event-list');
  const status = document.querySelector('#public-event-status');
  if (!list || !status) return;
  const browse = document.querySelector('#public-event-browse');
  const orbit = document.querySelector('#public-event-orbit');
  const coverflowSurface = document.querySelector('#public-coverflow');
  const coverflowStatus = document.querySelector('#public-orbit-selection');
  const cardAction = document.querySelector('#public-card-main-action');
  const savedFilter = document.querySelector('#public-saved-only');
  const searchToggle = document.querySelector('#public-search-toggle');
  const searchForm = document.querySelector('#public-search-form');
  const dateLabel = document.querySelector('#public-date-label');
  const flyerDialog = document.querySelector('#public-flyer-dialog');
  const flyerStatus = document.querySelector('#public-flyer-status');
  const flyerRetry = document.querySelector('#public-flyer-retry');
  const detail = document.querySelector('#public-event-detail');
  const pocket = document.querySelector('#public-pocket');
  const pocketList = document.querySelector('#public-pocket-list');
  const pocketStatus = document.querySelector('#public-pocket-status');
  const browseModes = document.querySelector('#public-browse-modes');
  const cardMode = document.querySelector('#public-card-mode');
  const listMode = document.querySelector('#public-list-mode');
  const gridMode = document.querySelector('#public-grid-mode');
  const resultCount = document.querySelector('#public-event-count');
  const retryEvents = document.querySelector('#public-event-retry');
  const categorySection = document.querySelector('#desktop-categories');
  const categoryStacks = document.querySelector('#desktop-category-stacks');
  const categoryClear = document.querySelector('#desktop-category-clear');
  const categoryHeading = document.querySelector('#desktop-results-heading');
  const densityFive = document.querySelector('#public-grid-density-5');
  const densityTen = document.querySelector('#public-grid-density-10');
  const cardNav = document.querySelector('#public-card-nav');
  const previous = document.querySelector('#public-card-prev');
  const next = document.querySelector('#public-card-next');
  const appearance = document.querySelector('#public-appearance');
  const appearanceLabel = appearance?.querySelector('span');
  const actionStatus = document.querySelector('#public-action-status');
  const quickDates = document.querySelector('#public-quick-dates');
  const quickButtons = Array.from(document.querySelectorAll?.('#public-quick-dates [data-quick-date]') ?? []);
  const id = window.location?.pathname?.match(/^\/events\/(evt_[A-Za-z0-9_-]{12,64})\/?$/)?.[1];
  const showDetail = Boolean(detail && id);
  const showPocket = Boolean(pocket && pocketList && pocketStatus && window.location?.pathname === '/pocket/');
  const controls = showDetail || showPocket ? null : browseControls(document);
  const hasDeck = Boolean(cardMode && listMode && cardNav && previous && next);
  const hasPocket = Boolean(pocket && pocketList && pocketStatus);
  const isBrowse = !showDetail && !showPocket;
  if (document.body && searchToggle) document.body.setAttribute('data-public-route', isBrowse ? 'explore' : showPocket ? 'pocket' : 'event');
  if (showDetail) {
    const pageHeading = document.querySelector('#events h1.public-sr-only');
    if (pageHeading) { const label = document.createElement('p'); label.className = pageHeading.className; label.textContent = pageHeading.textContent; pageHeading.replaceWith(label); }
    list.hidden = true;
    detail.hidden = false;
    browse.hidden = true;
    if (orbit) orbit.hidden = true;
    document.querySelector('#public-event-back').hidden = false;
  }
  if (showPocket) {
    list.hidden = true;
    browse.hidden = true;
    if (orbit) orbit.hidden = true;
    status.hidden = true;
    pocket.hidden = false;
    document.title = POCKET_TITLE;
  }
  document.querySelector(showPocket ? '[data-public-nav="pocket"]' : '[data-public-nav="explore"]')
    ?.setAttribute('aria-current', 'page');

  let saved = hasPocket ? readSaved(window) : new Set();
  document.querySelector(`[data-desktop-nav="${showPocket ? 'pocket' : 'explore'}"]`)
    ?.setAttribute('aria-current', 'page');
  const desktop = gridMode && isBrowse ? window.matchMedia?.('(min-width: 64rem), (min-width: 48rem) and (pointer: fine)') : null;
  let mobileMode = hasDeck ? 'cards' : 'list';
  let desktopMode = 'grid';
  let mode = desktop?.matches ? desktopMode : mobileMode;
  if (gridMode) gridMode.hidden = !desktop?.matches;
  let quickDate = 'any';
  let savedOnly = false;
  let selectedCategory = '';
  let allEventsOpen = false;
  let categorySignature = '';
  let gridColumns = 10;
  function applyGalleryDensity() {
    list.setAttribute('data-grid-columns', String(gridColumns));
    densityFive?.setAttribute('aria-pressed', String(gridColumns === 5));
    densityTen?.setAttribute('aria-pressed', String(gridColumns === 10));
  }
  applyGalleryDensity();
  for (const [button, columns] of [[densityFive, 5], [densityTen, 10]]) button?.addEventListener('click', () => {
    gridColumns = columns;
    if (desktop?.matches) { mode = desktopMode = 'grid'; render(); }
    applyGalleryDensity();
  });
  let currentFlyer;
  let flyerRequest = 0;
  let flyerTimer;
  let coverflow;
  let cards = [];
  let selectedCardId;
  let cardIndex = 0;
  let snapshot;
  let receivedAt;
  let latestGeneratedAt = -Infinity;
  let signature = '';
  let expirationTimer;
  let actionStatusTimer;
  let inFlight;

  function currentTime() {
    return snapshot
      ? Math.max(window.Date.now(), snapshot.generatedAt + (window.performance.now() - receivedAt))
      : window.Date.now();
  }

  function announce(message) {
    if (!actionStatus) return;
    window.clearTimeout(actionStatusTimer);
    actionStatus.textContent = message;
    actionStatusTimer = window.setTimeout(() => { actionStatus.textContent = ''; }, 3200);
  }

  function authorized(event) {
    const now = currentTime();
    if (!snapshot || snapshot.validUntil <= now) return false;
    return snapshot.events.some((candidate) => candidate.id === event.id && candidate.revision === event.revision
      && eventExpiry(candidate) > now);
  }

  function toggleSave(event, button) {
    if (!authorized(event)) {
      render();
      announce('This event is no longer available.');
      return;
    }
    const updated = readSaved(window);
    const wasSaved = updated.delete(event.id);
    if (!wasSaved) {
      if (updated.size >= SAVED_LIMIT) {
        const currentIds = new Set(currentPublicEvents(snapshot, currentTime()).map(({ id }) => id));
        for (const id of updated) if (!currentIds.has(id)) updated.delete(id);
      }
      if (updated.size >= SAVED_LIMIT) {
        announce('Pocket is full. Remove an event before saving another.');
        return;
      }
      updated.add(event.id);
    }
    try {
      window.localStorage.setItem(SAVED_KEY, JSON.stringify([...updated]));
    } catch {
      announce('This browser could not store your saved events.');
      return;
    }
    saved = updated;
    if (showPocket) {
      const restoreFocus = document.activeElement === button;
      render();
      if (restoreFocus) (pocketList.querySelector('.public-save-action') ?? pocketStatus).focus();
    } else if (savedOnly) {
      render();
      savedFilter?.focus();
    } else {
      showSavedState(button, event, !wasSaved);
    }
    announce(wasSaved ? 'Removed from Pocket.' : 'Saved to Pocket on this device.');
  }

  async function shareEvent(event) {
    if (!authorized(event)) {
      render();
      announce('This event is no longer available.');
      return;
    }
    const url = `${PUBLIC_ORIGIN}/events/${event.id}/`;
    try {
      if (window.navigator.share) await window.navigator.share({ title: event.title, url });
      else {
        if (!window.navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await window.navigator.clipboard.writeText(url);
        announce('Public event link copied.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') announce('Could not share. Open the event to copy its link.');
    }
  }

  function updateDeck(events, now) {
    if (!hasDeck || !isBrowse) return events;
    const firstUpcoming = mode === 'cards' ? events.findIndex(({ startAt }) => startAt >= now) : 0;
    const ordered = firstUpcoming > 0 ? events.slice(firstUpcoming).concat(events.slice(0, firstUpcoming)) : events;
    cards = mode === 'cards'
      ? [...ordered.filter(({ artwork }) => artwork), ...ordered.filter(({ artwork }) => !artwork)]
      : ordered;
    if (cards.length) {
      const match = cards.findIndex((event) => event.id === selectedCardId);
      cardIndex = match >= 0 ? match : Math.min(cardIndex, cards.length - 1);
      selectedCardId = cards[cardIndex].id;
    }
    list.setAttribute('data-browse-mode', mode);
    cardMode.setAttribute('aria-pressed', String(mode === 'cards'));
    listMode.setAttribute('aria-pressed', String(mode === 'list'));
    gridMode?.setAttribute('aria-pressed', String(mode === 'grid'));
    previous.disabled = next.disabled = cards.length < 2;
    cardNav.hidden = mode !== 'cards' || !cards.length;
    if (orbit) orbit.hidden = mode !== 'list';
    return mode === 'cards' ? cards.slice(cardIndex, cardIndex + 1) : cards;
  }

  function enlargeFlyer(event) {
    if (!flyerDialog || !authorized(event)) return;
    const artwork = publicArtwork(document, event);
    if (!artwork) return;
    const request = ++flyerRequest;
    window.clearTimeout(flyerTimer);
    currentFlyer = event;
    artwork.loading = 'eager';
    if (flyerStatus) flyerStatus.textContent = 'Loading flyer…';
    if (document.activeElement === flyerRetry) flyerDialog.querySelector('form button')?.focus();
    if (flyerRetry) flyerRetry.hidden = true;
    const failure = () => {
      if (request !== flyerRequest) return;
      ++flyerRequest;
      window.clearTimeout(flyerTimer);
      artwork.remove();
      if (flyerStatus) flyerStatus.textContent = 'The flyer is unavailable right now. You can try again or close this view.';
      if (flyerRetry) flyerRetry.hidden = false;
    };
    artwork.addEventListener('load', () => {
      if (request !== flyerRequest) return;
      window.clearTimeout(flyerTimer);
      if (flyerStatus) flyerStatus.textContent = '';
    }, { once: true });
    artwork.addEventListener('error', failure, { once: true });
    document.querySelector('#public-flyer-title').textContent = event.title;
    document.querySelector('#public-flyer-artwork').replaceChildren(artwork);
    flyerTimer = window.setTimeout(failure, 12_000);
    if (!flyerDialog.open) flyerDialog.showModal();
  }
  flyerRetry?.addEventListener('click', () => {
    if (currentFlyer && authorized(currentFlyer)) enlargeFlyer(currentFlyer);
    else flyerDialog?.close();
  });

  function renderCategories(events) {
    if (!categorySection || !categoryStacks || !isBrowse) return;
    categorySection.hidden = !desktop?.matches;
    const groups = desktopCategoryGroups(events);
    if (categoryHeading) categoryHeading.textContent = groups.find(({ id }) => id === selectedCategory)?.name ?? 'All events';
    categoryClear?.setAttribute('aria-pressed', String(allEventsOpen && !selectedCategory));
    const next = JSON.stringify([groups, selectedCategory]);
    if (next === categorySignature) return;
    categorySignature = next;
    categoryStacks.replaceChildren(...groups.map((group) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'desktop-category-stack';
      button.setAttribute('aria-controls', 'public-event-stage');
      button.setAttribute('aria-pressed', String(group.id === selectedCategory));
      button.setAttribute('aria-label', `${group.name}: ${group.events.length} ${group.events.length === 1 ? 'event' : 'events'}`);
      const fan = document.createElement('span');
      fan.className = 'desktop-category-fan';
      fan.setAttribute('aria-hidden', 'true');
      const covers = group.events.slice(0, 4);
      const ordered = covers.length ? [...covers.slice(1), covers[0]] : [null];
      ordered.forEach((event, index) => {
        const ticket = document.createElement('span');
        ticket.className = 'desktop-category-ticket';
        const front = index === ordered.length - 1;
        ticket.setAttribute('style', `--x:${front ? 0 : index % 2 ? 30 : -28}%;--r:${front ? -2 : index % 2 ? 11 : -12}deg;--s:${front ? 1 : .91};--period:${Math.max(2, ordered.length) * 1.7}s;--phase:${front ? 0 : -1.7 * (index + 1)}s`);
        const artwork = event && publicArtwork(document, event);
        {
          const mark = document.createElement('img');
          mark.src = '/explore-glass/4us-blue-yellow.png';
          mark.alt = '';
          ticket.append(mark);
          const note = document.createElement('span');
          note.className = 'desktop-category-fallback';
          note.textContent = event?.title ?? 'More soon';
          ticket.append(note);
        }
        if (artwork) ticket.append(artwork);
        fan.append(ticket);
      });
      const label = document.createElement('span');
      label.className = 'desktop-category-label';
      const copy = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = group.name;
      const count = document.createElement('small');
      count.textContent = `${group.events.length} ${group.events.length === 1 ? 'event' : 'events'}`;
      copy.append(name, count);
      const arrow = document.createElement('span');
      arrow.textContent = '↘';
      arrow.setAttribute('aria-hidden', 'true');
      label.append(copy, arrow);
      button.append(fan, label);
      button.addEventListener('click', () => {
        allEventsOpen = false;
        selectedCategory = selectedCategory === group.id ? '' : group.id;
        mode = desktopMode = 'grid';
        render();
        categoryHeading?.focus?.({ preventScroll: true });
        categoryHeading?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth' });
      });
      return button;
    }));
  }

  function render() {
    window.clearTimeout(expirationTimer);
    const now = currentTime();
    const events = currentPublicEvents(snapshot, now);
    if (currentFlyer && !authorized(currentFlyer)) flyerDialog?.close();
    let displayed = events;
    let dateConflict = false;
    if (showDetail) {
      displayed = events.filter((event) => event.id === id);
    } else if (showPocket) {
      displayed = events.filter((event) => saved.has(event.id));
    } else if (controls) {
      syncVenues(document, controls.venue, events);
      if (controls.city) syncVenues(document, controls.city, events, 'city');
      const filter = Object.fromEntries(Object.entries(controls).map(([key, field]) => [key, field.value]));
      dateConflict = Boolean(filter.from && filter.through && filter.from > filter.through);
      displayed = dateConflict ? [] : filterPublicEvents(events, filter);
      displayed = filterQuickDate(displayed, quickDate, now);
      if (savedOnly) displayed = displayed.filter((event) => saved.has(event.id));
    }
    if (desktop?.matches) {
      const filtered = Object.values(controls ?? {}).some((field) => field.value);
      list.setAttribute('data-desktop-gallery', selectedCategory || allEventsOpen || filtered || savedOnly || quickDate !== 'any' || mode !== 'grid' ? 'open' : 'closed');
    }
    renderCategories(displayed);
    if (desktop?.matches && selectedCategory) displayed = desktopCategoryGroups(displayed).find(({ id }) => id === selectedCategory)?.events ?? [];
    const visible = updateDeck(displayed, now);
    if (coverflow) {
      coverflow.update(mode === 'cards' ? cards : [], selectedCardId);
      coverflow.repaintActive();
    }
    const isDeck = hasDeck && isBrowse && mode === 'cards';
    const presentation = showPocket ? 'pocket' : isDeck ? (coverflow ? 'deck-copy' : 'deck') : mode === 'grid' && isBrowse ? 'grid' : 'standard';
    const nextSignature = JSON.stringify([presentation, visible]);
    if (nextSignature !== signature) {
      const target = showDetail ? detail : showPocket ? pocketList : list;
      const actions = hasPocket ? { saved, current: authorized, toggle: toggleSave, share: shareEvent, enlarge: flyerDialog ? enlargeFlyer : undefined } : undefined;
      target.replaceChildren(...visible.map((event) => publicCard(document, event, showDetail, actions, presentation)));
      if (cardAction) {
        const primary = isDeck ? target.querySelector('.public-card-cta') : null;
        cardAction.replaceChildren(...(primary ? [primary] : []));
      }
      if (showDetail) document.title = displayed[0] ? `${displayed[0].title} — 4Us` : EXPLORE_TITLE;
      signature = nextSignature;
    }
    const usable = snapshot && snapshot.validUntil > now;
    if (retryEvents) retryEvents.hidden = Boolean(usable);
    if (resultCount) resultCount.textContent = isBrowse && usable
      ? `${displayed.length} ${savedOnly ? 'saved ' : ''}${displayed.length === 1 ? 'event' : 'events'}` : '';
    let message = '';
    if (!usable) message = 'Events are temporarily unavailable. Please try again shortly.';
    else if (showDetail && !displayed.length) message = 'This event is no longer available.';
    else if (showPocket && !displayed.length) message = saved.size
      ? 'Your saved events are no longer listed on Explore.'
      : 'Save events in Explore to find them here.';
    else if (!events.length) message = 'No approved upcoming events yet. Please check back soon.';
    else if (dateConflict) message = 'Choose an end date on or after the start date.';
    else if (!displayed.length) message = savedOnly ? 'No saved events match these filters.' : 'No events match your filters.';
    const currentStatus = showPocket ? pocketStatus : status;
    if (currentStatus.textContent !== message) currentStatus.textContent = message;
    if (usable) {
      const nextExpiry = Math.min(snapshot.validUntil, ...events.map(eventExpiry));
      expirationTimer = window.setTimeout(render, Math.max(1, nextExpiry - now));
    }
  }

  categoryClear?.addEventListener('click', () => {
    allEventsOpen = Boolean(selectedCategory) || !allEventsOpen;
    selectedCategory = '';
    render();
  });

  async function refresh() {
    if (document.visibilityState === 'hidden' || inFlight) return;
    const request = new AbortController();
    inFlight = request;
    const timeout = window.setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
    try {
      const next = readPublicSnapshot(await loadSupabaseSnapshot(window.fetch.bind(window), request.signal));
      if (next.generatedAt < latestGeneratedAt) invalidFeed();
      snapshot = next;
      latestGeneratedAt = next.generatedAt;
      receivedAt = window.performance.now();
    } catch {
      snapshot = undefined;
    } finally {
      window.clearTimeout(timeout);
      inFlight = undefined;
      render();
    }
  }

  retryEvents?.addEventListener('click', async () => {
    const restoreFocus = document.activeElement === retryEvents;
    retryEvents.disabled = true;
    (showPocket ? pocketStatus : status).textContent = 'Loading upcoming events…';
    await refresh();
    retryEvents.disabled = false;
    if (retryEvents.hidden && restoreFocus && (document.activeElement === retryEvents || document.activeElement === document.body)) document.querySelector('#journey-main')?.focus({ preventScroll: true });
  });

  function resume() {
    if (document.visibilityState === 'hidden') return;
    syncStoredSaves();
    render();
    refresh();
  }

  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resume();
  });
  function resetCardSelection() {
    cardIndex = 0;
    selectedCardId = undefined;
    if (snapshot) render();
  }

  function setQuickDate(value) {
    quickDate = value;
    for (const button of quickButtons) {
      const chosen = button.dataset.quickDate === value;
      button.setAttribute('aria-pressed', String(chosen));
      if (chosen && dateLabel) dateLabel.textContent = button.textContent.trim();
    }
    resetCardSelection();
  }

  function syncStoredSaves() {
    if (!hasPocket) return;
    const updated = readSaved(window);
    if (updated.size === saved.size && [...updated].every((id) => saved.has(id))) return;
    saved = updated;
    signature = '';
  }

  function selectCard(event) {
    selectedCardId = event.id;
    if (coverflowStatus) coverflowStatus.textContent = event.title;
    render();
  }

  function stepCard(distance) {
    if (coverflow) coverflow.step(distance);
    else if (cards.length > 1) selectCard(cards[loopIndex(cardIndex + distance, cards.length)]);
  }

  if (hasDeck && isBrowse) {
    if (coverflowSurface) {
      coverflow = mountCoverflow(coverflowSurface, window, {
        createCover(event) {
          const artwork = publicArtwork(document, event);
          if (artwork) artwork.loading = 'eager';
          const panel = publicArtworkPanel(document, event, artwork, false);
          const actions = { saved, toggle: toggleSave, share: shareEvent, enlarge: flyerDialog ? enlargeFlyer : undefined };
          if (artwork && actions.enlarge) panel.append(artworkEnlarge(document, event, actions));
          if (hasPocket) panel.append(publicArtworkActions(document, event, actions));
          return panel;
        },
        commitSelection: selectCard,
        setBusy(busy) {
          list.inert = busy;
          if (cardAction) cardAction.inert = busy;
        },
        activateCover(panel, event) {
          const button = panel.querySelector('.public-save-action');
          if (button) showSavedState(button, event, saved.has(event.id));
        },
      });
    }
    for (const [control, nextMode] of [[cardMode, 'cards'], [listMode, 'list'], ...(gridMode ? [[gridMode, 'grid']] : [])]) {
      control.addEventListener('click', () => {
        if (nextMode === 'grid' && !desktop?.matches) return;
        mode = nextMode;
        if (desktop?.matches) desktopMode = mode;
        else mobileMode = mode;
        const option = control.closest?.('details');
        if (option) {
          option.open = false;
          option.querySelector('summary')?.focus();
        }
        render();
      });
    }
    previous.addEventListener('click', () => stepCard(-1));
    next.addEventListener('click', () => stepCard(1));
    if (browseModes) browseModes.hidden = false;
    desktop?.addEventListener('change', () => {
      const restoreFocus = !desktop.matches && (categorySection?.contains?.(document.activeElement) || document.activeElement === gridMode);
      mode = desktop.matches ? desktopMode : mobileMode;
      gridMode.hidden = !desktop.matches;
      signature = '';
      render();
      if (restoreFocus) searchToggle?.focus();
    });
  }
  if (hasPocket) {
    window.addEventListener('storage', (event) => {
      if (event.key !== SAVED_KEY && event.key !== null) return;
      syncStoredSaves();
      render();
    });
  }
  if (appearance) {
    let theme = 'dark';
    try {
      if (window.localStorage?.getItem(APPEARANCE_KEY) === 'pearl') theme = 'pearl';
    } catch {
      // Dark is the default if storage is blocked.
    }
    function showAppearance() {
      document.body.setAttribute('data-theme', theme);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0b0b' : '#dcc9ef');
      appearance.setAttribute('aria-label', theme === 'dark' ? 'Use light appearance' : 'Use dark appearance');
      appearance.setAttribute('aria-pressed', String(theme === 'pearl'));
      if (appearanceLabel) appearanceLabel.textContent = theme === 'dark' ? 'Pearl' : 'Dark';
    }
    showAppearance();
    appearance.addEventListener('click', () => {
      theme = theme === 'dark' ? 'pearl' : 'dark';
      showAppearance();
      try { window.localStorage?.setItem(APPEARANCE_KEY, theme); } catch { /* Current page still applies the theme. */ }
    });
    appearance.hidden = false;
  }
  if (controls) {
    document.querySelector('#explore-clear').addEventListener('click', () => {
      Object.values(controls).forEach((field) => { field.value = ''; });
      searchToggle?.setAttribute('data-search-active', 'false');
      selectedCategory = '';
      allEventsOpen = false;
      savedOnly = false;
      savedFilter?.setAttribute('aria-pressed', 'false');
      setQuickDate('any');
    });
    for (const [key, field] of Object.entries(controls)) {
      field.addEventListener('input', key === 'from' || key === 'through'
        ? () => setQuickDate('any') : resetCardSelection);
    }
    for (const button of quickButtons) {
      button.addEventListener('click', () => {
        const value = button.dataset.quickDate;
        if (!QUICK_DATES.has(value)) return;
        if (dateLabel) {
          const menu = button.closest('details');
          menu.open = false;
          menu.querySelector('summary').focus();
        }
        controls.from.value = '';
        controls.through.value = '';
        setQuickDate(value);
      });
    }
    if (quickDates && quickButtons.length) quickDates.hidden = false;
    if (searchForm && searchToggle) {
      const openSearch = (open) => {
        if (desktop?.matches) open = true;
        searchForm.hidden = !open;
        searchToggle.setAttribute('aria-expanded', String(open));
        (open ? controls.query : searchToggle).focus();
      };
      searchToggle.addEventListener('click', () => openSearch(searchForm.hidden));
      if (desktop) {
        const syncResponsiveSearch = () => {
          if (!desktop.matches && searchForm.contains?.(document.activeElement)) searchToggle.focus();
          searchForm.hidden = !desktop.matches;
          searchToggle.setAttribute('aria-expanded', String(desktop.matches));
        };
        syncResponsiveSearch();
        desktop.addEventListener('change', syncResponsiveSearch);
      }
      searchForm.addEventListener('submit', (event) => { event.preventDefault(); openSearch(false); });
      searchForm.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') openSearch(false);
      });
      controls.query.addEventListener('input', () => {
        searchToggle.setAttribute('data-search-active', String(Boolean(controls.query.value.trim())));
      });
    }
    savedFilter?.addEventListener('click', () => {
      savedOnly = !savedOnly;
      savedFilter.setAttribute('aria-pressed', String(savedOnly));
      resetCardSelection();
    });
  }
  flyerDialog?.addEventListener('close', () => {
    ++flyerRequest;
    window.clearTimeout(flyerTimer);
    currentFlyer = undefined;
    document.querySelector('#public-flyer-artwork').replaceChildren();
  });
  const initialStatus = showPocket ? pocketStatus : status;
  initialStatus.textContent = showPocket ? 'Loading saved events…' : 'Loading upcoming events…';
  window.setInterval(refresh, REFRESH_MS);
  refresh();
}

if (typeof document !== 'undefined') mountPublicEvents(document, window);
