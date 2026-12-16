// qol.js - quality-of-life add-on for the organizer panel.
// Loads AFTER app.js. Does NOT change the server or the database.
// It only uses the existing endpoint POST /entries/moderate.
// To undo everything: remove the <script src="qol.js"> line (and restore the old index.html).

const qol = {
  modClass: 'all',
  modNom: 'all',
  modStatus: 'pending',
  modLimit: 200,
  selected: new Set(),
  resClass: '__overview__',
  busy: false,
};
const QOL_STEP = 200;
const QOL_PARALLEL = 6;
const byClassName = (a, b) => String(a).localeCompare(String(b), 'lv', { numeric: true });

function qolClasses() {
  return state.classes.map((c) => c.class_name).sort(byClassName);
}
function qolCounts() {
  const m = {};
  for (const e of state.submissions) {
    const c = m[e.className] || (m[e.className] = { pending: 0, valid: 0, rejected: 0 });
    if (c[e.status] !== undefined) c[e.status] += 1;
  }
  return m;
}
function qolFill(select, items, current) {
  select.innerHTML = items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  select.value = items.some((i) => i[0] === current) ? current : items[0][0];
  return select.value;
}
function qolFiltered() {
  return state.submissions.filter((e) =>
    (qol.modClass === 'all' || e.className === qol.modClass) &&
    (qol.modNom === 'all' || e.nominationId === qol.modNom) &&
    (qol.modStatus === 'all' || e.status === qol.modStatus));
}

// ---------- Moderation table (override of app.js renderSubmissions) ----------
function renderSubmissions() {
  const body = els.submissions;
  if (!body || !$('#mod-class')) return;

  qol.modClass = qolFill($('#mod-class'), [['all', 'Visas klases'], ...qolClasses().map((c) => [c, c])], qol.modClass);
  qol.modNom = qolFill($('#mod-nomination'),
    [['all', 'Visas nominācijas'], ...state.nominations.map((n) => [n.id, n.title])], qol.modNom);
  $('#mod-status').value = qol.modStatus;

  const known = new Set(state.submissions.map((e) => e.id));
  for (const id of [...qol.selected]) if (!known.has(id)) qol.selected.delete(id);

  const list = qolFiltered();
  const shown = list.slice(0, qol.modLimit);

  const t = { pending: 0, valid: 0, rejected: 0 };
  for (const e of state.submissions) if (t[e.status] !== undefined) t[e.status] += 1;
  $('#mod-summary').innerHTML =
    `Kopā: <strong>${state.submissions.length}</strong> · Gaida: <strong class="text-warning">${t.pending}</strong> · ` +
    `Apstiprināti: <strong class="text-success">${t.valid}</strong> · Noraidīti: <strong class="text-danger">${t.rejected}</strong>`;

  if (!shown.length) {
    body.innerHTML = '<tr><td colspan="9" class="empty-state">Nav ierakstu ar šādiem filtriem.</td></tr>';
  } else {
    body.innerHTML = shown.map((entry) => `
    <tr>
      <td><input type="checkbox" class="form-check-input qol-sel" data-id="${esc(entry.id)}" ${qol.selected.has(entry.id) ? 'checked' : ''}></td>
      <td>${esc(entry.className)}</td><td>${esc(entry.nominationTitle)}</td><td>${esc(entry.nominee)}</td>
      <td>${esc(entry.voter || '—')}</td><td>${Number(entry.rank)}. izvēle</td><td class="reason-cell">${esc(entry.reason)}</td>
      <td><span class="badge ${statusClass(entry.status)} rounded-pill">${statusText(entry.status)}</span></td>
      <td class="text-end"><div class="action-group justify-content-end">
        ${entry.status !== 'valid' ? `<button class="btn btn-sm btn-success" data-action="moderate" data-status="valid" data-id="${esc(entry.id)}">Apstiprināt</button>` : ''}
        ${entry.status !== 'rejected' ? `<button class="btn btn-sm btn-outline-danger" data-action="moderate" data-status="rejected" data-id="${esc(entry.id)}">Noraidīt</button>` : ''}
        ${entry.status === 'rejected' ? `<button class="btn btn-sm btn-outline-secondary" data-action="moderate" data-status="pending" data-id="${esc(entry.id)}">Atjaunot</button>` : ''}
      </div></td>
    </tr>`).join('');
  }

  const more = $('#mod-more');
  if (list.length > shown.length) {
    more.classList.remove('d-none');
    more.textContent = `Rādīt vēl (${shown.length} no ${list.length})`;
  } else more.classList.add('d-none');

  $('#mod-select-all').checked = shown.length > 0 && shown.every((e) => qol.selected.has(e.id));
  qolUpdateButtons();
}

function qolUpdateButtons() {
  if (!$('#btn-confirm-selected')) return;
  const byId = new Map(state.submissions.map((e) => [e.id, e]));
  const pendAll = state.submissions.filter((e) => e.status === 'pending').length;
  const pendList = qolFiltered().filter((e) => e.status === 'pending').length;
  const pendSel = [...qol.selected].filter((id) => byId.get(id) && byId.get(id).status === 'pending').length;
  const set = (sel, text, n) => { const b = $(sel); b.textContent = text; b.disabled = qol.busy || n === 0; };
  set('#btn-confirm-selected', `Apstiprināt atzīmētos (${pendSel})`, pendSel);
  set('#btn-confirm-filtered', `Apstiprināt visus sarakstā (${pendList})`, pendList);
  set('#btn-confirm-all', `Apstiprināt VISUS gaidošos (${pendAll})`, pendAll);
}

// ---------- Bulk confirm ----------
// Safety rule: bulk confirm ONLY touches entries whose status is "Gaida" (pending).
// Rejected entries are never changed. Nothing is ever deleted.
async function bulkConfirm(pick, label) {
  if (qol.busy) return;
  try { await loadData(); } catch (e) { showMessage(e.message, 'danger'); return; }
  const ids = pick();
  if (!ids.length) { showMessage('Nav ko apstiprināt.', 'info'); return; }
  if (!confirm(`Apstiprināt ${ids.length} ierakstus (${label})?\n\nTiks mainīti tikai ieraksti ar statusu «Gaida». Noraidītie netiks aiztikti.`)) return;

  qol.busy = true;
  qolUpdateButtons();
  const box = $('#mod-progress');
  const bar = box.querySelector('.progress-bar');
  const text = box.querySelector('.qol-progress-text');
  box.classList.remove('d-none');

  const queue = ids.slice();
  const failed = [];
  let done = 0;
  let lastError = '';
  const tick = () => {
    const pct = Math.round((done / ids.length) * 100);
    bar.style.width = pct + '%';
    text.textContent = `Apstiprina… ${done} no ${ids.length}. Neaizver lapu!`;
  };
  tick();
  async function worker() {
    while (queue.length && state.token) {
      const id = queue.shift();
      try {
        await api('/entries/moderate', { method: 'POST', body: { id, status: 'valid' } });
      } catch (error) {
        failed.push(id);
        lastError = error.message;
      }
      done += 1;
      tick();
    }
  }
  await Promise.all(Array.from({ length: Math.min(QOL_PARALLEL, ids.length) }, worker));

  qol.busy = false;
  const ok = ids.length - failed.length - queue.length;
  ids.forEach((id) => { if (!failed.includes(id)) qol.selected.delete(id); });
  box.classList.add('d-none');
  try { await loadData(); } catch (_) { /* ignore */ }
  if (failed.length || queue.length) {
    showMessage(`Apstiprināti ${ok}, neizdevās ${failed.length + queue.length}${lastError ? ` (${lastError})` : ''}. ` +
      'Nospied pogu vēlreiz — pārējie gaidošie ieraksti ir saglabāti un tiks apstiprināti.', 'warning');
  } else {
    showMessage(`Apstiprināti ${ok} ieraksti.`);
  }
}

const qolPending = (list) => list.filter((e) => e.status === 'pending').map((e) => e.id);

// ---------- Results, class by class (override of app.js renderResults) ----------
function qolPlaced(rows) {
  const s = [...rows].sort((a, b) => b.points - a.points || a.nominee.localeCompare(b.nominee, 'lv'));
  return s.map((r) => ({
    ...r,
    place: 1 + s.filter((x) => x.points > r.points).length,
    tie: s.filter((x) => x.points === r.points).length > 1,
  }));
}

function renderResults() {
  const box = document.getElementById('qol-results');
  if (!box) return;
  const classes = qolClasses();
  if (qol.resClass !== '__overview__' && !classes.includes(qol.resClass)) qol.resClass = '__overview__';
  const counts = qolCounts();
  const cur = qol.resClass;

  const tabs = [`<button type="button" class="btn btn-sm ${cur === '__overview__' ? 'btn-primary' : 'btn-outline-primary'}" data-qol-class="__overview__">Pārskats</button>`]
    .concat(classes.map((c) => {
      const p = (counts[c] || {}).pending || 0;
      return `<button type="button" class="btn btn-sm ${cur === c ? 'btn-primary' : 'btn-outline-primary'}" data-qol-class="${esc(c)}">${esc(c)}${p ? ` <span class="badge text-bg-warning">${p}</span>` : ''}</button>`;
    })).join('');

  let html = `<div class="d-flex flex-wrap gap-1 mb-3">${tabs}</div>
    <p class="small text-muted mb-3"><span class="badge text-bg-warning">n</span> = cik ierakstu vēl gaida apstiprināšanu (tie rezultātos netiek ieskaitīti).</p>`;

  if (cur === '__overview__') {
    html += `<div class="table-responsive"><table class="table table-hover align-middle mb-0">
      <thead><tr><th>Klase</th><th>Balsojuši</th><th>Gaida</th><th>Apstiprināti</th><th>Noraidīti</th><th></th></tr></thead><tbody>` +
      (classes.length ? state.classes.slice().sort((a, b) => byClassName(a.class_name, b.class_name)).map((c) => {
        const k = counts[c.class_name] || { pending: 0, valid: 0, rejected: 0 };
        return `<tr><td><strong>${esc(c.class_name)}</strong></td><td>${Number(c.voted_count)} / ${Number(c.student_count)}</td>
          <td>${k.pending ? `<span class="badge text-bg-warning">${k.pending}</span>` : '0'}</td><td>${k.valid}</td><td>${k.rejected}</td>
          <td class="text-end"><button type="button" class="btn btn-sm btn-primary" data-qol-class="${esc(c.class_name)}">Atvērt rezultātus</button></td></tr>`;
      }).join('') : '<tr><td colspan="6" class="empty-state">Nav klašu.</td></tr>') +
      '</tbody></table></div>';
    box.innerHTML = html;
    return;
  }

  const idx = classes.indexOf(cur);
  const prev = classes[idx - 1];
  const next = classes[idx + 1];
  const k = counts[cur] || { pending: 0, valid: 0, rejected: 0 };
  const info = state.classes.find((c) => c.class_name === cur) || {};
  const navBtns = `<div class="d-flex flex-wrap gap-2">
      <button type="button" class="btn btn-sm btn-outline-secondary" data-qol-nav="${prev ? esc(prev) : ''}" ${prev ? '' : 'disabled'}>← ${prev ? esc(prev) : 'Iepriekšējā'}</button>
      <button type="button" class="btn btn-sm btn-outline-secondary" data-qol-nav="__overview__">Pārskats</button>
      <button type="button" class="btn btn-sm btn-outline-secondary" data-qol-nav="${next ? esc(next) : ''}" ${next ? '' : 'disabled'}>${next ? esc(next) : 'Nākamā'} →</button>
    </div>`;

  html += `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
      <div><h3 class="h4 mb-0">Klase ${esc(cur)}</h3>
        <div class="small text-muted">Balsojuši: ${Number(info.voted_count || 0)} / ${Number(info.student_count || 0)} ·
          apstiprināti ${k.valid} · noraidīti ${k.rejected} · gaida ${k.pending}</div></div>
      <div class="d-flex flex-wrap gap-2">
        ${k.pending ? `<button type="button" class="btn btn-sm btn-success" data-qol-confirm-class="${esc(cur)}">Apstiprināt šīs klases gaidošos (${k.pending})</button>` : ''}
        <button type="button" class="btn btn-sm btn-outline-primary" data-qol-export="${esc(cur)}">Eksportēt šo klasi (CSV)</button>
      </div></div>${navBtns}<hr>`;

  const nomFilter = els.filter.value;
  const noms = state.nominations.filter((n) => nomFilter === 'all' || n.id === nomFilter);
  if (!noms.length) html += '<div class="empty-state">Nav nomināciju.</div>';
  for (const n of noms) {
    const rows = qolPlaced(state.results.filter((r) => r.className === cur && r.nominationId === n.id)).filter((r) => r.place <= 3);
    const pend = state.submissions.filter((e) => e.className === cur && e.nominationId === n.id && e.status === 'pending').length;
    html += `<div class="card mb-3"><div class="card-header bg-white d-flex flex-wrap justify-content-between gap-2">
        <strong>${esc(n.title)}</strong>${pend ? `<span class="badge text-bg-warning">${pend} gaida apstiprināšanu</span>` : ''}</div>`;
    if (!rows.length) {
      html += `<div class="card-body text-muted">Vēl nav apstiprinātu balsu.</div></div>`;
      continue;
    }
    html += `<div class="table-responsive"><table class="table align-middle mb-0">
      <thead><tr><th>Vieta</th><th>Skolēns</th><th>Punkti</th><th>1. izv.</th><th>2. izv.</th><th>3. izv.</th></tr></thead><tbody>` +
      rows.map((r) => `<tr><td><strong>${r.place}.</strong></td>
        <td><strong>${esc(r.nominee)}</strong>${r.tie ? ' <span class="badge text-bg-info">neizšķirts</span>' : ''}</td>
        <td>${Number(r.points)}</td><td>${Number(r.first)}</td><td>${Number(r.second)}</td><td>${Number(r.third)}</td></tr>`).join('') +
      '</tbody></table></div>';
    const topIds = new Set(rows.map((r) => r.nomineeId));
    const reasons = state.submissions.filter((e) => e.className === cur && e.nominationId === n.id && e.status === 'valid' && topIds.has(e.nomineeId));
    if (reasons.length) {
      html += `<details class="p-3 border-top"><summary class="small">Rādīt pamatojumus (${reasons.length})</summary><div class="mt-2">` +
        rows.map((r) => {
          const mine = reasons.filter((e) => e.nomineeId === r.nomineeId);
          return `<div class="mb-2"><strong>${esc(r.nominee)}</strong><ul class="small mb-0">` +
            mine.map((e) => `<li>${Number(e.rank)}. izvēle · ${esc(e.voter || '—')}: ${esc(e.reason)}</li>`).join('') + '</ul></div>';
        }).join('') + '</div></details>';
    }
    html += '</div>';
  }
  html += navBtns;
  box.innerHTML = html;
}

function qolExport(cls) {
  const nomFilter = els.filter.value;
  const classes = cls === 'all' ? qolClasses() : [cls];
  const rows = [];
  for (const c of classes) {
    for (const n of state.nominations) {
      if (nomFilter !== 'all' && n.id !== nomFilter) continue;
      const placed = qolPlaced(state.results.filter((r) => r.className === c && r.nominationId === n.id)).filter((r) => r.place <= 3);
      for (const r of placed) rows.push([c, n.title, r.place, r.nominee, r.points, r.first, r.second, r.third, r.tie ? 'jā' : '']);
    }
  }
  if (!rows.length) { showMessage('Nav apstiprinātu rezultātu eksportēšanai.', 'warning'); return; }
  const pending = state.submissions.filter((e) => e.status === 'pending' && classes.includes(e.className) &&
    (nomFilter === 'all' || e.nominationId === nomFilter)).length;
  if (pending && !confirm(`Vēl ir ${pending} ieraksti ar statusu «Gaida» — tie rezultātos NAV ieskaitīti. Eksportēt tāpat?`)) return;
  downloadCsv(cls === 'all' ? 'nominaciju-rezultati.csv' : `nominaciju-rezultati-${cls}.csv`, [
    ['Klase', 'Nominācija', 'Vieta', 'Skolēns', 'Punkti', '1. vieta', '2. vieta', '3. vieta', 'Neizšķirts'],
    ...rows,
  ]);
}

// Export of the raw entries (every choice with its explanation), whatever its status.
function qolExportEntries(list, filename) {
  if (!list.length) { showMessage('Nav ierakstu eksportēšanai.', 'warning'); return; }
  const sorted = [...list].sort((a, b) =>
    byClassName(a.className, b.className) ||
    String(a.nominationTitle).localeCompare(String(b.nominationTitle), 'lv') ||
    String(a.nominee).localeCompare(String(b.nominee), 'lv') ||
    Number(a.rank) - Number(b.rank));
  downloadCsv(filename, [
    ['Klase', 'Nominācija', 'Skolēns', 'Izvēle', 'Pamatojums', 'Statuss', 'Balsoja (konts)'],
    ...sorted.map((e) => [e.className, e.nominationTitle, e.nominee, e.rank, e.reason, statusText(e.status), e.voter || '']),
  ]);
}

function qolGoto(cls, scroll) {
  qol.resClass = cls || '__overview__';
  renderResults();
  if (scroll) document.getElementById('sec-results').scrollIntoView({ behavior: 'smooth' });
}

// ---------- Wiring ----------
function qolInit() {
  if (!$('#mod-class') || !document.getElementById('qol-results')) return; // old index.html: do nothing

  $('#mod-class').addEventListener('change', (e) => { qol.modClass = e.target.value; qol.modLimit = QOL_STEP; renderSubmissions(); });
  $('#mod-nomination').addEventListener('change', (e) => { qol.modNom = e.target.value; qol.modLimit = QOL_STEP; renderSubmissions(); });
  $('#mod-status').addEventListener('change', (e) => { qol.modStatus = e.target.value; qol.modLimit = QOL_STEP; renderSubmissions(); });
  $('#mod-more').addEventListener('click', () => { qol.modLimit += QOL_STEP; renderSubmissions(); });
  $('#mod-select-all').addEventListener('change', (e) => {
    qolFiltered().slice(0, qol.modLimit).forEach((x) => (e.target.checked ? qol.selected.add(x.id) : qol.selected.delete(x.id)));
    renderSubmissions();
  });
  els.submissions.addEventListener('change', (e) => {
    if (!e.target.classList.contains('qol-sel')) return;
    if (e.target.checked) qol.selected.add(e.target.dataset.id); else qol.selected.delete(e.target.dataset.id);
    qolUpdateButtons();
  });

  $('#btn-confirm-selected').addEventListener('click', () =>
    bulkConfirm(() => { const p = new Set(qolPending(state.submissions)); return [...qol.selected].filter((id) => p.has(id)); }, 'atzīmētie'));
  $('#btn-confirm-filtered').addEventListener('click', () =>
    bulkConfirm(() => qolPending(qolFiltered()), 'visi pašreizējā sarakstā'));
  $('#btn-confirm-all').addEventListener('click', () =>
    bulkConfirm(() => qolPending(state.submissions), 'VISI gaidošie visās klasēs'));

  const expAll = $('#btn-export-entries-all');
  if (expAll) expAll.addEventListener('click', () => qolExportEntries(state.submissions, 'visi-ieraksti-ar-pamatojumiem.csv'));
  const expList = $('#btn-export-entries-filtered');
  if (expList) expList.addEventListener('click', () => qolExportEntries(qolFiltered(), 'ieraksti-pasreizejais-saraksts.csv'));

  const res = document.getElementById('qol-results');
  res.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-qol-class]');
    if (tab) { qolGoto(tab.dataset.qolClass, false); return; }
    const nav = e.target.closest('[data-qol-nav]');
    if (nav && nav.dataset.qolNav !== '') { qolGoto(nav.dataset.qolNav, true); return; }
    const conf = e.target.closest('[data-qol-confirm-class]');
    if (conf) {
      const c = conf.dataset.qolConfirmClass;
      bulkConfirm(() => qolPending(state.submissions.filter((x) => x.className === c)), `klase ${c}`);
      return;
    }
    const exp = e.target.closest('[data-qol-export]');
    if (exp) qolExport(exp.dataset.qolExport);
  });

  els.filter.addEventListener('change', renderResults);

  // Header export button -> tie-aware export of all classes (replace the old button to drop its old handler)
  const old = els.exportButton;
  if (old) {
    const fresh = old.cloneNode(true);
    old.replaceWith(fresh);
    fresh.textContent = 'Eksportēt visu (CSV)';
    fresh.addEventListener('click', () => qolExport('all'));
  }

  // If app.js already loaded data before this file ran, redraw with the new views
  if (!els.appView.classList.contains('d-none')) {
    try { renderAll(); } catch (_) { /* ignore */ }
  }
}
qolInit();
