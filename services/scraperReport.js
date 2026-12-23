/**
 * Scraper Report & CSV Exporter
 *
 * Server-side port of RocketReach's Excel-safe UTF-8 BOM CSV writer and
 * standalone OutLaws Gold HTML report (`report.py`) so any saved run in the
 * VPS database can be exported 24/7 even when the Windows RDP is offline.
 */
'use strict';

const CONTACT_FIELDS = [
  'id', 'name', 'title', 'past_title', 'company', 'location',
  'emails', 'phones', 'email_teaser', 'phone_teaser',
  'jobs', 'education', 'skills', 'credentials',
  'profile_url', 'social_links', 'keyword', 'page',
];

function escHtml(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csvCell(value) {
  let text = Array.isArray(value)
    ? value.map(v => String(v == null ? '' : v)).filter(Boolean).join('; ')
    : String(value == null ? '' : value);
  // Prevent Excel formula execution on scraped values starting with =, +, -, @
  if (text && ['=', '+', '-', '@'].includes(text[0])) {
    text = "'" + text;
  }
  if (/[",\r\n]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

function buildCsv(fields, rows) {
  const header = fields.map(f => csvCell(f)).join(',');
  const lines = [header];
  for (const row of (rows || [])) {
    lines.push(fields.map(f => csvCell(row ? row[f] : '')).join(','));
  }
  // UTF-8 BOM so Microsoft Excel opens international names properly
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function buildContactsCsv(contacts) {
  return buildCsv(CONTACT_FIELDS, Array.isArray(contacts) ? contacts : []);
}

function buildCompanyCsv(company) {
  if (!company || typeof company !== 'object') {
    return buildCsv(['name', 'website', 'location', 'employees', 'revenue'], []);
  }
  const flat = {
    name: company.name || '',
    category: company.category || '',
    website: company.website || '',
    location: company.location || '',
    employees: company.employees || '',
    revenue: company.revenue || '',
  };
  if (company.info && typeof company.info === 'object') {
    for (const [k, v] of Object.entries(company.info)) {
      flat[`info: ${k}`] = v;
    }
  }
  flat.departments = Array.isArray(company.departments)
    ? company.departments.map(d => `${d.name || ''} ${d.share || ''}`.trim()).filter(Boolean)
    : [];
  flat.profile_url = company.profile_url || '';
  flat.social_links = Array.isArray(company.social_links) ? company.social_links : [];
  const fields = Object.keys(flat);
  return buildCsv(fields, [flat]);
}

function safeWebLink(url, label) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  return `<a href="${escHtml(u)}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`;
}

function socialLabel(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    if (host.includes('linkedin')) return 'LinkedIn';
    if (host.includes('twitter') || host.includes('x.com')) return 'X';
    if (host.includes('facebook')) return 'Facebook';
    if (host.includes('github')) return 'GitHub';
    if (host.includes('crunchbase')) return 'Crunchbase';
    return host.split('.')[0] || 'Link';
  } catch {
    return 'Link';
  }
}

function buildHtmlReport({ query, contacts = [], company = null, createdAt = null }) {
  const rows = Array.isArray(contacts) ? contacts : [];
  const titleText = (company && company.name) || query || 'RocketReach Report';
  let withEmail = 0;
  let withPhone = 0;

  const rowHtmlList = rows.map((r, idx) => {
    const emails = Array.isArray(r.emails) ? r.emails.filter(Boolean) : [];
    const phones = Array.isArray(r.phones) ? r.phones.filter(Boolean) : [];
    const emailTeasers = Array.isArray(r.email_teaser) ? r.email_teaser.filter(Boolean) : [];
    const phoneTeasers = Array.isArray(r.phone_teaser) ? r.phone_teaser.filter(Boolean) : [];
    if (emails.length) withEmail++;
    if (phones.length) withPhone++;

    const attrs = [];
    if (emails.length) attrs.push('data-email="1"');
    if (phones.length) attrs.push('data-phone="1"');

    const contactLines = [];
    for (const e of emails) contactLines.push(`<a href="mailto:${escHtml(e)}">${escHtml(e)}</a>`);
    for (const p of phones) contactLines.push(`<div>${escHtml(p)}</div>`);
    if (!contactLines.length && (emailTeasers.length || phoneTeasers.length)) {
      contactLines.push(`<div class="dim">Locked: ${escHtml([...emailTeasers, ...phoneTeasers].join(' · '))}</div>`);
    }

    const detailSections = [];
    for (const [key, label] of [['jobs', 'Work History'], ['education', 'Education'], ['skills', 'Skills'], ['credentials', 'Credentials']]) {
      const arr = Array.isArray(r[key]) ? r[key].filter(Boolean) : [];
      if (arr.length) {
        if (key === 'skills') {
          detailSections.push(`<h4>${label}</h4><div class="dim">${escHtml(arr.join(', '))}</div>`);
        } else {
          detailSections.push(`<h4>${label}</h4><ul>${arr.map(item => `<li>${escHtml(item)}</li>`).join('')}</ul>`);
        }
      }
    }
    const detailsHtml = detailSections.length
      ? `<details><summary>Details</summary>${detailSections.join('')}</details>`
      : '';

    const links = [];
    if (r.profile_url) {
      const l = safeWebLink(r.profile_url, 'RocketReach');
      if (l) links.push(l);
    }
    for (const s of (Array.isArray(r.social_links) ? r.social_links : [])) {
      const l = safeWebLink(s, socialLabel(s));
      if (l) links.push(l);
    }

    const displayTitle = r.title || (r.past_title ? `${r.past_title} (Past)` : '');

    return `<tr ${attrs.join(' ')}>
      <td class="num" data-sort="${idx + 1}">${idx + 1}</td>
      <td><div class="name">${escHtml(r.name || '—')}</div>${detailsHtml}</td>
      <td>${escHtml(displayTitle)}</td>
      <td>${escHtml(r.company || '')}</td>
      <td>${escHtml(r.location || '')}</td>
      <td class="info">${contactLines.join('')}</td>
      <td>${links.join(' ')}</td>
    </tr>`;
  });

  let companyHtml = '';
  if (company && typeof company === 'object' && company.name) {
    const basics = [
      ['Category', company.category],
      ['Website', company.website],
      ['Location', company.location],
      ['Employees', company.employees],
      ['Revenue', company.revenue],
    ].filter(([, v]) => v);

    const basicsDl = basics.map(([k, v]) => {
      const rendered = k === 'Website' && /^https?:\/\//i.test(String(v))
        ? safeWebLink(v, v)
        : (k === 'Website' && v ? safeWebLink('https://' + String(v).replace(/^\/+/, ''), v) : escHtml(v));
      return `<dt>${escHtml(k)}</dt><dd>${rendered}</dd>`;
    }).join('');

    const infoEntries = company.info && typeof company.info === 'object'
      ? Object.entries(company.info).filter(([, v]) => v)
      : [];
    const extraDl = infoEntries.length
      ? `<details><summary>Full Company Dossier (${infoEntries.length} fields)</summary><dl>${infoEntries.map(([k, v]) => `<dt>${escHtml(k)}</dt><dd>${escHtml(v)}</dd>`).join('')}</dl></details>`
      : '';

    const depts = Array.isArray(company.departments) ? company.departments : [];
    const deptBars = depts.length
      ? `<div style="margin-top:14px;">${depts.map(d => {
          const pct = Math.max(1, Math.min(100, parseFloat(String(d.share || '0').replace(/[^0-9.]/g, '')) || 2));
          return `<div class="bar"><span>${escHtml(d.name || '')}</span><i style="width:${pct}%"></i><b>${escHtml(d.share || '')}</b></div>`;
        }).join('')}</div>`
      : '';

    companyHtml = `<section class="company">
      <h2>Company Overview — ${escHtml(company.name)}</h2>
      <dl>${basicsDl}</dl>
      ${deptBars}
      ${extraDl}
    </section>
    <h2 class="people">Employees &amp; Contacts (${rows.length})</h2>`;
  }

  const whenStr = createdAt ? new Date(createdAt).toUTCString() : new Date().toUTCString();
  const summary = `${rows.length} contacts · ${withEmail} with email · ${withPhone} with phone · ${whenStr}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(titleText)} — OutLaws RocketReach</title>
<style>
:root { --gold:#f2b705; --bg:#0d0d0d; --panel:#161616; --line:#2b2b2b; --text:#eee; --dim:#9a9a9a; --green:#4ade80; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.45 "Segoe UI",system-ui,sans-serif; }
main { max-width:1280px; margin:0 auto; padding:28px 20px 60px; }
header { border-top:2px solid var(--gold); border-bottom:2px solid var(--gold); padding:16px 0; }
.brand { font-family:Consolas,monospace; color:var(--dim); }
.brand b { color:#fff; letter-spacing:.06em; margin:0 8px; }
.brand i { color:var(--gold); font-style:normal; font-weight:700; }
h1 { margin:8px 0 2px; font-size:28px; overflow-wrap:anywhere; }
.when { color:var(--dim); }
.tools { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin:20px 0 14px; }
#find { flex:1 1 260px; padding:10px 14px; border:1px solid var(--line); border-radius:8px; background:var(--panel); color:var(--text); font:inherit; }
button { font:inherit; cursor:pointer; color:inherit; background:none; border:0; }
.chip { padding:9px 14px; border:1px solid var(--line); border-radius:8px; background:var(--panel); }
.chip[aria-pressed=true] { background:var(--gold); border-color:var(--gold); color:#111; font-weight:600; }
:focus-visible { outline:2px solid var(--gold); outline-offset:2px; }
#shown { color:var(--dim); margin-left:auto; }
table { width:100%; border-collapse:collapse; background:var(--panel); }
th { position:sticky; top:0; background:#1f1f1f; text-align:left; border-bottom:1px solid var(--gold); padding:0; }
th button, th span { display:block; width:100%; padding:11px 12px; text-align:left; font-size:13px; font-weight:600; color:var(--dim); }
th button:hover { color:var(--gold); }
th[aria-sort=ascending] button::after { content:" \\2191"; color:var(--gold); }
th[aria-sort=descending] button::after { content:" \\2193"; color:var(--gold); }
td { padding:12px; border-bottom:1px solid var(--line); vertical-align:top; overflow-wrap:break-word; }
tbody tr:hover { background:#1c1c1c; }
.num { color:var(--gold); font-family:Consolas,monospace; }
.name { font-weight:600; }
.dim { color:var(--dim); }
a { color:var(--gold); }
td a { display:inline-block; margin-right:10px; white-space:nowrap; }
.info a, .info div { display:block; margin:0; }
.info a { color:var(--green); }
details { margin-top:6px; font-weight:400; }
summary { cursor:pointer; color:var(--gold); font-size:13px; }
details h4 { margin:10px 0 2px; font-size:12px; color:var(--dim); }
details ul { margin:0; padding-left:18px; }
.company { margin:20px 0 28px; }
.company dl { display:grid; grid-template-columns:130px minmax(0,1fr); gap:8px 16px; margin:0; }
.company dt { color:var(--dim); }
.company dd { margin:0; overflow-wrap:anywhere; }
.company h2, h2.people { font-size:18px; margin:26px 0 10px; }
.bar { display:grid; grid-template-columns:180px minmax(0,1fr) 48px; gap:12px; align-items:center; margin:6px 0; max-width:640px; }
.bar i { display:block; height:10px; background:var(--gold); min-width:2px; }
.bar b { font-weight:400; text-align:right; }
.company details { margin-top:14px; }
.company summary { font-size:15px; padding:4px 0; }
.company details dl { margin-top:10px; }
#none { padding:40px; text-align:center; color:var(--dim); background:var(--panel); }
</style>
</head>
<body>
<main>
<header>
  <div class="brand"><i>$</i> <b>OUTLAWS</b> &middot; RocketReach</div>
  <h1>${escHtml(titleText)}</h1>
  <div class="when">${escHtml(summary)}</div>
</header>
${companyHtml}
<div class="tools">
  <input id="find" type="search" placeholder="Filter by name, title, company, place..." aria-label="Filter contacts">
  <button class="chip" data-need="email" aria-pressed="false">Has email (${withEmail})</button>
  <button class="chip" data-need="phone" aria-pressed="false">Has phone (${withPhone})</button>
  <span id="shown" aria-live="polite"></span>
</div>
<table id="people">
<thead><tr>
  <th><button>#</button></th><th><button>Name</button></th><th><button>Title</button></th>
  <th><button>Company</button></th><th><button>Location</button></th>
  <th><span>Email / phone</span></th><th><span>Links</span></th>
</tr></thead>
<tbody>
${rowHtmlList.join('\n')}
</tbody>
</table>
<div id="none" hidden>No contacts match this filter.</div>
</main>
<script>
const body = document.querySelector('#people tbody'), rows = [...body.rows];
const find = document.getElementById('find'), chips = [...document.querySelectorAll('.chip')];
function update() {
  const words = find.value.toLowerCase().split(/\\s+/).filter(Boolean);
  const need = chips.filter(c => c.getAttribute('aria-pressed') === 'true').map(c => c.dataset.need);
  let count = 0;
  for (const r of rows) {
    const text = r.textContent.toLowerCase();
    const ok = words.every(w => text.includes(w)) && need.every(n => n in r.dataset);
    r.hidden = !ok; r.style.display = ok ? '' : 'none'; count += ok;
  }
  document.getElementById('shown').textContent = count + ' of ' + rows.length + ' shown';
  document.getElementById('none').hidden = count > 0;
}
find.addEventListener('input', update);
chips.forEach(c => c.addEventListener('click', () => {
  c.setAttribute('aria-pressed', c.getAttribute('aria-pressed') !== 'true'); update();
}));
document.querySelectorAll('th').forEach((th, i) => th.querySelector('button')?.addEventListener('click', () => {
  const up = th.getAttribute('aria-sort') !== 'ascending';
  document.querySelectorAll('th').forEach(t => t.removeAttribute('aria-sort'));
  th.setAttribute('aria-sort', up ? 'ascending' : 'descending');
  const key = r => (r.cells[i].dataset.sort ?? r.cells[i].textContent).trim();
  rows.sort((a, b) => {
    const x = key(a), y = key(b);
    if (!x || !y) return !x - !y;
    return x.localeCompare(y, undefined, {numeric: true, sensitivity: 'base'}) * (up ? 1 : -1);
  });
  body.append(...rows);
}));
update();
</script>
</body>
</html>`;
}

module.exports = {
  CONTACT_FIELDS,
  buildContactsCsv,
  buildCompanyCsv,
  buildHtmlReport,
};
