/* DAIBILET Media Studio frontend: vanilla JS SPA, no build step. */
const S = {
  view: 'acceptance',
  places: [],
  decisions: {},
  assignments: {},
  progress: null,
  activePlaceId: null,
  activeCandidateId: null,
  bucket: 'all',
  placeFilter: '',
  hideDecided: false,
  density: 'm',
  sources: [],
  job: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 2200);
}

function localPreview(candidate) {
  const safe = String(candidate.id || '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 90);
  return `/previews/${safe}.jpg`;
}

function attachImageFallback(root) {
  for (const img of root.querySelectorAll('img[data-fallback]')) {
    img.addEventListener('error', function onError() {
      if (!img.dataset.tried && img.dataset.fallback) {
        img.dataset.tried = '1';
        img.src = img.dataset.fallback;
      } else {
        img.style.opacity = '0.2';
        img.removeEventListener('error', onError);
      }
    });
  }
}

function licenseText(c) {
  return c.license?.label || c.license_decision || '';
}

function attributionText(place, c) {
  const parts = [`«${c.title || 'без названия'}»`];
  if (c.author) parts.push(c.author);
  parts.push(licenseText(c));
  parts.push(c.landingUrl);
  return `[${place.name}] ${parts.join(' — ')}`;
}

async function copyAttribution(place, c) {
  const text = attributionText(place, c);
  try {
    await navigator.clipboard.writeText(text);
    toast('Атрибуция скопирована');
  } catch {
    window.prompt('Атрибуция:', text);
  }
}

/* Tabs */
const VIEWS = ['acceptance', 'search', 'batch', 'library', 'sources', 'stats', 'settings'];
function switchView(view) {
  S.view = VIEWS.includes(view) ? view : 'acceptance';
  $$('.view').forEach((el) => el.classList.add('hidden'));
  $(`#view-${S.view}`).classList.remove('hidden');
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view));
  if (location.hash !== `#${S.view}`) history.replaceState(null, '', `#${S.view}`);
  if (S.view === 'library') renderLibrary();
  if (S.view === 'sources') renderSources();
  if (S.view === 'stats') renderStats();
  if (S.view === 'settings') renderSettings();
  if (S.view === 'batch') { ensurePdpOptions(); ensureProviderChips('#b_providers'); }
  if (S.view === 'search') ensureProviderChips('#s_providers');
}

$$('#tabs button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

function topProgress() {
  const p = S.progress;
  if (!p) return;
  $('#topProgress').textContent = `PDP ${p.places_complete}/${p.places_total} · кандидаты ${p.accepted + p.rejected + p.held}/${p.candidates_total} (ALLOW+PASS: ${p.candidates_eligible})`;
  const bar = $('#acceptBar');
  if (bar) bar.style.width = `${p.places_total ? Math.round((p.places_complete / p.places_total) * 100) : 0}%`;
}

async function loadPilot() {
  const data = await api('/api/pilot');
  S.places = data.places || [];
  S.decisions = data.decisions || {};
  S.assignments = data.assignments || {};
  S.progress = data.progress;
  if (!S.activePlaceId && S.places.length) {
    S.activePlaceId = S.places.find((p) => p.bucket === 'ready')?.id || S.places[0].id;
  }
  topProgress();
  renderPlaceList();
  renderPlace();
}

/* ------------------------- Приёмка ------------------------- */

const BUCKET_LABEL = { ready: ['READY', 'b-ready'], review_only: ['REVIEW', 'b-review'], none: ['Без фото', 'b-none'] };
const DECISION_CLASS = { ACCEPTED: 'b-ok', REJECTED: 'b-bad', HOLD: 'b-hold' };

function visiblePlaces() {
  const filter = S.placeFilter.trim().toLowerCase();
  return S.places.filter((p) => {
    if (S.bucket !== 'all' && p.bucket !== S.bucket) return false;
    if (filter && !`${p.name} ${p.city}`.toLowerCase().includes(filter)) return false;
    return true;
  });
}

function currentPlace() {
  return S.places.find((p) => p.id === S.activePlaceId) || null;
}

function renderPlaceList() {
  const list = $('#placeList');
  const items = visiblePlaces();
  list.innerHTML =
    items
      .map((p) => {
        const st = S.progress?.per_place?.[p.id];
        const lbl = BUCKET_LABEL[p.bucket] || ['', 'b-none'];
        return `<div class="place-item ${p.id === S.activePlaceId ? 'active' : ''}" data-id="${esc(p.id)}">
          <div class="nm">${esc(p.name)}</div>
          <div class="mt"><span>${esc(p.city)}</span><span>${st ? `${st.decided}/${st.total}` : ''}</span></div>
          <div class="mt"><span class="badge ${lbl[1]}">${lbl[0]}</span></div>
        </div>`;
      })
      .join('') || '<div class="muted">Нет объектов</div>';
  for (const el of list.querySelectorAll('.place-item')) {
    el.addEventListener('click', () => selectPlace(el.dataset.id));
  }
}

function selectPlace(id) {
  S.activePlaceId = id;
  S.activeCandidateId = null;
  renderPlaceList();
  renderPlace();
}

function nextPlace(delta) {
  const items = visiblePlaces();
  const index = items.findIndex((p) => p.id === S.activePlaceId);
  const next = items[index + delta];
  if (next) selectPlace(next.id);
}

function candidateBucketBadge(place) {
  const lbl = BUCKET_LABEL[place.bucket] || ['', 'b-none'];
  return `<span class="badge ${lbl[1]}">${lbl[0]}</span>`;
}

function candidateBadge(c) {
  const decision = S.decisions[c.id]?.qa_decision || '';
  if (decision) return `<span class="badge ${DECISION_CLASS[decision] || 'b-none'}">${decision}</span>`;
  const cls = c.publication_status === 'READY_FOR_QA' ? 'b-ready' : c.publication_status === 'REVIEW' ? 'b-review' : 'b-none';
  return `<span class="badge ${cls}">${esc(c.publication_status)}</span>`;
}

function candidateCard(place, c) {
  const purpose = S.assignments[c.id] || '';
  const preview = localPreview(c);
  const size = c.width && c.height ? `${c.width}x${c.height}` : '?x?';
  const basis = (c.identity_reasons || [])[0] || '';
  const active = c.id === S.activeCandidateId ? 'active' : '';
  return `<figure class="card ${active}" data-cid="${esc(c.id)}">
    <img loading="lazy" src="${esc(preview)}" data-fallback="${esc(c.previewUrl || '')}" alt="">
    <div class="body">
      <div class="title">${esc(c.title || 'без названия')}</div>
      <div class="badges">${candidateBadge(c)}
        <span class="badge b-none">${esc(c.license_decision)}</span>
        <span class="badge b-none">${esc(c.identity_status)} ${esc(c.identity_score)}</span>
        <span class="badge b-none">${esc(c.quality_status)}</span>
        ${c.historical ? '<span class="badge b-hold">историческое</span>' : ''}
        ${purpose ? `<span class="badge b-ok">${purpose}</span>` : ''}
      </div>
      <div class="row">${esc(c.author || 'автор неизвестен')} · ${esc(c.provider || c.source)}</div>
      <div class="row">${esc(licenseText(c))} · ${esc(size)}</div>
      ${basis ? `<div class="row" title="${esc((c.identity_reasons || []).join('; '))}">Основание: ${esc(basis)}</div>` : ''}
    </div>
    <div class="actions">
      <button data-act="accept">Принять (A)</button>
      <button data-act="reject">Отклонить (R)</button>
      <button data-act="hold">Отложить (H)</button>
      <button data-act="hero">Hero (E)</button>
      <button data-act="gallery">Галерея (G)</button>
      <button data-act="zoom">Увеличить</button>
      <button data-act="orig">Оригинал</button>
      <button data-act="src">Источник</button>
      <button data-act="attr">Атрибуция</button>
    </div>
  </figure>`;
}

function renderPlace() {
  const place = currentPlace();
  const card = $('#placeCard');
  const grid = $('#candidateGrid');
  const nav = $('#pdpNav');
  if (!place) {
    card.innerHTML = '<div class="muted">Выберите объект слева</div>';
    grid.innerHTML = '';
    nav.innerHTML = '';
    return;
  }
  const coords =
    Number.isFinite(place.lat) && Number.isFinite(place.lon)
      ? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`
      : 'нет координат';
  card.innerHTML = `<h3>${esc(place.name)} ${candidateBucketBadge(place)}</h3>
    <div class="meta">${esc(place.city)} · ${esc(place.address || 'адрес не указан')} · ${esc(coords)} · ${esc(place.id)}${
      place.wikidata?.qid ? ` · Wikidata ${esc(place.wikidata.qid)}` : ''
    }</div>
    <div class="meta">${esc(place.placeType)}${place.placeSubtype ? `/${esc(place.placeSubtype)}` : ''} · профиль: ${esc(place.profile || '')}</div>
    ${place.description ? `<div class="meta">${esc(place.description)}</div>` : ''}`;

  const hideDecided = $('#hideDecided').checked;
  const candidates = (place.candidates || []).filter(
    (c) => !hideDecided || !S.decisions[c.id]?.qa_decision,
  );
  grid.className = `grid density-${$('#density').value}`;
  grid.innerHTML =
    candidates.map((c) => candidateCard(place, c)).join('') ||
    `<div class="muted">${
      place.candidates?.length
        ? 'Все кандидаты решены'
        : 'Пригодных кандидатов нет — доп. поиск на вкладке «Пакет» (PDP без пригодных фото)'
    }</div>`;
  attachImageFallback(grid);

  const items = visiblePlaces();
  const index = items.findIndex((p) => p.id === place.id);
  nav.innerHTML = `<button id="prevPdp">← Предыдущий</button><span class="muted">${index + 1} / ${items.length}</span><button id="nextPdp" class="primary">Следующий →</button>`;
  $('#prevPdp').addEventListener('click', () => nextPlace(-1));
  $('#nextPdp').addEventListener('click', () => nextPlace(1));
}

/* ------------------------- Действия приёмки ------------------------- */

function openZoom(place, c) {
  const m = $('#modal');
  $('#modal_content').innerHTML = `<img src="${esc(localPreview(c))}" data-fallback="${esc(c.previewUrl || '')}" alt="">
    <div class="kv" style="margin-top:8px">
      <div>Объект</div><div>${esc(place.name)} (${esc(place.city)})</div>
      <div>Название фото</div><div>${esc(c.title || '')}</div>
      <div>Автор</div><div>${esc(c.author || 'неизвестен')}</div>
      <div>Лицензия</div><div>${esc(licenseText(c))} (${esc(c.license_decision)})</div>
      <div>Размер</div><div>${esc(c.width || '?')}x${esc(c.height || '?')}</div>
      <div>Идентичность</div><div>${esc(c.identity_status)} ${esc(c.identity_score)} — ${esc((c.identity_reasons || []).join('; '))}</div>
      <div>ID</div><div>${esc(c.id)}</div>
      <div>Первоисточник</div><div>${esc(c.landingUrl)}</div>
    </div>`;
  attachImageFallback(m);
  m.classList.remove('hidden');
}

function closeModal() {
  $('#modal').classList.add('hidden');
}

async function doAction(act, place, c) {
  if (!c) return;
  if (act === 'zoom') return openZoom(place, c);
  if (act === 'orig') return window.open(c.originalUrl || c.previewUrl, '_blank', 'noopener');
  if (act === 'src') return window.open(c.landingUrl, '_blank', 'noopener');
  if (act === 'attr') return copyAttribution(place, c);
  if (act === 'hero' || act === 'gallery') {
    const purpose = act === 'hero' ? 'hero' : 'gallery';
    const current = S.assignments[c.id] || '';
    const body = { candidateId: c.id, purpose: current === purpose ? '' : purpose };
    const data = await api('/api/assign', { method: 'POST', body });
    S.assignments = data.assignments || {};
    renderPlace();
    toast(`${act === 'hero' ? 'Hero' : 'Галерея'}: ${current === purpose ? 'снято' : 'назначено'}`);
    return;
  }
  const map = { accept: 'ACCEPTED', reject: 'REJECTED', hold: 'HOLD' };
  const decision = map[act];
  if (!decision) return;
  const body = { candidateId: c.id, placeId: place.id, qaDecision: decision, note: '' };
  const data = await api('/api/decision', { method: 'POST', body });
  S.decisions[c.id] = { qa_decision: decision, qa_note: '', updated_at: new Date().toISOString() };
  S.progress = data.progress;
  topProgress();
  renderPlaceList();
  renderPlace();
  const st = S.progress?.per_place?.[place.id];
  if (st && st.decided >= st.total) toast('PDP завершён — «Следующий» (→)');
}

/* ------------------------- События приёмки ------------------------- */

$('#candidateGrid')?.addEventListener('click', async (ev) => {
  const cardEl = ev.target.closest('.card');
  if (cardEl && cardEl.dataset.cid) S.activeCandidateId = cardEl.dataset.cid;
  const btn = ev.target.closest('button[data-act]');
  const place = currentPlace();
  if (!btn || !place) return;
  const c = place.candidates.find((x) => x.id === btn.closest('.card').dataset.cid);
  try {
    await doAction(btn.dataset.act, place, c);
  } catch (error) {
    toast(`Ошибка: ${error.message}`);
  }
});

$('#placeFilter').addEventListener('input', (ev) => {
  S.placeFilter = ev.target.value;
  renderPlaceList();
});
$$('#bucketFilter button').forEach((b) =>
  b.addEventListener('click', () => {
    S.bucket = b.dataset.b;
    $$('#bucketFilter button').forEach((x) => x.classList.toggle('active', x === b));
    renderPlaceList();
    renderPlace();
  }),
);
$('#density').addEventListener('change', (ev) => {
  S.density = ev.target.value;
  renderPlace();
});
$('#hideDecided').addEventListener('change', () => renderPlace());
$('#modal_close').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (ev) => {
  if (ev.target === $('#modal')) closeModal();
});

document.addEventListener('keydown', async (ev) => {
  if (ev.key === 'Escape' && !$('#modal').classList.contains('hidden')) {
    closeModal();
    return;
  }
  const tag = (ev.target.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag)) return;
  if (!$('#modal').classList.contains('hidden')) return;
  if (S.view !== 'acceptance') return;
  const place = currentPlace();
  if (!place) return;
  const c = place.candidates.find((x) => x.id === S.activeCandidateId);
  const key = ev.key.toLowerCase();
  if (key === 'arrowright' || key === 'n') return nextPlace(1);
  if (key === 'arrowleft' || key === 'p') return nextPlace(-1);
  if (!c) return;
  const map = { a: 'accept', r: 'reject', h: 'hold', e: 'hero', g: 'gallery' };
  try {
    if (map[key]) {
      ev.preventDefault();
      await doAction(map[key], place, c);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      openZoom(place, c);
    }
  } catch (error) {
    toast(`Ошибка: ${error.message}`);
  }
});

/* ------------------------- Поиск (V3) ------------------------- */

const SEARCH_PROVIDERS = ['wikidata', 'commons', 'openverse', 'pastvu', 'archive', 'loc', 'panoramax', 'aic', 'cleveland', 'wellcome'];

async function loadSources() {
  try {
    const data = await api('/api/sources');
    S.sources = data.sources || [];
  } catch {
    S.sources = [];
  }
}

function ensureProviderChips(containerSel) {
  const el = $(containerSel);
  if (!el || el.dataset.ready) return;
  el.dataset.ready = '1';
  el.innerHTML = SEARCH_PROVIDERS.map(
    (p) => `<label><input type="checkbox" value="${p}"> ${p}</label>`,
  ).join('');
}

function selectedProviders(sel) {
  return $$(`${sel} input:checked`).map((x) => x.value);
}

function pollJob(jobId, { logEl, statusEl, stopBtn, onDone }) {
  const tick = async () => {
    try {
      const job = await api(`/api/job/${jobId}`);
      if (logEl) logEl.textContent = (job.lines || []).join('\n');
      if (statusEl) statusEl.textContent = `статус: ${job.status}${job.error ? ` (${job.error})` : ''}`;
      if (job.status === 'running') {
        setTimeout(tick, 700);
      } else {
        if (stopBtn) stopBtn.disabled = true;
        if (onDone) onDone(job);
      }
    } catch (error) {
      if (statusEl) statusEl.textContent = `ошибка опроса: ${error.message}`;
    }
  };
  tick();
}

function searchCard(place, c) {
  const decision = S.decisions[c.id]?.qa_decision || '';
  const preview = c.previewUrl || c.directUrl || '';
  const size = c.width && c.height ? `${c.width}x${c.height}` : '?x?';
  const basis = (c.identity_reasons || [])[0] || '';
  return `<figure class="card" data-cid="${esc(c.id)}">
    <img loading="lazy" src="${esc(preview)}" alt="">
    <div class="body">
      <div class="title">${esc(c.title || 'без названия')}</div>
      <div class="badges">
        ${decision ? `<span class="badge ${DECISION_CLASS[decision] || 'b-none'}">${decision}</span>` : ''}
        <span class="badge b-none">${esc(c.license_decision)}</span>
        <span class="badge b-none">${esc(c.identity_status)} ${esc(c.identity_score)}</span>
        <span class="badge b-none">${esc(c.quality_status)}</span>
        ${c.historical ? '<span class="badge b-hold">историческое</span>' : ''}
      </div>
      <div class="row">${esc(c.author || 'автор неизвестен')} · ${esc(c.provider || c.source)}</div>
      <div class="row">${esc(licenseText(c))} · ${esc(size)}</div>
      ${basis ? `<div class="row">Основание: ${esc(basis)}</div>` : ''}
    </div>
    <div class="actions">
      <button data-act="accept">Принять</button>
      <button data-act="reject">Отклонить</button>
      <button data-act="hold">Отложить</button>
      <button data-act="zoom">Увеличить</button>
      <button data-act="orig">Оригинал</button>
      <button data-act="src">Источник</button>
      <button data-act="attr">Атрибуция</button>
    </div>
  </figure>`;
}

const searchCtx = { place: null, candidates: [] };

function renderSearchResults(result, filters) {
  const results = result?.results || [];
  const first = results[0] || {};
  const place = {
    id: first.place?.id || 'search',
    name: first.place?.name || 'Результат поиска',
    city: first.place?.city || '',
    address: first.place?.address || '',
    lat: first.place?.lat ?? null,
    lon: first.place?.lon ?? null,
  };
  let candidates = results.flatMap((r) => r.kept || r.stored || []);
  const keptCount = candidates.length;
  const evaluatedAll = results.flatMap((r) => r.evaluated || []);
  if (!keptCount) candidates = evaluatedAll;
  if (filters.minWidth > 0) candidates = candidates.filter((c) => !c.width || c.width >= filters.minWidth);
  if (filters.license === 'allow') candidates = candidates.filter((c) => c.license_decision === 'ALLOW');
  if (filters.license === 'all_usable') {
    candidates = candidates.filter((c) => ['ALLOW', 'REVIEW'].includes(c.license_decision));
  }
  candidates = candidates.slice(0, filters.limit);
  searchCtx.place = place;
  searchCtx.candidates = candidates;
  $('#s_results').innerHTML =
    candidates.map((c) => searchCard(place, c)).join('') ||
    '<div class="muted">Ничего не найдено (или всё отфильтровано)</div>';
  const summary = result?.summary || {};
  $('#s_status').textContent = `показано: ${candidates.length} (kept ${keptCount}, evaluated ${evaluatedAll.length}); publication: ${JSON.stringify(summary.publication || {})}; license: ${JSON.stringify(summary.license || {})}`;
}

$('#s_run').addEventListener('click', async () => {
  const payload = {
    text: $('#s_text').value,
    name: $('#s_name').value,
    city: $('#s_city').value,
    address: $('#s_address').value,
    lat: $('#s_lat').value,
    lon: $('#s_lon').value,
    aliases: $('#s_aliases').value,
    article: $('#s_article').value,
    profile: $('#s_profile').value,
    providers: selectedProviders('#s_providers'),
  };
  $('#s_log').textContent = 'запуск…';
  $('#s_status').textContent = 'поиск…';
  $('#s_results').innerHTML = '';
  $('#s_stop').disabled = false;
  try {
    const data = await api('/api/search', { method: 'POST', body: payload });
    $('#s_stop').onclick = () => api(`/api/job/${data.jobId}/stop`, { method: 'POST' });
    pollJob(data.jobId, {
      logEl: $('#s_log'),
      statusEl: $('#s_status'),
      stopBtn: $('#s_stop'),
      onDone: (job) => {
        if (job.status === 'done' && job.result) {
          renderSearchResults(job.result, {
            minWidth: Number($('#s_minwidth').value) || 0,
            license: $('#s_license').value,
            limit: Number($('#s_limit').value) || 24,
          });
        } else {
          $('#s_status').textContent = `поиск: ${job.status}${job.error ? ` — ${job.error}` : ''}`;
        }
      },
    });
  } catch (error) {
    $('#s_status').textContent = `ошибка: ${error.message}`;
    $('#s_stop').disabled = true;
  }
});

$('#s_results').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('button[data-act]');
  if (!btn) return;
  const cid = btn.closest('.card').dataset.cid;
  const c = searchCtx.candidates.find((x) => x.id === cid);
  if (!c) return;
  const act = btn.dataset.act;
  try {
    if (['accept', 'reject', 'hold'].includes(act)) {
      const decision = { accept: 'ACCEPTED', reject: 'REJECTED', hold: 'HOLD' }[act];
      const data = await api('/api/decision', {
        method: 'POST',
        body: { candidateId: c.id, placeId: searchCtx.place.id, qaDecision: decision, note: '' },
      });
      S.decisions[c.id] = { qa_decision: decision, qa_note: '', updated_at: new Date().toISOString() };
      S.progress = data.progress;
      topProgress();
      renderSearchResults(
        { results: [{ place: searchCtx.place, kept: searchCtx.candidates }] },
        {
          minWidth: Number($('#s_minwidth').value) || 0,
          license: $('#s_license').value,
          limit: Number($('#s_limit').value) || 24,
        },
      );
    } else {
      await doAction(act, searchCtx.place, c);
    }
  } catch (error) {
    toast(`Ошибка: ${error.message}`);
  }
});

/* ------------------------- Пакетная обработка ------------------------- */

function ensurePdpOptions() {
  const sel = $('#b_pdp');
  if (!sel || sel.dataset.ready) return;
  sel.dataset.ready = '1';
  sel.innerHTML = S.places
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.city)})</option>`)
    .join('');
}

async function uploadBatchFile() {
  const input = $('#b_file');
  const file = input.files?.[0];
  if (!file) return null;
  const content = await file.text();
  const data = await api('/api/upload', { method: 'POST', body: { name: file.name, content } });
  return data.name;
}

async function startBatch(resume) {
  let upload = null;
  const source = $('#b_source').value;
  if (source === 'upload') {
    upload = await uploadBatchFile();
    if (!upload) {
      toast('Выберите файл для загрузки');
      return;
    }
  }
  const payload = {
    source,
    city: $('#b_city').value,
    pdp: $('#b_pdp').value,
    limit: Number($('#b_limit').value) || undefined,
    profile: $('#b_profile').value,
    providers: selectedProviders('#b_providers'),
    resume: Boolean(resume),
    upload,
  };
  $('#b_log').textContent = 'запуск…';
  $('#b_status').textContent = 'пакет…';
  $('#b_stop').disabled = false;
  try {
    const data = await api('/api/batch', { method: 'POST', body: payload });
    $('#b_stop').onclick = () => api(`/api/job/${data.jobId}/stop`, { method: 'POST' });
    pollJob(data.jobId, {
      logEl: $('#b_log'),
      statusEl: $('#b_status'),
      stopBtn: $('#b_stop'),
      onDone: (job) => {
        if (job.status === 'done') {
          $('#b_status').textContent = 'пакет завершён';
          loadPilot();
        }
      },
    });
  } catch (error) {
    $('#b_status').textContent = `ошибка: ${error.message}`;
    $('#b_stop').disabled = true;
  }
}

$('#b_run').addEventListener('click', () => startBatch(false));
$('#b_resume').addEventListener('click', () => startBatch(true));

/* ------------------------- Медиатека ------------------------- */

async function renderLibrary() {
  let rows = [];
  try {
    const data = await api('/api/decisions');
    rows = (data.rows || []).filter((r) => r.qa_decision === 'ACCEPTED');
  } catch (error) {
    $('#lib_list').innerHTML = `<div class="muted">Ошибка: ${esc(error.message)}</div>`;
    return;
  }
  const city = $('#lib_city').value.trim().toLowerCase();
  const license = $('#lib_license').value.trim().toLowerCase();
  const source = $('#lib_source').value.trim().toLowerCase();
  const purpose = $('#lib_purpose').value;
  const filtered = rows.filter((r) => {
    if (city && !String(r.city).toLowerCase().includes(city)) return false;
    if (license && !String(r.license).toLowerCase().includes(license)) return false;
    if (source && !String(r.source).toLowerCase().includes(source)) return false;
    if (purpose && (S.assignments[r.candidate_id] || '') !== purpose) return false;
    return true;
  });
  $('#lib_list').innerHTML =
    filtered
      .map((r) => {
        const safe = String(r.candidate_id).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 90);
        const purposeLabel = S.assignments[r.candidate_id] ? ` · ${esc(S.assignments[r.candidate_id])}` : '';
        return `<div class="lib-item">
          <img src="/previews/${esc(safe)}.jpg" onerror="this.style.opacity='0.15'" alt="">
          <div>
            <div><b>${esc(r.place_name)}</b> · ${esc(r.city)} · ${esc(r.place_id)}</div>
            <div class="muted">${esc(r.title)} — ${esc(r.author || 'автор неизвестен')} · ${esc(r.license)} · ${esc(r.source)}${purposeLabel}</div>
            <div class="muted">${esc(r.candidate_id)} · <a href="${esc(r.landing_url)}" target="_blank" rel="noopener">источник</a></div>
          </div>
        </div>`;
      })
      .join('') || '<div class="muted">Принятых фотографий пока нет</div>';
}

$('#lib_refresh').addEventListener('click', renderLibrary);
for (const id of ['lib_city', 'lib_license', 'lib_source', 'lib_purpose']) {
  $(`#${id}`).addEventListener('change', renderLibrary);
}

/* ------------------------- Источники ------------------------- */

async function renderSources() {
  if (!S.sources.length) await loadSources();
  const filter = $('#src_filter').value.trim().toLowerCase();
  const rows = S.sources.filter(
    (s) =>
      !filter ||
      `${s.id} ${s.name} ${s.type} ${s.automation} ${s.default_decision}`.toLowerCase().includes(filter),
  );
  $('#src_summary').textContent = `${rows.length} из ${S.sources.length}; включено: ${S.sources.filter((s) => s.enabled).length}`;
  $('#src_table').innerHTML = `<tr><th>вкл</th><th>id</th><th>название</th><th>тип</th><th>приор.</th><th>автоматизация</th><th>API</th><th>ключ</th><th>лицензия</th><th>проверка</th></tr>${rows
    .map(
      (s) => `<tr>
      <td><input type="checkbox" data-sid="${esc(s.id)}" ${s.enabled ? 'checked' : ''}></td>
      <td>${esc(s.id)}</td>
      <td><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><div class="muted">${esc(s.notes || '')}</div></td>
      <td>${esc(s.type)}</td>
      <td>${esc(s.priority)}</td>
      <td>${esc(s.automation)}</td>
      <td>${s.api_available ? 'да' : 'нет'}</td>
      <td>${s.key_env ? (s.has_key ? 'есть' : `нет (${esc(s.key_env)})`) : 'не требуется'}</td>
      <td>${esc(s.default_decision)}</td>
      <td>${esc(s.verification)}</td>
    </tr>`,
    )
    .join('')}`;
  for (const box of $('#src_table').querySelectorAll('input[data-sid]')) {
    box.addEventListener('change', async () => {
      const source = S.sources.find((s) => s.id === box.dataset.sid);
      if (source) source.enabled = box.checked;
      const disabledProviders = S.sources.filter((s) => !s.enabled).map((s) => s.id);
      await api('/api/settings', { method: 'POST', body: { disabledProviders } });
      renderSources();
    });
  }
}

$('#src_filter').addEventListener('input', renderSources);

/* ------------------------- Статистика ------------------------- */

function statCard(label, value) {
  return `<div class="stat-card"><b>${esc(value)}</b>${esc(label)}</div>`;
}

function kvTable(obj) {
  const entries = Object.entries(obj || {}).sort((a, b) => {
    const av = typeof a[1] === 'number' ? a[1] : a[1].places;
    const bv = typeof b[1] === 'number' ? b[1] : b[1].places;
    return (bv || 0) - (av || 0);
  });
  return `<table class="table"><tr><th>значение</th><th>кол-во</th></tr>${entries
    .map(([k, v]) =>
      typeof v === 'object'
        ? `<tr><td>${esc(k)}</td><td>PDP ${v.places}, принято ${v.accepted}, отклонено ${v.rejected}, ожидает ${v.pending}</td></tr>`
        : `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`,
    )
    .join('')}</table>`;
}

async function renderStats() {
  const data = await api('/api/stats');
  const p = data.progress;
  $('#stats_body').innerHTML = `
    <div class="stat-cards">
      ${statCard('PDP всего', p.places_total)}
      ${statCard('PDP завершено', p.places_complete)}
      ${statCard('PDP частично', p.places_partial)}
      ${statCard('Кандидатов', p.candidates_total)}
      ${statCard('ALLOW+PASS (пул приёмки)', p.candidates_eligible)}
      ${statCard('Принято', p.accepted)}
      ${statCard('Отклонено', p.rejected)}
      ${statCard('Отложено', p.held)}
      ${statCard('Ожидает', p.pending)}
    </div>
    <h3>По статусам publication</h3>${kvTable(data.byStatus)}
    <h3>По лицензиям</h3>${kvTable(data.byLicense)}
    <h3>По источникам</h3>${kvTable(data.bySource)}
    <h3>По городам</h3>${kvTable(data.byCity)}`;
}

/* ------------------------- Настройки ------------------------- */

async function renderSettings() {
  const status = await api('/api/status');
  $('#settings_body').innerHTML = `
    <div class="kv">
      <div>Версия</div><div>${esc(status.version)}</div>
      <div>Адрес</div><div>http://localhost:${esc(status.port)} (только ${esc(status.host)})</div>
      <div>Пилот</div><div>${status.pilot.loaded ? `${status.pilot.places} PDP, импорт ${esc(status.pilot.imported_at)}` : 'не загружен'}</div>
      <div>Источник пилота</div><div>${esc(status.pilot.source || '—')}</div>
      <div>Данные</div><div>var/media-studio (вне Git)</div>
    </div>
    <h3>Экспорт</h3>
    <div class="actions">
      <a href="/api/export?type=sources-md"><button>SOURCES.md</button></a>
      <a href="/api/export?type=decisions-json"><button>decisions.json</button></a>
      <a href="/api/export?type=decisions-csv"><button>decisions.csv</button></a>
      <a href="/api/export?type=accepted-json"><button>Архив принятых (JSON)</button></a>
      <a href="/api/export?type=qa-pack"><button>Пакет для приёмки (ZIP)</button></a>
    </div>
    <h3>Пилот</h3>
    <div class="actions">
      <button id="reimportPilot">Переимпортировать пилот из QA-папки</button>
      <span class="muted">Повторный поиск и повторное скачивание превью не выполняются.</span>
    </div>
    <h3>Безопасность</h3>
    <div class="muted">Сервер слушает только 127.0.0.1, не выполняет произвольных команд, не обращается к production и не отправляет телеметрию. Решения хранятся в var/media-studio/state.json.</div>`;
  $('#reimportPilot').addEventListener('click', async () => {
    await api('/api/import-pilot', { method: 'POST' });
    await loadPilot();
    toast('Пилот переимпортирован');
    renderSettings();
  });
}

/* ------------------------- Init ------------------------- */

async function init() {
  await loadPilot();
  await loadSources();
  ensureProviderChips('#s_providers');
  ensurePdpOptions();
  const initial = location.hash.replace('#', '');
  switchView(VIEWS.includes(initial) ? initial : 'acceptance');
}

init().catch((error) => {
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="toast">Ошибка запуска: ${esc(error.message)}</div>`,
  );
});








