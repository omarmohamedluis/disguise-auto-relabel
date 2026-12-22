import { moduleLabel, templateFields, desiredName } from './template.js';
import { SETTINGS_KEY, readSettings, profileFor, typeId, layerTypes, fieldPlan } from './layer-types.js';
import { createTemplatePanel, esc } from './template-panel.js';
import { connectDesigner } from './designer.js';
import { LiveUpdate } from './live-update.js';
import { createLogger, onOff, quote } from './log.js';

const director = new URLSearchParams(location.search).get('director') || location.host || 'localhost';

const $ = id => document.getElementById(id);
const el = {
  version: $('version'),
  connection: $('connection'),
  message: $('message'),
  retry: $('retry'),
  enabled: $('enabled'),
  dotPy: $('dot-py'),
  dotWs: $('dot-ws'),
  track: $('track'),
  jump: $('jump'),
  follow: $('follow'),
  trackinfo: $('trackinfo'),
  develop: $('develop'),
  batchActions: $('batchActions'),
  applyType: $('applyType'),
  applyAll: $('applyAll'),
  rows: $('rows'),
  log: $('log'),
};

const log = createLogger(el.log);
const layerRef = layer => quote(layer.name) + ' [' + layer.uid + ']';

// ---------------------------------------------------------------- settings
const settings = readSettings(
  key => localStorage.getItem(key),
  () => log('Could not read saved settings. Trying earlier settings or defaults.', 'warn')
);
const panel = createTemplatePanel(settings, onTemplateChanged, render, log);
const edits = new Map();
let trackTypes = new Map();
let allTypes = null;
let fieldRefresh = null;

let ignoredKey;
let ignored = new Set();

function loadIgnored() {
  const key = 'autoRelabel.ignored.v1:' + director + ':' + designer.projectPath;
  if (ignoredKey === key) return;
  ignoredKey = key;
  ignored = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) ignored = new Set(saved);
  } catch {
    log('Could not load ignored layers for this project.', 'warn');
  }
}

function saveLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    log('Local storage unavailable. Changes will last for this session only.', 'warn');
  }
}

function toggleAuto() {
  settings.enabled = el.enabled.checked;
  log('Auto-rename ' + onOff(settings.enabled));
  if (!settings.enabled) {
    for (const edit of edits.values()) edit.followers.clear();
    for (const layer of layers.values()) {
      cancelAuto(layer);
      if (layer.pending) layer.pending.follow = false;
    }
  }
  saveLocal(SETTINGS_KEY, settings);
  render();
}

function nameFor(layer) {
  return desiredName(layer, profileFor(settings, trackTypes.get(typeId(layer))));
}

function refreshPanel() {
  let ignoredCount = 0;
  for (const uid of layers.keys()) {
    if (ignored.has(uid)) ignoredCount++;
  }
  panel.refresh(trackTypes, el.develop.checked ? allTypes || [] : [], ignoredCount);
  return ignoredCount;
}

async function toggleDevelop() {
  const session = designer;
  if (el.develop.checked && !allTypes && session) {
    el.develop.disabled = true;
    try {
      const result = await session.layerTypes();
      if (session !== designer) return;
      if (!result.types?.length) throw new Error('No layer types returned.');
      allTypes = result.types;
    } catch (error) {
      if (session !== designer) return;
      el.develop.checked = false;
      log('Could not load layer types. ' + error.message, 'err');
      return;
    } finally {
      if (session === designer) el.develop.disabled = false;
    }
  }
  log(el.develop.checked ? 'Develop on (' + allTypes.length + ' Designer types)' : 'Develop off');
  refreshPanel();
  render();
}

// ---------------------------------------------------------------- state
const layers = new Map();
let track = { uid: '', name: '' };
let designer = null;
let live = null;
let retryTimer = null;
let rescanTimer = null;
let followTimer = null;
let guiUid = '';
let guiLive = false;
let trackRequest = 0;
let scanRequest = 0;
let applying = false;

function setDot(d, cls) {
  d.className = 'dot' + (cls ? ' ' + cls : '');
}

// ---------------------------------------------------------------- renaming
function setIgnored(layer, protect) {
  if (protect) {
    cancelAuto(layer);
    edits.get(typeId(layer))?.followers.delete(layer);
    // Cancel a scheduled Python retry if Live Update hasn't confirmed Rename.
    if (layer.pending?.retryTimer != null) {
      clearTimeout(layer.pending.retryTimer);
      layer.pending = null;
    }
    ignored.add(layer.uid);
  } else {
    ignored.delete(layer.uid);
  }
  log((protect ? 'Ignore ' : 'Unignore ') + layerRef(layer) + ' on ' + quote(track.name));
  saveLocal(ignoredKey, [...ignored]);
  refreshPanel();
  render();
}

function stateOf(layer, want) {
  if (ignored.has(layer.uid)) return { cls: 'ignored', text: 'ignored' };
  const templateEdit = edits.get(typeId(layer));
  if (layer.pending || layer.evalTimer) return { cls: 'warn', text: 'renaming...' };
  if (want && want === layer.name) return { cls: 'ok', text: 'up to date' };
  if (want && templateEdit?.timer && templateEdit.followers.has(layer)) {
    return { cls: 'warn', text: 'renaming...' };
  }
  return { cls: 'warn', text: 'pending update', canRename: !!want };
}

function cancelAuto(layer) {
  clearTimeout(layer.evalTimer);
  layer.evalTimer = null;
  layer.followUp = false;
}

// Capture eligibility BEFORE changing the input. During a drag, subsequent
// values belong to the same change until the latest name has been written.
function canFollow(layer) {
  const templateEdit = edits.get(typeId(layer));
  if (!settings.enabled || ignored.has(layer.uid) || (templateEdit && !templateEdit.ready)) return false;
  if (layer.pending) return layer.pending.follow;
  if (layer.evalTimer) return true;
  return !!layer.name && layer.name === nameFor(layer);
}

function scheduleAuto(layer, delay) {
  cancelAuto(layer);
  if (ignored.has(layer.uid)) return;
  const want = nameFor(layer);
  if (layer.pending) {
    layer.followUp = !!want && want !== layer.pending.name;
    return;
  }
  if (!want || want === layer.name) return;
  layer.evalTimer = setTimeout(() => {
    layer.evalTimer = null;
    if (settings.enabled && layers.get(layer.uid) === layer) rename(layer, true);
  }, delay);
}

function prepareRename(layer, source, batch) {
  if (!layer || layers.get(layer.uid) !== layer) return;
  const protectedName = ignored.has(layer.uid);
  if (protectedName || layer.pending) {
    if (batch) batch.counts[protectedName ? 'ignored' : 'pending']++;
    return;
  }
  cancelAuto(layer);
  const name = nameFor(layer);
  if (!name || name === layer.name) {
    if (batch) batch.counts[name ? 'up to date' : 'no value']++;
    return;
  }
  layer.pending = { uid: layer.uid, expected: layer.name, name, source, batch, follow: settings.enabled };
  return layer.pending;
}

function rename(layer, automatic = false) {
  if (!track.uid || track.uid !== el.track.value) {
    log('Rename cancelled · Track changed', 'warn');
    return;
  }
  const job = prepareRename(layer, automatic ? 'Auto-rename' : 'Rename');
  if (!job) return;
  log(job.source + ' requested for ' + layerRef(layer) + ' -> ' + quote(job.name), 'debug');
  render();
  // Automatic writes need Python's check against a last-second manual edit
  // or GUI track switch. Live Update is still used for explicit Rename.
  if (automatic || !live?.rename(job.uid, job.name)) {
    renameChunk([job]);
    return;
  }
  job.retryTimer = setTimeout(() => {
    job.retryTimer = null;
    if (layers.get(job.uid)?.pending !== job) return;
    log('Live Update did not confirm Rename for ' + layerRef(layer) + ' · Retrying via Python', 'warn');
    renameChunk([job]);
  }, 1500);
}

async function renameChunk(jobs) {
  const target = track;
  let results;
  try {
    const items = jobs.map(job => [job.uid, job.expected, job.name]);
    const response = await designer.rename(target.uid, items, el.follow.checked);
    results = new Map(response.results.map(result => [result.uid, result]));
  } catch (error) {
    if (target !== track) return false;
    log(jobs[0].source + ' failed on ' + quote(target.name) + ' · ' + error.message, 'err');
  }
  if (target !== track) return false;
  for (const job of jobs) {
    const layer = layers.get(job.uid);
    // A Live Update confirmation or a manual edit may have arrived first.
    if (layer?.pending !== job) continue;
    const result = results?.get(job.uid);
    if (result?.ok) acceptName(layer, result.name, 'Python');
    else {
      clearTimeout(job.retryTimer);
      cancelAuto(layer);
      layer.pending = null;
      if (result?.name != null) layer.name = result.name;
      if (results) log(job.source + ' failed for ' + layerRef(layer) + ' · ' +
        (result?.error || 'Name was not confirmed'), 'err');
    }
  }
  render();
  return !!results;
}

function acceptName(layer, name, via) {
  if (name === layer.name) return false;
  const job = layer.pending;
  const confirmed = job?.name === name;
  if (confirmed && job.batch) job.batch.counts.renamed++;
  if (!confirmed) edits.get(typeId(layer))?.followers.delete(layer);
  const followUp = confirmed && layer.followUp && settings.enabled;
  clearTimeout(layer.pending?.retryTimer);
  cancelAuto(layer);
  layer.pending = null;
  const source = confirmed ? job.source : 'External rename';
  log(source + ' · ' + layerRef(layer) + ' -> ' + quote(name) + ' (' + via + ')',
    confirmed && job.batch?.large ? 'debug' : 'info');
  layer.name = name;
  if (followUp) scheduleAuto(layer, 250);
  return true;
}

async function renameRows(rows, source, edit = null) {
  const target = track;
  const counts = { renamed: 0, ignored: 0, 'up to date': 0, 'no value': 0, pending: 0 };
  const batch = { counts, large: rows.length > 5 };
  let submitted = 0;
  for (let i = 0; i < rows.length; i += 15) {
    if (target !== track || el.track.value !== target.uid) break;
    if (edit && (edits.get(edit.type) !== edit || !settings.enabled)) break;
    const chunk = [];
    for (const layer of rows.slice(i, i + 15)) {
      if (edit && !edit.followers.has(layer)) continue;
      if (edit && layer.pending) scheduleAuto(layer, 250);
      const job = prepareRename(layer, source, batch);
      if (job) chunk.push(job);
    }
    if (!chunk.length) continue;
    render();
    submitted += chunk.length;
    if (!(await renameChunk(chunk))) break;
  }
  counts.unconfirmed = submitted - counts.renamed;
  counts['not processed'] = rows.length - Object.values(counts).reduce((a, b) => a + b, 0);
  const summary = Object.entries(counts).filter(([key, n]) => key === 'renamed' || n)
    .map(([key, n]) => n + ' ' + key).join(', ');
  const incomplete = counts.unconfirmed || counts['not processed'];
  log(source + ' on ' + quote(target.name) + ' · ' + summary, incomplete ? 'warn' : 'ok');
}

function updateBatchButtons() {
  el.batchActions.hidden = panel.showingIgnored;
  const disabled = applying || !track.uid || panel.showingIgnored;
  el.applyAll.disabled = disabled;
  el.applyType.disabled = disabled || !panel.selected;
}

async function relabel(type = null) {
  if (applying || panel.showingIgnored || !track.uid || track.uid !== el.track.value) return;
  const source = type === null ? 'Relabel all' : 'Relabel type (' + panel.label + ')';
  log(source + ' requested on ' + quote(track.name), 'debug');
  cancelTemplateEdits(type);
  const target = track;
  applying = true;
  updateBatchButtons();
  try {
    // Capture the scope at click time, but include layers added since the last update.
    if (!(await rescan({ quiet: true })) || target !== track) {
      log(source + ' cancelled · ' + (target !== track ? 'Track changed' : 'Could not refresh layers'), 'warn');
      return;
    }
    const rows = [...layers.values()].filter(layer => type === null || typeId(layer) === type);
    await renameRows(rows, source);
  } finally {
    applying = false;
    updateBatchButtons();
  }
}

// ---------------------------------------------------------------- Live Update
function watchTrack() {
  if (!track.uid) return;
  live.watchTrack(track.uid);
  for (const layer of layers.values()) live.watchLayer(layer, layer.watchedFields);
}

function onValue(uid, prop, value) {
  if (prop === 'guiTrack') {
    guiLive = true;
    return onGuiTrack(value);
  }
  if (uid !== track.uid) return onLayerValue(uid, prop, value);
  if (prop === 'description') {
    const next = String(value || '');
    if (next === track.name) return;
    log('Track renamed ' + quote(track.name) + ' -> ' + quote(next));
    track.name = next;
    const selected = el.track.selectedOptions?.[0];
    if (selected?.value === uid) selected.text = track.name;
  } else if (prop === 'layers') {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => rescan(), 600);
  }
}

function onLayerValue(uid, prop, value) {
  const L = layers.get(uid);
  if (!L) return;
  const first = !L.seen[prop];
  L.seen[prop] = true;
  if (prop === 'name') {
    if (acceptName(L, String(value ?? ''), 'Live Update')) render();
    return;
  }
  const follow = !first && canFollow(L);
  let label, old, changed;
  if (prop === 'video' || prop === 'mapping') {
    const val = value == null ? '' : String(value);
    old = L[prop];
    changed = val !== old;
    L[prop] = val;
    label = prop === 'video' ? 'Video' : 'Mapping';
  } else {
    const name = prop.slice(2);
    const info = L.fields[name];
    if (!info?.readable) return;
    const val = value === '' ? null : value;
    old = info.value;
    changed = JSON.stringify(val) !== JSON.stringify(old);
    info.value = val;
    label = 'Field ' + name;
  }
  if (!changed) return;
  if (follow) scheduleAuto(L, prop.startsWith('f:') ? 800 : 250);
  render();
  if (first) return;
  const reason = ignored.has(uid) ? 'ignored' : !settings.enabled ? 'Auto-rename off'
    : !follow ? 'Auto-rename skipped' : '';
  const context = label + ' on ' + layerRef(L) + (reason ? ' (' + reason + ')' : '');
  if (prop.startsWith('f:')) {
    // A field may contain arbitrary text or a command. Only log numeric and boolean values.
    const detail = ['number', 'boolean'].includes(typeof value) ? ' = ' + value : ' changed';
    log.later('field:' + uid + ':' + prop, context + detail);
  } else {
    log(context + ' · ' + quote(old) + ' -> ' + quote(value));
  }
}

// ---------------------------------------------------------------- track / snapshot
function clearLayer(layer) {
  edits.get(typeId(layer))?.followers.delete(layer);
  cancelAuto(layer);
  clearTimeout(layer.pending?.retryTimer);
  live?.unsubscribe(layer.uid);
  layers.delete(layer.uid);
}

function clearTrack() {
  ++scanRequest;
  clearTimeout(rescanTimer);
  cancelTemplateEdits();
  for (const layer of layers.values()) clearLayer(layer);
  if (track.uid) live?.unsubscribe(track.uid);
  track = { uid: '', name: '' };
  trackTypes = new Map();
  refreshPanel();
  updateBatchButtons();
  el.trackinfo.textContent = '';
  el.rows.replaceChildren();
}

// A GUI change retires the previous track immediately, before the next
// asynchronous track list or snapshot can arrive.
function onGuiTrack(value) {
  clearTimeout(followTimer);
  const uid = (value?.uid || '').toLowerCase().replace(/^0x0+(?=[0-9a-f])/, '0x');
  if (uid === guiUid && track.uid) return;
  guiUid = uid;
  if (!el.follow.checked) log('Designer switched track. Still pinned to ' + quote(track.name), 'debug');
  if (el.follow.checked && track.uid !== uid) clearTrack();
  refreshTracks();
}

// Fall back when there is no GUI subscription, or a newly created GUI
// track has not appeared in the resource list yet.
function pollGui() {
  clearTimeout(followTimer);
  followTimer = setTimeout(async () => {
    const session = designer;
    if (el.follow.checked) await refreshTracks();
    if (session === designer && !guiLive) pollGui();
  }, 2000);
}

async function refreshTracks({ initial = false, force = false, menu = '' } = {}) {
  const session = designer;
  if (!session) return;
  const request = ++trackRequest;
  try {
    const { tracks, current } = await session.tracks();
    if (session !== designer || request !== trackRequest) return;
    guiUid = current;
    const listed = uid => tracks.some(t => t.uid === uid);
    if (!el.follow.checked && !listed(el.track.value)) {
      el.follow.checked = true;
      log('Pinned track unavailable. Follow Designer on.', 'warn');
    }
    const uid = el.follow.checked ? current : el.track.value;
    const options = el.track.options;
    if (
      options.length !== tracks.length ||
      tracks.some((t, i) => options[i].value !== t.uid || options[i].text !== t.name)
    ) {
      el.track.replaceChildren(...tracks.map(t => new Option(t.name, t.uid)));
      log('Track list updated (' + tracks.length + ')', 'debug');
    }
    el.track.value = listed(uid) ? uid : '';
    if (!el.track.value) {
      if (el.trackinfo.textContent !== 'Waiting for an active track') log('Waiting for an active track', 'warn');
      clearTrack();
      el.trackinfo.textContent = 'Waiting for an active track';
      return true;
    }
    if (initial || force || uid !== track.uid) return await rescan({ initial, menu });
    return true;
  } catch (error) {
    if (initial) throw error;
    if (session === designer) log('Track list failed: ' + error.message, 'err');
  } finally {
    if (session === designer && request === trackRequest && guiLive && el.follow.checked && !track.uid) {
      pollGui();
    }
  }
}

async function rescan({ initial = false, quiet = false, menu = '' } = {}) {
  const session = designer;
  const uid = el.track.value;
  if (!session || !uid || (el.follow.checked && uid !== guiUid)) return false;
  clearTimeout(rescanTimer);
  const trackChanged = uid !== track.uid;
  if (trackChanged) {
    clearTrack();
    el.trackinfo.textContent = 'Loading layers...';
  }
  const request = ++scanRequest;
  let byType = fieldPlan(settings, trackTypes);
  let snap, nextTypes;
  try {
    // A new type's readable fields are known only after its first snapshot.
    // Fetch any missing values before showing a preview or preparing a write.
    for (let pass = 0; ; pass++) {
      snap = await session.snapshot(uid, byType.get('Layer') || [], [...byType]);
      if (designer !== session || request !== scanRequest || uid !== el.track.value) return false;
      if (snap.track.uid !== uid) throw new Error('Unexpected track returned by Designer');
      nextTypes = layerTypes(snap.layers, snap.fieldCatalog);
      const needed = fieldPlan(settings, nextTypes);
      const missing = [...nextTypes.keys()].some(id =>
        needed.get(id).some(name => !byType.get(id)?.includes(name))
      );
      byType = needed;
      if (!missing) break;
      if (pass) throw new Error('Layer types changed during the scan. Refresh the track.');
    }
  } catch (error) {
    if (initial) throw error;
    if (designer === session && request === scanRequest) {
      el.trackinfo.textContent = 'Rescan failed';
      log('Snapshot failed: ' + error.message, 'err');
    }
    return false;
  }
  track.uid = uid;
  track.name = snap.track.name;

  const seen = new Set();
  let added = 0;
  let removed = 0;
  for (const row of snap.layers) {
    seen.add(row.uid);
    const fields = byType.get(typeId(row));
    row.watchedFields = fields;
    let layer = layers.get(row.uid);
    if (layer && typeId(layer) !== typeId(row)) {
      clearLayer(layer);
      removed++;
      layer = null;
    }
    if (!layer) {
      // A new or duplicated layer has no previous in-sync state.
      added++;
      if (!trackChanged) log('Layer added ' + layerRef(row), 'debug');
      layers.set(row.uid, { ...row, seen: {}, pending: null });
      continue;
    }
    const fieldsChanged = JSON.stringify(layer.watchedFields) !== JSON.stringify(fields);
    if (fieldsChanged) {
      live?.unsubscribe(layer.uid);
      layer.seen = {};
    }
    const nameChanged = row.name !== layer.name;
    const follow =
      !quiet && !fieldsChanged && !nameChanged && canFollow(layer) &&
      (layer.video !== row.video ||
        layer.mapping !== row.mapping ||
        fields.some(f => JSON.stringify(layer.fields[f]?.value) !== JSON.stringify(row.fields[f]?.value)));
    if (nameChanged) acceptName(layer, row.name, 'snapshot');
    Object.assign(layer, row);
    if (follow) scheduleAuto(layer, 400);
  }
  for (const [id, layer] of layers) {
    if (seen.has(id)) continue;
    removed++;
    log('Layer removed ' + layerRef(layer), 'debug');
    clearLayer(layer);
  }
  trackTypes = nextTypes;
  const ignoredCount = refreshPanel();
  if (live) watchTrack();

  el.trackinfo.textContent = snap.layers.length + ' layer' + (snap.layers.length === 1 ? '' : 's');
  if (trackChanged || added || removed || menu) {
    const action = trackChanged ? 'Watching' : menu ? menu + ' menu · Rescanned' : 'Layers changed on';
    const delta = !trackChanged && (added || removed) ? ', +' + added + ' / -' + removed : '';
    log(action + ' ' + quote(track.name) + ' (' + el.trackinfo.textContent + delta +
      (ignoredCount ? ', ' + ignoredCount + ' ignored' : '') + ')');
  }
  render();
  return true;
}

function cancelTemplateEdits(type = null) {
  if (type !== null) {
    clearTimeout(edits.get(type)?.timer);
    edits.delete(type);
    return;
  }
  for (const edit of edits.values()) clearTimeout(edit.timer);
  edits.clear();
  fieldRefresh = null;
}

// Keep a separate debounce and pre-edit set for each tab. Switching tabs is read-only.
function onTemplateChanged(active, value, valid) {
  const type = active.id;
  const previous = edits.get(type);
  clearTimeout(previous?.timer);
  const rows = [...layers.values()].filter(layer => typeId(layer) === type);
  const followers = previous?.followers ?? new Set(rows.filter(canFollow));
  const edit = { type, followers, label: panel.label };
  if (rows.length) {
    edits.set(type, edit);
    for (const layer of rows) {
      cancelAuto(layer);
      if (layer.pending) layer.pending.follow = false;
    }
    if (valid) edit.timer = setTimeout(() => applyTemplate(edit), 600);
  }
  // Toggling Strip extension alone should not freeze a metadata-based template.
  settings.templates[type] = value.template === active.defaultTemplate
    ? { stripExt: value.stripExt } : value;
  saveLocal(SETTINGS_KEY, settings);
  render();
}

async function applyTemplate(edit) {
  const current = () => edits.get(edit.type) === edit;
  try {
    // Nearby changes in different tabs may need the same fresh snapshot.
    if (fieldRefresh) await fieldRefresh;
    if (!current() || !trackTypes.has(edit.type)) return;
    const fields = templateFields(profileFor(settings, trackTypes.get(edit.type)).template);
    const needsFields = [...layers.values()].some(layer =>
      typeId(layer) === edit.type && JSON.stringify(fields) !== JSON.stringify(layer.watchedFields)
    );
    if (needsFields) {
      const request = rescan({ quiet: true });
      fieldRefresh = request;
      const ok = await request;
      if (fieldRefresh === request) fieldRefresh = null;
      if (!ok) return;
    }
    if (!current() || !settings.enabled) return;
    edit.ready = true;
    const source = 'Auto-rename (' + edit.label + ' template)';
    if (edit.followers.size) await renameRows([...edit.followers], source, edit);
    else log(source + ' · No layers were following this template', 'debug');
  } finally {
    if (current()) {
      edits.delete(edit.type);
      render();
    }
  }
}

// ---------------------------------------------------------------- render
function render() {
  updateBatchButtons();
  if (!layers.size) {
    el.rows.innerHTML = '<tr><td colspan="4" class="hint">No layers on this track.</td></tr>';
    return;
  }
  const html = [];
  for (const layer of layers.values()) {
    const protectedName = ignored.has(layer.uid);
    if (panel.showingIgnored && !protectedName) continue;
    const want = protectedName ? '' : nameFor(layer);
    const st = stateOf(layer, want);
    const preview = protectedName ? '—' : want || 'No template value';
    let actions = '';
    if (panel.showingIgnored) {
      actions = '<button data-act="unignore">Unignore</button>';
    } else if (!protectedName) {
      if (st.canRename) actions += '<button data-act="rename">Rename</button>';
      actions += '<button data-act="ignore">Ignore</button>';
    }
    html.push(
      '<tr data-uid="' + esc(layer.uid) + '" class="' + (typeId(layer) === panel.selected ? 'selected-type' : '') + '">' +
        '<td class="name">' + esc(layer.name) + '</td>' +
        '<td class="type" title="' + esc(layer.module) + '">' + esc(moduleLabel(layer) || 'Layer') + '</td>' +
        '<td class="preview">' + esc(preview) + '</td>' +
        '<td><div class="layer-state"><span class="chip ' + st.cls + '">' + esc(st.text) +
        '</span>' + actions + '</div></td>' +
      '</tr>'
    );
  }
  el.rows.innerHTML = html.join('');
}

// ---------------------------------------------------------------- wiring
el.rows.addEventListener('click', ev => {
  const button = ev.target.closest('button[data-act]');
  if (!button) return;
  const layer = layers.get(button.closest('tr').dataset.uid);
  if (!layer) return;
  switch (button.dataset.act) {
    case 'rename': rename(layer); break;
    case 'ignore': setIgnored(layer, true); break;
    case 'unignore': setIgnored(layer, false); break;
  }
});
el.enabled.addEventListener('change', toggleAuto);
el.develop.addEventListener('change', toggleDevelop);
// Native menus freeze their options on pointerdown. Wait for both reads first.
function refreshBeforeOpening(select) {
  let loading = false;
  async function open(event) {
    if (event.button > 0 || select.disabled) return;
    event.preventDefault();
    if (loading) return;
    loading = true;
    select.focus();
    const refreshed = await refreshTracks({ force: true, menu: select === el.track ? 'Track' : 'Type' });
    loading = false;
    if (!refreshed || document.activeElement !== select || select.hidden || !select.options.length) return;
    try {
      select.showPicker();
    } catch {
      // Older embedded browsers and slow requests can prevent showPicker().
      log('Using the fallback menu for ' + select.id, 'debug');
      openListBox(select);
    }
  }
  select.addEventListener('pointerdown', open);
  select.addEventListener('keydown', event => {
    if ([' ', 'Enter', 'F4', 'ArrowDown', 'ArrowUp'].includes(event.key)) open(event);
  });
}

function openListBox(select) {
  const box = select.getBoundingClientRect();
  const list = select.cloneNode(true);
  list.removeAttribute('id');
  list.className = 'picker-list';
  list.size = Math.min(10, Math.max(2, select.options.length));
  list.value = select.value;
  list.style.minWidth = box.width + 'px';
  list.style.top = box.bottom + 'px';
  document.body.appendChild(list);
  list.style.left = Math.max(0, Math.min(box.left, innerWidth - list.offsetWidth)) + 'px';
  function choose() {
    if (list.value !== select.value) {
      select.value = list.value;
      select.dispatchEvent(new Event('change'));
    }
    select.focus();
  }
  list.addEventListener('blur', () => list.remove());
  list.addEventListener('click', choose);
  list.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') choose();
    if (event.key === 'Escape') select.focus();
  });
  list.focus();
}

refreshBeforeOpening(el.track);
refreshBeforeOpening(el.jump);
el.track.addEventListener('change', () => {
  el.follow.checked = el.track.value === guiUid;
  log('Track selected · Follow Designer ' + onOff(el.follow.checked));
  rescan();
});
el.follow.addEventListener('change', () => {
  log('Follow Designer ' + onOff(el.follow.checked) + (el.follow.checked ? '' : ' · Pinned to ' + quote(track.name)));
  if (el.follow.checked) {
    clearTrack();
    refreshTracks({ force: true });
  }
});
el.applyType.addEventListener('click', () => {
  if (panel.selected) relabel(panel.selected);
});
el.applyAll.addEventListener('click', () => relabel());

function setReady(ready) {
  for (const control of document.querySelectorAll('button:not(#retry), input, select')) {
    control.disabled = !ready;
  }
}

function disconnect() {
  clearTimeout(retryTimer);
  clearTimeout(rescanTimer);
  clearTimeout(followTimer);
  guiUid = '';
  guiLive = false;
  designer?.close();
  designer = null;
  live?.close();
  live = null;
  allTypes = null;
  el.develop.checked = false;
  clearTrack();
  el.track.replaceChildren();
  setReady(false);
}

function showMessage(message, retry = false) {
  el.connection.hidden = !message;
  el.message.textContent = message;
  el.retry.hidden = !retry;
}

function connectLive() {
  const socket = new LiveUpdate(designer, {
    onOpen() {
      live = socket;
      setDot(el.dotWs, 'ok');
      showMessage('');
      log('Live Update connected', 'ok');
      live.watchGui();
      watchTrack();
    },
    onClose(event) {
      setDot(el.dotWs, 'err');
      const code = event?.code ? ' (' + event.code + ')' : '';
      log('Live Update ' + (live ? 'disconnected' : 'unavailable') + code +
        (live ? ' · Retrying in 2 s' : ' · Manual refresh available'), 'warn');
      if (!live) {
        showMessage('Live Update unavailable. Open the track menu to refresh layers.', true);
        return;
      }
      // A reconnect may target a different project or Designer release.
      disconnect();
      showMessage('Connection lost. Checking the Designer session again...', true);
      retryTimer = setTimeout(start, 2000);
    },
    onValue,
    onError(error, sub) {
      const where = sub ? ' [' + sub.uid + ' · ' + sub.prop + ']' : '';
      const detail = typeof error === 'string' ? error : error?.message || JSON.stringify(error);
      log('Live Update error' + where + ' · ' + detail, 'err');
    },
  });
}

async function start() {
  disconnect();
  let detected = false;
  el.version.textContent = 'Designer';
  setDot(el.dotPy, 'warn');
  setDot(el.dotWs, '');
  showMessage('Checking Designer version...');
  try {
    designer = await connectDesigner(director, version => {
      detected = true;
      el.version.textContent = 'Designer ' + version;
      log(el.version.textContent + ' detected');
      showMessage('Loading scripts for ' + version + '...');
    });
    log('Python ready · Script folder ' + designer.profile.folder, 'ok');
    loadIgnored();
    el.follow.checked = true;
    log('Auto-rename ' + onOff(settings.enabled) + ' · Follow Designer on · Develop off');
    await refreshTracks({ initial: true });
    setDot(el.dotPy, 'ok');
    setReady(true);
    updateBatchButtons();
    pollGui();
    showMessage('Connecting to Live Update...');
    connectLive();
  } catch (error) {
    disconnect();
    setDot(el.dotPy, 'err');
    log(error.message + (detected ? '' : ' · Retrying in 5 s'), 'err');
    showMessage(detected ? error.message : 'Waiting for an open Designer project. ' + error.message, true);
    // Retry an unavailable session, never poll Python or guess an adapter.
    if (!detected) retryTimer = setTimeout(start, 5000);
  }
}

el.retry.addEventListener('click', () => {
  log('Retry requested');
  start();
});
el.enabled.checked = settings.enabled;
log('Director: ' + director);
start();
