// Exercise the real UI handlers against an in-memory Director and clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';

class Control extends EventTarget {
  value = '';
  options = [];
  children = [];
  get firstChild() { return this.children[0]; }
  get childElementCount() { return this.children.length; }
  appendChild(child) { this.children.push(child); }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
  querySelector() { return null; }
  setRangeText(value, start, end) {
    this.value = this.value.slice(0, start) + value + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + value.length;
  }
  focus() { document.activeElement = this; }
  showPicker() { this.opened = this.options.map(option => option.value); }
  replaceChildren(...options) {
    this.options = options;
  }
  fire(type) {
    this.dispatchEvent(new Event(type));
  }
}

function layer(uid, name, video = 'A.mov', mapping = 'LED') {
  return { uid, name, module: 'VariableVideoModule', moduleUserName: 'VideoModule',
    video, mapping, hasVideo: true, hasMapping: true, fields: {} };
}

async function setup(t, guiUpdates = true) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = Promise.withResolvers();
  const ui = {};
  const storage = new Map();
  const messages = [];
  for (const method of ['log', 'debug', 'warn', 'error']) {
    t.mock.method(console, method, text => messages.push({ method, text }));
  }
  const data = {
    messages,
    current: '0x1',
    projectPath: 'Test.d3',
    storage,
    catalog: {
      VariableVideoModule: {
        speed: { name: 'speed', userName: 'Speed', readable: true, kind: 'float' },
      },
      AudioModule: {
        track: { name: 'track', userName: 'Track', readable: true, kind: 'resource' },
        output: { name: 'output', userName: 'Output', readable: true, kind: 'resource' },
        volume: { name: 'volume', userName: 'Volume', readable: true, kind: 'float' },
        text: { name: 'text', userName: 'Text', readable: false, kind: 'string' },
      },
    },
    snapshots: [],
    tracks: { '0x1': [layer('0xa', 'A | LED'), layer('0xb', 'Manual')], '0x2': [] },
    writes: [],
  };
  const globals = {
    document: {
      getElementById: id => (ui[id] ??= new Control()),
      querySelectorAll: () => [],
      createElement: () => new Control(),
    },
    location: new URL('http://director/'),
    localStorage: {
      getItem: key => key.endsWith('.v2') ? JSON.stringify({ scope: 'all', newLayers: true, trackUid: '0x2' }) : storage.get(key) ?? null,
      setItem(key, value) {
        storage.set(key, value);
        if (key === 'autoRelabel.settings.v3') data.saved = JSON.parse(value);
      },
    },
    Option: class {
      constructor(text, value) { Object.assign(this, { text, value }); }
    },
    WebSocket: class {
      static OPEN = 1;
      readyState = 1;
      subscriptions = [];
      id = 0;
      constructor() {
        data.socket = this;
        queueMicrotask(() => {
          this.onopen();
          ready.resolve();
          data.reconnected?.resolve();
        });
      }
      close() {}
      send(json) {
        const { subscribe, unsubscribe } = JSON.parse(json);
        if (subscribe) {
          for (const propertyPath of subscribe.properties) {
            this.subscriptions.push({ objectPath: subscribe.object, propertyPath, id: ++this.id });
          }
        } else {
          this.subscriptions = this.subscriptions.filter(s => !unsubscribe.ids.includes(s.id));
        }
        this.onmessage({ data: JSON.stringify({ subscriptions: this.subscriptions }) });
      }
      change(uid, prop, value) {
        const path = uid === 'gui' ? 'subsystem:GuiSystem' : 'getByUID(' + uid + ')';
        const sub = this.subscriptions.find(s => s.objectPath === path &&
          (s.propertyPath === 'object.' + prop || s.propertyPath.includes("findSequence(u'" + prop + "')")));
        assert.ok(sub, path + ' ' + prop);
        this.onmessage({ data: JSON.stringify({ valuesChanged: [{ id: sub.id, value }] }) });
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }

  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (input instanceof URL) return new Response(await readFile(input));
    const { script = '' } = JSON.parse(options.body || '{}');
    const result = { ok: true };
    const uid = script.match(/u'(0x[0-9a-f]+)'/)?.[1];
    if (script.includes('list_tracks')) {
      result.current = data.current;
      result.tracks = Object.keys(data.tracks).map(uid => ({ uid, name: 'Track ' + uid }));
    } else if (script.includes('list_layer_types')) {
      result.types = data.types;
    } else if (script.includes('snapshot')) {
      if (data.delaySnapshot) await data.delaySnapshot;
      const requested = new Map(JSON.parse(script.slice(script.indexOf('], [') + 3, -1)
        .replaceAll("u'", '"').replaceAll("'", '"')));
      data.snapshots.push(requested);
      result.track = { uid, name: 'Track ' + uid };
      result.layers = data.tracks[uid].map(row => {
        const names = requested.get(row.module) ?? [];
        return { ...row, fields: Object.fromEntries(Object.entries(row.fields).filter(([name]) => names.includes(name))) };
      });
      result.fieldCatalog = data.catalog;
    } else if (script.includes('rename_many')) {
      if (script.endsWith('True)')) assert.equal(uid, data.current);
      const items = script.match(/\[\[.*\]\]/)[0].replaceAll("u'", '"').replaceAll("'", '"');
      result.results = JSON.parse(items).map(([id, expected, name]) => {
        const row = data.tracks[uid].find(l => l.uid === id);
        if (data.rejectUid === id) return { uid: id, ok: false, error: 'Name changed in Designer' };
        assert.equal(row.name, expected);
        row.name = name;
        data.writes.push(name);
        return { uid: id, name, ok: true };
      });
    }
    return Response.json({ result: { projectPath: data.projectPath, version: { major: 34, minor: 4 } }, returnValue: result });
  });
  await import('../web/static/js/app.js?' + encodeURIComponent(t.name));
  await ready.promise;
  const tick = async (ms = 0) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  const change = (row, prop, value) => {
    row[prop] = value;
    data.socket.change(row.uid, prop, value);
  };
  const gui = uid => {
    data.current = uid;
    data.socket.change('gui', 'track', { uid: uid.replace('0x', '0x000') });
  };
  if (guiUpdates) gui(data.current);
  for (const row of data.tracks['0x1']) {
    for (const prop of ['name', 'video', 'mapping']) change(row, prop, row[prop]);
  }
  return { ui, data, change, gui, tick };
}

function panelMessages(ui) {
  return ui.log.children.map(line => line.textContent.slice(10));
}

test('the console and panel report settings, tabs, ignored layers and the active track', async t => {
  const { ui, data, tick } = await setup(t);
  for (const id of ['enabled', 'follow', 'stripExt']) {
    ui[id].checked = false;
    ui[id].fire('change');
  }
  data.types = [{ module: 'AudioModule', fields: {} }];
  for (const value of [true, false, true]) {
    ui.develop.checked = value;
    ui.develop.fire('change');
    await tick();
  }
  selectType(ui, 'AudioModule');
  rowAction(ui, '0xb', 'ignore');
  selectType(ui, '@ignored');
  rowAction(ui, '0xb', 'unignore');
  ui.track.value = '0x2';
  ui.track.fire('change');
  await tick();
  ui.enabled.checked = true;
  ui.enabled.fire('change');
  const panel = panelMessages(ui);
  for (const event of ['Designer r34.4.0 detected', 'Python ready', 'Live Update connected',
    'Auto-rename off', 'Auto-rename on', 'Follow Designer off', 'Video · Strip extension off',
    'Develop off', 'Selected tab Audio', 'Ignore "Manual" [0xb]', 'Selected tab Ignored',
    'Unignore "Manual" [0xb]', 'Watching "Track 0x2"']) {
    assert.ok(panel.some(line => line.startsWith(event)), event);
  }
  assert.equal(panel.filter(line => line.startsWith('Develop on')).length, 2);
  assert.deepEqual(data.messages.filter(m => m.method !== 'debug').map(m => m.text),
    panel.map(text => '[AUTO-RELABEL] ' + text));
});

test('typing is logged once per type, including validation warnings and absent types', async t => {
  const { ui, data, tick } = await setup(t);
  data.types = [{ module: 'AudioModule', fields: {} }];
  ui.develop.checked = true;
  ui.develop.fire('change');
  await tick();
  for (const value of ['C', 'Clip {vid', 'Clip {video}']) {
    ui.template.value = value;
    ui.template.fire('input');
    await tick(50);
  }
  selectType(ui, 'AudioModule');
  ui.template.value = '{track';
  ui.template.fire('input');
  assert.equal(panelMessages(ui).filter(line => line.includes('Name template')).length, 0);
  await tick(700);
  const changes = data.messages.filter(m => m.text.includes('Name template'));
  assert.equal(changes.length, 2);
  assert.match(changes[0].text, /Video .*"Clip \{video\}"/);
  assert.equal(changes[1].method, 'warn');
  assert.match(changes[1].text, /Audio .*Unbalanced braces/);
  assert.ok(panelMessages(ui).some(line => line.includes('Auto-rename (Video template)') && line.includes('1 renamed')));
});

test('batch logs count confirmed writes, skipped layers and failures separately', async t => {
  const { ui, data, tick } = await setup(t);
  data.tracks['0x1'].push(layer('0xc', 'Empty', '', ''), layer('0xd', 'Failed'), layer('0xe', 'New'));
  data.rejectUid = '0xd';
  rowAction(ui, '0xb', 'ignore');
  ui.applyType.fire('click');
  await tick();
  assert.ok(data.messages.some(m => m.method === 'error' && m.text.includes('0xd') && m.text.includes('Name changed')));
  assert.ok(data.messages.some(m => m.method === 'warn' && m.text.includes('Relabel type (Video)') &&
    m.text.includes('1 renamed, 1 ignored, 1 up to date, 1 no value, 1 unconfirmed')));
  data.rejectUid = null;
  ui.applyAll.fire('click');
  await tick();
  assert.ok(panelMessages(ui).some(line => line.startsWith('Relabel all on') &&
    line.includes('1 renamed, 1 ignored, 2 up to date, 1 no value')));
});

test('large batches keep per-layer confirmations in debug and a single summary in the panel', async t => {
  const { ui, data, tick } = await setup(t);
  for (let i = 0; i < 20; i++) data.tracks['0x1'].push(layer('0x' + (i + 16).toString(16), 'Custom ' + i));
  ui.applyAll.fire('click');
  await tick();
  const lines = panelMessages(ui).filter(line => line.startsWith('Relabel all'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /21 renamed, 1 up to date/);
  assert.equal(data.messages.filter(m => m.method === 'debug' && m.text.includes('(Python)')).length, 21);
});

test('manual and automatic confirmations are distinct from external renames and retries', async t => {
  const { ui, data, change, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  change(a, 'video', 'Intro.mov');
  await tick(300);
  t.mock.method(data.socket, 'send', () => {});
  rowAction(ui, b.uid, 'rename');
  change(b, 'name', 'A | LED');
  change(b, 'name', 'Manual edit');
  rowAction(ui, b.uid, 'rename');
  await tick(1600);
  const lines = panelMessages(ui);
  assert.ok(lines.some(l => l.startsWith('Auto-rename ·') && l.endsWith('(Python)')));
  assert.ok(lines.some(l => l.startsWith('Rename ·') && l.endsWith('(Live Update)')));
  assert.ok(lines.some(l => l.startsWith('External rename ·') && l.includes('Manual edit')));
  assert.ok(lines.some(l => l.startsWith('Rename ·') && l.endsWith('(Python)')));
  assert.ok(data.messages.some(m => m.method === 'warn' && m.text.includes('Retrying via Python')));
});

test('live field logs group continuous changes and keep arbitrary field text out of the log', async t => {
  const { ui, data, tick } = await setup(t);
  ui.enabled.checked = false;
  ui.enabled.fire('change');
  data.tracks['0x1'].push(audioLayer());
  ui.track.fire('pointerdown');
  await tick();
  selectType(ui, 'AudioModule');
  ui.template.value = '{track} {volume}';
  ui.template.fire('input');
  await tick(700);
  for (const value of [2, 4, 5, 6]) {
    data.socket.change('0xc', 'volume', value);
    await tick(100);
  }
  data.socket.change('0xc', 'track', 'Intro.wav');
  data.socket.change('0xc', 'track', 'private-field-value');
  await tick(450);
  const fields = panelMessages(ui).filter(line => line.startsWith('Field '));
  assert.equal(fields.length, 2);
  assert.match(fields[0], /volume.* = 6$/);
  assert.match(fields[1], /track.*changed$/);
  assert.ok(!data.messages.some(m => m.text.includes('private-field-value')));
});

test('unchanged polls stay quiet and repeated Live Update errors are bounded and identifiable', async t => {
  const { ui, data, tick } = await setup(t, false);
  const start = data.messages.length;
  await tick(2000);
  await tick(2000);
  assert.equal(data.messages.length, start);
  const id = data.socket.subscriptions.find(s => s.objectPath === 'getByUID(0xa)' && s.propertyPath === 'object.name').id;
  for (let i = 0; i < 10; i++) {
    data.socket.onmessage({ data: JSON.stringify({ valuesChanged: [{ id, error: 'Test failure' }] }) });
  }
  const errors = data.messages.filter(m => m.method === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].text, /0xa .*name.*Test failure/);
  for (let i = 0; i < 205; i++) {
    ui.enabled.checked = !ui.enabled.checked;
    ui.enabled.fire('change');
  }
  assert.equal(ui.log.childElementCount, 200);
  assert.equal(panelMessages(ui).at(-1), 'Auto-rename off');
});

test('only previously matching names follow changes, even with old settings', async t => {
  const { ui, data, change, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  change(a, 'video', 'B.mov');
  change(b, 'mapping', 'Wall');
  await tick(300);
  change(a, 'mapping', 'Stage');
  change(a, 'video', 'C.mov');
  await tick(300);
  assert.deepEqual(data.writes, ['B | LED', 'C | Stage']);
  change(a, 'mapping', 'Rear');
  change(a, 'name', 'Video 1');
  change(a, 'video', 'Next.mov');
  await tick(500);
  assert.equal(data.writes.length, 2);
  assert.equal(ui.rows.innerHTML.match(/pending update/g).length, 2);
  assert.equal(a.name, 'Video 1');
});

test('batch includes manual, new and duplicated layers with auto off, skips empty targets', async t => {
  const { ui, data, change, tick } = await setup(t);
  const rows = data.tracks['0x1'];
  rows.push(layer('0xc', 'A | LED 2', 'Copy.mov'), layer('0xd', 'Audio', '', ''));
  ui.track.fire('pointerdown');
  await tick();
  await tick(600);
  assert.deepEqual(data.writes, []);
  ui.enabled.checked = false;
  ui.enabled.fire('change');
  change(rows[0], 'video', 'Off.mov');
  await tick(500);
  assert.deepEqual(data.writes, []);
  rows.push(layer('0xe', 'Video 2', 'New.mov'));
  ui.applyAll.fire('click');
  await tick();
  assert.deepEqual(data.writes, ['Off | LED', 'A | LED', 'Copy | LED', 'New | LED']);
  assert.equal(ui.rows.innerHTML.match(/up to date/g).length, 4);
  assert.equal(rows[3].name, 'Audio');
  ui.enabled.checked = true;
  ui.enabled.fire('change');
  change(rows[1], 'video', 'After.mov');
  await tick(300);
  assert.equal(rows[1].name, 'After | LED');
});

test('rescan uses the name before the change and respects edits and template changes', async t => {
  const { ui, data, change, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  a.video = 'Intro.mov';
  b.video = 'Other.mov';
  ui.track.fire('pointerdown');
  await tick();
  await tick(450);
  assert.deepEqual(data.writes, ['Intro | LED']);
  a.name = 'Edited';
  a.mapping = 'Main';
  ui.track.fire('pointerdown');
  await tick();
  await tick(450);
  ui.template.value = '{video}';
  ui.template.fire('input');
  change(b, 'video', 'Outro.mov');
  await tick(900);
  assert.deepEqual(data.writes, ['Intro | LED']);
  assert.equal(a.name, 'Edited');
});

test('a template edit follows only names that matched before typing started', async t => {
  const { ui, data, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  ui.template.value = '{mapping} - {vid';
  ui.template.fire('input');
  await tick(800);
  assert.deepEqual(data.writes, []);
  ui.template.value = '{mapping} - {video}';
  ui.template.fire('input');
  await tick(300);
  ui.template.value = '{mapping} / {video}';
  ui.template.fire('input');
  await tick(400);
  assert.deepEqual(data.writes, []);
  await tick(300);
  assert.deepEqual(data.writes, ['LED / A']);
  assert.equal(a.name, 'LED / A');
  assert.equal(b.name, 'Manual');
  assert.equal(ui.rows.innerHTML.match(/up to date/g).length, 1);
});

test('new template fields are read before writing and extension changes also follow', async t => {
  const { ui, data, tick } = await setup(t);
  const [a] = data.tracks['0x1'];
  a.fields.brightness = { readable: true, value: 42 };
  ui.template.value = '{video} @ {brightness}';
  ui.template.fire('input');
  await tick(700);
  assert.deepEqual(data.writes, ['A @ 42']);
  ui.stripExt.checked = false;
  ui.stripExt.fire('change');
  await tick(700);
  assert.deepEqual(data.writes, ['A @ 42', 'A.mov @ 42']);
});

test('a manual edit, disabling auto or switching tracks cancels a template rename', async t => {
  const { ui, data, tick, gui, change } = await setup(t);
  const [a] = data.tracks['0x1'];
  ui.template.value = '{video}';
  ui.template.fire('input');
  change(a, 'name', 'Hand edited');
  await tick(700);
  assert.equal(a.name, 'Hand edited');
  change(a, 'name', 'A');
  ui.template.value = '{mapping}';
  ui.template.fire('input');
  ui.enabled.checked = false;
  ui.enabled.fire('change');
  ui.enabled.checked = true;
  ui.enabled.fire('change');
  await tick(700);
  change(a, 'name', 'LED');
  ui.template.value = '{video}';
  ui.template.fire('input');
  gui('0x2');
  await tick(700);
  assert.deepEqual(data.writes, []);
});

test('a custom name matching an intermediate preview stays out of the template batch', async t => {
  const { ui, data, tick, change } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  change(b, 'name', 'A');
  ui.template.value = '{video}';
  ui.template.fire('input');
  await tick(200);
  change(a, 'video', 'Intro.mov');
  change(b, 'video', 'Custom.mov');
  ui.template.value = 'Clip {video}';
  ui.template.fire('input');
  await tick(700);
  assert.deepEqual(data.writes, ['Clip Intro']);
  assert.equal(b.name, 'A');
});

test('an immediate explicit batch supersedes the queued template edit', async t => {
  const { ui, data, tick } = await setup(t);
  ui.template.value = '{mapping}';
  ui.template.fire('input');
  ui.applyAll.fire('click');
  await tick();
  await tick(800);
  assert.deepEqual(data.writes, ['LED', 'LED']);
  assert.equal(ui.rows.innerHTML.match(/up to date/g).length, 2);
});

function rowAction(ui, uid, act) {
  ui.rows.closest = () => ({ dataset: { act }, closest: () => ({ dataset: { uid } }) });
  ui.rows.fire('click');
}

function selectType(ui, type) {
  ui.jump.value = type;
  ui.jump.fire('change');
}

function audioLayer() {
  return {
    uid: '0xc', module: 'AudioModule', moduleUserName: 'AudioModule', name: 'Intro | 2',
    fields: { track: { value: 'Intro.wav', readable: true }, volume: { value: 2, readable: true } },
  };
}

test('new default fields load before preview and batch rename, then follow Live Update', async t => {
  const { ui, data, tick } = await setup(t);
  assert.equal(ui.template.value, '{video} | {mapping} | {speed}');
  assert.deepEqual(data.snapshots.at(-1).get('VariableVideoModule'), ['speed']);
  const audio = audioLayer();
  audio.fields.output = { readable: true, value: 'PA' };
  data.tracks['0x1'].push(audio);
  ui.applyAll.fire('click');
  await tick();
  assert.deepEqual(data.snapshots.at(-1).get('AudioModule'), ['track', 'output', 'volume']);
  assert.equal(audio.name, 'Intro | PA | 2');
  selectType(ui, 'AudioModule');
  assert.equal(ui.tplerr.textContent, '');
  assert.match(ui.rows.innerHTML, /Intro \| PA \| 2/);
  data.socket.change(audio.uid, 'volume', 2);
  audio.fields.volume.value = 0.5;
  data.socket.change(audio.uid, 'volume', 0.5);
  await tick(850);
  assert.equal(audio.name, 'Intro | PA | 0.5');
  const reads = data.snapshots.length;
  ui.track.fire('pointerdown');
  await tick();
  assert.equal(data.snapshots.length, reads + 1);
});

test('Develop defaults adapt to actual fields after toggling Strip extension', async t => {
  const { ui, data, tick } = await setup(t);
  data.types = [{ module: 'AudioModule', fields: { track: 'resource', balance: 'float', mode: 'float' } }];
  ui.develop.checked = true;
  ui.develop.fire('change');
  await tick();
  selectType(ui, 'AudioModule');
  assert.equal(ui.template.value, '{track} | {balance} | {mode}');
  ui.stripExt.checked = false;
  ui.stripExt.fire('change');
  data.tracks['0x1'].push(audioLayer());
  ui.track.fire('pointerdown');
  await tick();
  assert.equal(ui.template.value, '{track} | {output} | {volume}');
  assert.equal(ui.stripExt.checked, false);
  assert.equal(ui.tplerr.textContent, '');
  assert.match(ui.rows.innerHTML, /Intro.wav \| 2/);
  assert.deepEqual(data.writes, []);
});

test('the first suggestion inserts a pipe with a space on each side at the cursor', async t => {
  const { ui, data, tick } = await setup(t);
  data.tracks['0x1'].push(audioLayer());
  ui.track.fire('pointerdown');
  await tick();
  for (const type of ['VariableVideoModule', 'AudioModule']) {
    selectType(ui, type);
    const first = ui.tokens.innerHTML.match(/^<button data-token="([^"]+)"[^>]*>\|<\/button>/);
    assert.equal(first?.[1], ' | ');
    ui.tokens.closest = () => ({ dataset: { token: first[1] } });
    ui.template.value = '{module}{mapping}';
    ui.template.selectionStart = ui.template.selectionEnd = 8;
    ui.tokens.fire('click');
    assert.equal(ui.template.value, '{module} | {mapping}');
    assert.equal(data.saved.templates[type].template, ui.template.value);
  }
});

test('type tabs, tokens and templates follow the actual layers independently', async t => {
  const { ui, data, tick } = await setup(t);
  const rows = data.tracks['0x1'];
  rows.push(audioLayer());
  data.socket.change('0x1', 'layers', []);
  await tick(700);
  assert.deepEqual(ui.jump.options.map(o => o.text), ['Video', 'Audio']);
  assert.match(ui.tokens.innerHTML, /\{video\}/);
  assert.doesNotMatch(ui.tokens.innerHTML, /\{track\}/);
  ui.template.value = 'Clip {video}';
  ui.template.fire('input');
  selectType(ui, 'AudioModule');
  assert.equal(ui.template.value, '{track} | {output} | {volume}');
  assert.match(ui.tokens.innerHTML, /\{track\}/);
  assert.doesNotMatch(ui.insert.innerHTML, /\{(video|mapping|text)\}/);
  ui.template.value = 'Sound {track} {volume}';
  ui.template.fire('input');
  selectType(ui, 'VariableVideoModule');
  assert.equal(ui.template.value, 'Clip {video}');
  assert.equal(data.saved.templates.AudioModule.template, 'Sound {track} {volume}');
  await tick(700);
  assert.deepEqual(rows.map(row => row.name), ['Clip A', 'Manual', 'Sound Intro 2']);
  data.socket.change('0xc', 'track', 'Intro.wav');
  rows[2].fields.track.value = 'Outro.wav';
  data.socket.change('0xc', 'track', 'Outro.wav');
  await tick(850);
  assert.equal(rows[2].name, 'Sound Outro 2');
  rows[2].name = 'Manual audio';
  ui.applyAll.fire('click');
  await tick();
  assert.deepEqual(rows.map(row => row.name), ['Clip A', 'Clip A', 'Sound Outro 2']);
  rows.pop();
  data.socket.change('0x1', 'layers', []);
  await tick(700);
  assert.deepEqual(ui.jump.options.map(o => o.text), ['Video']);
});

test('Develop allows editing an absent type without affecting other layers', async t => {
  const { ui, data, tick, gui } = await setup(t);
  data.types = [
    { module: 'AudioModule', fields: { track: 'resource', volume: 'float' } },
    { module: 'VariableVideoModule', fields: {} },
  ];
  ui.develop.checked = true;
  ui.develop.fire('change');
  await tick();
  assert.equal(ui.jump.options.length, 2);
  selectType(ui, 'AudioModule');
  assert.match(ui.tokens.innerHTML, /\{volume\}/);
  ui.template.value = 'Music {track}';
  ui.template.fire('input');
  ui.develop.checked = false;
  ui.develop.fire('change');
  await tick(800);
  assert.equal(ui.jump.options.length, 1);
  assert.equal(ui.template.value, '{video} | {mapping} | {speed}');
  data.tracks['0x2'].push(audioLayer());
  gui('0x2');
  await tick();
  assert.equal(ui.template.value, 'Music {track}');
  assert.match(ui.rows.innerHTML, /Music Intro/);
  assert.deepEqual(data.writes, []);
});

test('following also works before GUI subscriptions are available', async t => {
  const { ui, data, tick } = await setup(t, false);
  data.current = '0x2';
  await tick(2100);
  assert.equal(ui.track.value, '0x2');
});

test('new GUI track can appear in the resource list after the track event', async t => {
  const { ui, data, gui, tick } = await setup(t);
  gui('0x3');
  await tick();
  assert.equal(ui.applyAll.disabled, true);
  data.tracks['0x3'] = [];
  await tick(2100);
  assert.equal(ui.track.value, '0x3');
  assert.equal(ui.applyAll.disabled, false);
});

test('menu, rescan, pin and GUI changes retire the previous track safely', async t => {
  const { ui, data, change, gui, tick } = await setup(t);
  assert.equal(ui.track.value, '0x1');
  assert.equal(ui.follow.checked, true);
  data.tracks['0x3'] = [];
  ui.track.fire('pointerdown');
  await tick();
  assert.equal(ui.track.options.length, 3);
  data.tracks['0x4'] = [];
  ui.track.fire('pointerdown');
  await tick();
  assert.equal(ui.track.options.length, 4);
  change(data.tracks['0x1'][0], 'video', 'Cancelled.mov');
  data.tracks['0x5'] = [];
  gui('0x5');
  await tick(500);
  assert.deepEqual(data.writes, []);
  assert.equal(ui.track.value, '0x5');
  assert.equal(ui.track.options.length, 5);
  ui.track.value = '0x2';
  ui.track.fire('change');
  await tick();
  assert.equal(ui.follow.checked, false);
  gui('0x4');
  await tick();
  assert.equal(ui.track.value, '0x2');
  ui.follow.checked = true;
  ui.follow.fire('change');
  await tick();
  assert.equal(ui.track.value, '0x4');
});

test('Ignored stays last in the tabs and menu when Develop adds more types', async t => {
  const { ui, data, tick } = await setup(t);
  rowAction(ui, '0xb', 'ignore');
  data.types = ['AudioModule', 'WebModule', 'TextModule', 'BitmapModule'].map(module => ({ module, fields: {} }));
  for (const enabled of [true, false]) {
    ui.develop.checked = enabled;
    ui.develop.fire('change');
    await tick();
    assert.equal(ui.jump.options.length, enabled ? 6 : 2);
    assert.equal(ui.jump.options.at(-1).text, 'Ignored');
    assert.match(ui.types.innerHTML, /Ignored<small>1<\/small><\/button>$/);
  }
});

test('Ignore protects up-to-date layers and layers with no template value', async t => {
  const { ui, data, change, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  change(b, 'video', '');
  change(b, 'mapping', '');
  assert.match(ui.rows.innerHTML, /up to date/);
  assert.match(ui.rows.innerHTML, /No template value/);
  assert.doesNotMatch(ui.rows.innerHTML, /data-act="rename"/);
  assert.equal(ui.rows.innerHTML.match(/data-act="ignore"/g).length, 2);
  rowAction(ui, a.uid, 'ignore');
  rowAction(ui, b.uid, 'ignore');
  assert.match(ui.types.innerHTML, /Ignored<small>2/);
  change(a, 'video', 'Intro.mov');
  change(b, 'mapping', 'Rear');
  await tick(500);
  ui.template.value = 'Clip {video} {mapping}';
  ui.template.fire('input');
  await tick(700);
  ui.applyAll.fire('click');
  await tick();
  assert.deepEqual(data.writes, []);
  assert.deepEqual([a.name, b.name], ['A | LED', 'Manual']);
});

test('Ignore cancels a queued auto-rename and a pending Live Update retry', async t => {
  const { ui, data, change, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  change(a, 'video', 'Intro.mov');
  const messages = t.mock.method(data.socket, 'send', () => {});
  rowAction(ui, b.uid, 'rename');
  assert.ok(JSON.parse(messages.mock.calls[0].arguments[0]).set);
  assert.equal(ui.rows.innerHTML.match(/data-act="ignore"/g).length, 2);
  rowAction(ui, a.uid, 'ignore');
  rowAction(ui, b.uid, 'ignore');
  await tick(1600);
  assert.deepEqual(data.writes, []);
  selectType(ui, '@ignored');
  rowAction(ui, b.uid, 'unignore');
  selectType(ui, 'VariableVideoModule');
  assert.match(ui.rows.innerHTML, /data-act="rename"/);
});

test('Ignore protects a UID across batches, matching names, manual edits and track changes', async t => {
  const { ui, data, change, gui, tick } = await setup(t);
  const [a, b] = data.tracks['0x1'];
  assert.equal(ui.rows.innerHTML.match(/data-act="ignore"/g).length, 2);
  assert.doesNotMatch(ui.types.innerHTML, /Ignored/);
  rowAction(ui, b.uid, 'ignore');
  assert.match(ui.types.innerHTML, /Ignored<small>1/);
  assert.equal(ui.rows.innerHTML.match(/data-act="ignore"/g).length, 1);
  assert.doesNotMatch(ui.rows.innerHTML, /data-act="(rename|unignore)"/);
  assert.match(ui.rows.innerHTML, />ignored</);
  const key = 'autoRelabel.ignored.v1:director:Test.d3';
  assert.deepEqual(JSON.parse(data.storage.get(key)), [b.uid]);
  change(b, 'name', a.name);
  change(b, 'video', 'Keep.mov');
  await tick(500);
  assert.deepEqual(data.writes, []);
  change(b, 'name', 'Keep | LED');
  ui.template.value = 'Clip {video}';
  ui.template.fire('input');
  await tick(700);
  assert.deepEqual(data.writes, ['Clip A']);
  change(a, 'name', b.name);
  ui.applyType.fire('click');
  await tick();
  assert.equal(a.name, 'Clip A');
  ui.applyAll.fire('click');
  await tick();
  assert.equal(b.name, 'Keep | LED');
  gui('0x2');
  await tick();
  assert.doesNotMatch(ui.types.innerHTML, /Ignored/);
  gui('0x1');
  await tick();
  selectType(ui, '@ignored');
  assert.equal(ui.editor.hidden, true);
  assert.equal(ui.batchActions.hidden, true);
  assert.match(ui.rows.innerHTML, /Keep \| LED/);
  assert.doesNotMatch(ui.rows.innerHTML, /Clip A|data-act="rename"/);
  assert.match(ui.rows.innerHTML, /data-act="unignore"/);
  rowAction(ui, b.uid, 'unignore');
  assert.deepEqual(JSON.parse(data.storage.get(key)), []);
  assert.doesNotMatch(ui.types.innerHTML, /Ignored/);
  assert.equal(ui.editor.hidden, false);
  assert.equal(ui.batchActions.hidden, false);
  assert.equal(b.name, 'Keep | LED');
  assert.match(ui.rows.innerHTML, /pending update/);
  ui.applyAll.fire('click');
  await tick();
  assert.equal(b.name, 'Clip Keep');
});

test('project changes isolate ignored UIDs and restore them when reopening', async t => {
  const { ui, data } = await setup(t);
  rowAction(ui, '0xb', 'ignore');
  async function reconnect(project) {
    data.projectPath = project;
    data.reconnected = Promise.withResolvers();
    data.socket.onclose();
    ui.retry.fire('click');
    await data.reconnected.promise;
  }
  await reconnect('Other.d3');
  assert.doesNotMatch(ui.types.innerHTML, /Ignored/);
  await reconnect('Test.d3');
  assert.match(ui.types.innerHTML, /Ignored<small>1/);
  assert.match(ui.rows.innerHTML, />ignored</);
});

test('Relabel type is scoped to the click, and Relabel all still skips every ignored type', async t => {
  const { ui, data, tick } = await setup(t);
  const rows = data.tracks['0x1'];
  rows.push({ ...audioLayer(), name: 'Manual audio' }, layer('0xd', 'Custom', 'B.mov'));
  ui.track.fire('pointerdown');
  await tick();
  rowAction(ui, '0xb', 'ignore');
  ui.applyType.fire('click');
  selectType(ui, 'AudioModule');
  await tick();
  assert.deepEqual(data.writes, ['B | LED']);
  rowAction(ui, '0xc', 'ignore');
  assert.match(ui.types.innerHTML, /Ignored<small>2/);
  rows[0].name = 'Custom';
  ui.applyAll.fire('click');
  await tick();
  assert.deepEqual(rows.map(row => row.name), ['A | LED', 'Manual', 'Manual audio', 'B | LED']);
  selectType(ui, '@ignored');
  assert.equal(ui.rows.innerHTML.match(/data-act="unignore"/g).length, 2);
  rowAction(ui, '0xc', 'unignore');
  assert.equal(ui.batchActions.hidden, true);
  assert.match(ui.types.innerHTML, /Ignored<small>1/);
  rowAction(ui, '0xb', 'unignore');
  assert.equal(ui.jump.value, 'AudioModule');
  ui.applyType.fire('click');
  await tick();
  assert.equal(rows[2].name, 'Intro | 2');
  assert.equal(rows[1].name, 'Manual');
  ui.applyAll.fire('click');
  await tick();
  assert.equal(rows[1].name, 'A | LED');
});

test('a type batch preserves a queued template edit for a different type', async t => {
  const { ui, data, tick } = await setup(t);
  data.tracks['0x1'].push(audioLayer());
  ui.track.fire('pointerdown');
  await tick();
  selectType(ui, 'AudioModule');
  ui.template.value = 'Audio {track}';
  ui.template.fire('input');
  selectType(ui, 'VariableVideoModule');
  ui.applyType.fire('click');
  await tick();
  assert.deepEqual(data.writes, ['A | LED']);
  await tick(700);
  assert.deepEqual(data.writes, ['A | LED', 'Audio Intro']);
});

test('track and type menus wait for the refreshed snapshot before opening', async t => {
  const { ui, data, tick } = await setup(t);
  data.tracks['0x3'] = [];
  data.tracks['0x1'].push(audioLayer());
  const snapshot = Promise.withResolvers();
  data.delaySnapshot = snapshot.promise;
  ui.track.fire('pointerdown');
  await tick();
  assert.equal(ui.track.opened, undefined);
  snapshot.resolve();
  await tick();
  assert.deepEqual(ui.track.opened, ['0x1', '0x2', '0x3']);
  assert.match(ui.types.innerHTML, /Audio/);
  data.tracks['0x1'].pop();
  data.types = ['A', 'B', 'C', 'D', 'E'].map(module => ({ module, fields: {} }));
  ui.develop.checked = true;
  ui.develop.fire('change');
  await tick();
  const key = new Event('keydown', { cancelable: true });
  Object.defineProperty(key, 'key', { value: 'Enter' });
  ui.jump.dispatchEvent(key);
  assert.ok(key.defaultPrevented);
  await tick();
  assert.deepEqual(ui.jump.opened, ['VariableVideoModule', 'A', 'B', 'C', 'D', 'E']);
});
