// Builds the Explore site into _site/: copies the static files, then writes one page per upcoming event
// (real titles and share previews), sitemap.xml and robots.txt. Runs in GitHub Actions every 30 minutes.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { feedRow } from '../explore-glass/customer-journey.js';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = `${ROOT}_site`;
const ORIGIN = 'https://explore.4us.co';
const SUPABASE_URL = 'https://gcjzdqdzbodxauoafsib.supabase.co';
const SUPABASE_KEY = 'sb_publishable_3urRBcADosXQdIuSAPKAFg_GvT22ErM'; // public, read-only
const FIELDS = 'id,title,venue,address,starts_at,ends_at,image_url,external_link,free,kind,description';
const STATIC = ['index.html', '404.html', 'pocket', 'host', 'explore-glass', 'favicon.ico', 'favicon-32.png',
  'apple-touch-icon.png', 'og-card.jpg', 'logo.svg', 'CNAME', '.nojekyll'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const ACTION = { ticketed: 'Get tickets', rsvp: 'RSVP', free_entry: 'Free entry, just pull up' };

async function events() {
  const now = new Date().toISOString();
  const rows = [];
  for (let offset = 0; offset < 1000; offset += 200) {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/events?select=${FIELDS}&status=eq.published&visibility=eq.public&ends_at=gt.${now}&order=starts_at.asc,id.asc&offset=${offset}&limit=200`,
      { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
    if (!response.ok) throw new Error(`Supabase ${response.status}`);
    const page = await response.json();
    rows.push(...page);
    if (page.length < 200) break;
  }
  return rows.filter((e) => e.title && e.starts_at).map(feedRow);
}

function head(page, { title, description, url, image, imageAlt }) {
  const block = `  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(image)}">
  <meta property="og:image:alt" content="${esc(imageAlt)}">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(image)}">
`;
  return page
    .replace(/\s*<(?:title>.*?<\/title>|meta (?:name="(?:description|twitter:(?:title|description|image))"|property="og:(?:type|title|description|url|image|image:alt)")[^>]*>|link rel="canonical"[^>]*>)/gs, '')
    .replace(/(<meta name="viewport"[^>]*>\n)/, `$1${block}`);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const item of STATIC) await cp(`${ROOT}${item}`, `${OUT}/${item}`, { recursive: true }).catch(() => {});

const template = await readFile(`${ROOT}index.html`, 'utf8');
const list = await events();
for (const e of list) {
  const when = DATE.format(new Date(e.startAt));
  const where = [e.venue, e.city].filter(Boolean).join(', ');
  const description = [`${when}${where ? ` at ${where}` : ''}.`, ACTION[e.admissionStatus] ? `${ACTION[e.admissionStatus]} on 4Us.` : '']
    .filter(Boolean).join(' ').slice(0, 200);
  const url = `${ORIGIN}/events/${e.id}/`;
  await mkdir(`${OUT}/events/${e.id}`, { recursive: true });
  await writeFile(`${OUT}/events/${e.id}/index.html`, head(template, {
    title: `${e.title} — 4Us`, description, url,
    image: e.artwork?.url || `${ORIGIN}/og-card.jpg`, imageAlt: e.artwork?.alt || '4Us',
  }));
}

const today = new Date().toISOString().slice(0, 10);
const urls = ['/', '/pocket/', '/host/', '/host/start/', ...list.map((e) => `/events/${e.id}/`)];
await writeFile(`${OUT}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${ORIGIN}${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`);
await writeFile(`${OUT}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);
console.log(`Built ${list.length} event pages`);
