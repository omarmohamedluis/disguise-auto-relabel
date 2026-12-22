import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { connectDesigner, selectProfile } from '../web/static/js/designer.js';
import { LiveUpdate } from '../web/static/js/live-update.js';
import { desiredName } from '../web/static/js/template.js';
import { fieldPlan, readSettings, profileFor, layerTypes, tabTypes, SETTINGS_KEY } from '../web/static/js/layer-types.js';

const profiles = JSON.parse(await readFile(new URL('../scripts/versions.json', import.meta.url)));

test('adapter and string write boundaries use major/minor, ignoring hotfixes', () => {
  for (const [major, minor, folder, liveRename] of [
    [30, 7, 'r30.7-31.x', false],
    ['30', '8', 'r30.7-31.x', false],
    [31, 10, 'r30.7-31.x', false],
    [32, 0, 'r32.0+', false],
    [32, 2, 'r32.0+', false],
    [32, 3, 'r32.0+', true],
    [32, 10, 'r32.0+', true],
    [34, 4, 'r32.0+', true],
    [34, 5, 'r32.0+', true],
    [34, 10, 'r32.0+', true],
    [35, 0, 'r32.0+', true],
    [100, 0, 'r32.0+', true],
  ]) {
    const profile = selectProfile({ major, minor, hotfix: 8 }, profiles);
    assert.equal(profile.folder, folder);
    assert.equal(profile.liveRename, liveRename);
  }
  for (const [major, minor] of [
    [32, null],
    [NaN, 0],
  ]) {
    assert.throws(() => selectProfile({ major, minor }, profiles));
  }
  assert.throws(() => selectProfile({ major: 30, minor: 7 }, [...profiles, profiles[0]]));
});

function simulate(t, version, missing = '') {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, data: options.body && JSON.parse(options.body) });
    if (url.protocol === 'file:') {
      if (missing && url.pathname.endsWith(missing)) return new Response('missing', { status: 404 });
      return new Response(await readFile(url));
    }
    assert.equal(url.host, 'director:8080');
    return Response.json({ status: { code: 0 }, result: { version }, returnValue: '{"ok":true}' });
  });
  return calls;
}

for (const major of [30, 32, 34, 35]) {
  test('startup, reader and registration for r' + major, async t => {
    const minor = major === 30 ? 7 : 0;
    const calls = simulate(t, { major, minor, hotfix: 1 });
    const api = await connectDesigner('director:8080', label =>
      assert.equal(label, 'r' + major + '.' + minor + '.1')
    );
    assert.equal(calls[0].path, '/api/session/status/project');
    const registration = calls.at(-1);
    assert.equal(registration.path, '/api/session/python/registermodule');
    const { contents } = registration.data;
    assert.equal(contents.split('def snapshot(').length, 2);
    assert.match(contents, /from d3 import \*/);
    for (const source of [contents, api.valueExpression('pos.x')]) {
      assert.equal(source.includes('getSequencedValue('), major >= 32);
      assert.equal(source.includes('evalResource('), major < 32);
    }
    assert.equal(contents.includes('layer.moduleType'), major >= 32);
    await api.rename('0x1', [['0x2', 'Video', "Niño's"]]);
    assert.match(calls.at(-1).data.script, /Ni\\u00f1o\\'s/);
    await api.rename('0x1', [['0x2', 'Intro', 'Outro']], true);
    assert.match(calls.at(-1).data.script, /, True\)$/);
    api.close();
    await assert.rejects(api.tracks(), /Session closed/);
  });
}

test('older Designers show the upgrade message before loading any Python', async t => {
  for (const version of [{ major: 30, minor: 6, hotfix: 99 }, { major: 29, minor: 10 }]) {
    const calls = simulate(t, version);
    await assert.rejects(connectDesigner('director:8080'), {
      message: 'is this a 4x4? ... come on... update to 30.7 or grater to use the tool',
    });
    assert.ok(calls.every(call => !call.path.endsWith('.py') && !call.data));
    t.mock.restoreAll();
  }
});

test('bad versions and missing assets never register Python', async t => {
  for (const [version, missing] of [
    [null],
    [{ major: 35, minor: null }],
    [{ major: 32, minor: 3 }, 'adapter.py'],
  ]) {
    const calls = simulate(t, version, missing);
    await assert.rejects(connectDesigner('director:8080', () => {}));
    assert.ok(calls.every(call => !call.data));
    t.mock.restoreAll();
  }
});

test('subscriptions are idempotent and only supported versions set strings', t => {
  const sent = [];
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    send(data) {
      sent.push(JSON.parse(data));
    }
  };
  const profile = { liveRename: false };
  const live = new LiveUpdate({ profile }, {});
  const acknowledge = subscriptions => live.socket.onmessage({ data: JSON.stringify({ subscriptions }) });
  const layer = { uid: '0x2', fields: { text: { readable: false } } };
  live.watchLayer(layer, ['text']);
  live.watchLayer(layer, ['text']);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].subscribe.properties, ['object.name']);
  const list = [{ objectPath: 'getByUID(0x2)', propertyPath: 'object.name', id: 8 }];
  acknowledge(list);
  acknowledge(list);
  assert.equal(live.rename('0x2', 'Intro'), false);
  profile.liveRename = true;
  assert.equal(live.rename('0x2', 'Intro'), true);
  assert.deepEqual(sent[1], { set: [{ id: 8, value: 'Intro' }] });
  live.unsubscribe('0x2');
  assert.deepEqual(sent[2], { unsubscribe: { ids: [8] } });
  acknowledge([]);

  live.watchLayer({ ...layer, name: 'Señal' }, []);
  const [propertyPath] = sent.at(-1).subscribe.properties;
  assert.match(propertyPath, /cp1252/);
  acknowledge([{ id: 9, objectPath: 'getByUID(0x2)', propertyPath }]);
  assert.equal(live.rename('0x2', 'Intro'), false);

  const fields = new Map(Array.from({ length: 10 }, (_, n) => ['x'.repeat(300) + n, 'f:' + n]));
  const start = sent.length;
  live.subscribe('0x3', fields, 250);
  assert.equal(sent.length - start, 2);
  for (let i = start; i < sent.length; i++) acknowledge([]);
  assert.deepEqual(sent.slice(start).flatMap(m => m.subscribe.properties), [...fields.keys()]);
  assert.ok(sent.slice(start).every(m => JSON.stringify(m).length < 1000));

  live.subscribe('0x4', fields, 250);
  live.unsubscribe('0x4');
  live.watchTrack('0x5');
  const before = sent.length;
  acknowledge([]);
  acknowledge([]);
  assert.deepEqual(sent.slice(before).map(m => m.subscribe.object), ['getByUID(0x5)']);
});

test('{module} strips attached or spaced Module suffixes and preserves other words', () => {
  const settings = { template: '{module}' };
  for (const [name, expected] of [
    ['AudioModule', 'Audio'],
    ['VideoModule', 'Video'],
    ['WebModule', 'Web'],
    ['Media Server MODULE ', 'Media Server'],
    ['Video Layer', 'Video'],
    ['Player', 'Player'],
    ['Module Mixer', 'Module Mixer'],
  ]) {
    assert.equal(desiredName({ module: name }, settings), expected);
    assert.equal(desiredName({ module: 'Fallback', moduleUserName: name }, settings), expected);
  }
});

test('default templates use the first three readable suggestions on each type', () => {
  const tabs = tabTypes(new Map(), [
    { module: 'WebModule', fields: { width: 'float', mapping: 'resource', Command: 'resource', bookmark: 'resource' } },
    { module: 'BitmapModule', fields: { size: 'float', mapping: 'resource', bitmap: 'resource' } },
    { module: 'AudioModule', fields: { track: 'resource', output: 'unknown', volume: 'float', mode: 'float' } },
    { module: 'NewModule', fields: { custom: 'resource', caption: 'string', scale: 'float' } },
    { module: 'SimpleModule', fields: { trigger: 'float' } },
    { module: 'EmptyModule', fields: {} },
  ]);
  const defaults = Object.fromEntries(tabs.map(type => [type.id, type.defaultTemplate]));
  assert.equal(defaults.WebModule, '{bookmark} | {mapping} | {Command}');
  assert.equal(defaults.BitmapModule, '{bitmap} | {mapping} | {size}');
  assert.equal(defaults.AudioModule, '{track} | {volume} | {mode}');
  assert.equal(defaults.NewModule, '{custom} | {scale} | {module}');
  assert.equal(defaults.SimpleModule, '{trigger} | {module}');
  assert.equal(defaults.EmptyModule, '{module}');
  for (const type of tabs) {
    assert.equal(type.defaultTemplate, type.quick.slice(0, 3).map(n => '{' + n + '}').join(' | '));
    assert.ok(type.quick.every(n => n === 'module' || type.fields.get(n).readable));
  }
});

test('a saved global video template cannot leak into other defaults or override user templates', () => {
  const old = {
    legacy: 'Clip {video} {speed}', enabled: true, stripExt: true,
    templates: { WebModule: { template: 'Page {bookmark}', stripExt: false } },
  };
  const settings = readSettings(key => key === SETTINGS_KEY ? JSON.stringify(old) : null);
  const types = layerTypes([{ module: 'AudioModule' }, { module: 'WebModule' }], {
    AudioModule: {
      track: { name: 'track', readable: true, kind: 'resource' },
      output: { name: 'output', readable: false, kind: 'unknown' },
      volume: { name: 'volume', readable: true, kind: 'float' },
    },
  });
  assert.equal(profileFor(settings, types.get('AudioModule')).template, '{track} | {volume} | {module}');
  assert.deepEqual(profileFor(settings, types.get('WebModule')), old.templates.WebModule);
  assert.equal(settings.templates.VariableVideoModule.template, old.legacy);
  const plan = fieldPlan(settings, types);
  assert.deepEqual(plan.get('AudioModule'), ['track', 'volume']);
  assert.deepEqual(plan.get('WebModule'), ['bookmark']);
});

test('custom v2 settings migrate and independent type profiles survive a reload', () => {
  const old = { enabled: false, template: '[{module}] {brightness}', stripExt: false };
  const settings = readSettings(key => key.endsWith('.v2') ? JSON.stringify(old) : null);
  assert.equal(settings.enabled, false);
  const video = { id: 'VariableVideoModule' };
  assert.equal(profileFor(settings, video).template, old.template);
  settings.templates.AudioModule = { template: '{track}', stripExt: true };
  settings.templates.WebModule = { template: '{mapping}', stripExt: true };
  const restored = readSettings(key => key === SETTINGS_KEY ? JSON.stringify(settings) : null);
  assert.equal(profileFor(restored, video).stripExt, false);
  assert.equal(profileFor(restored, { id: 'AudioModule' }).template, '{track}');
  const byType = fieldPlan(restored, new Map());
  assert.deepEqual(byType.get('VariableVideoModule'), ['brightness']);
  assert.deepEqual(byType.get('AudioModule'), ['track']);
  assert.deepEqual(byType.get('WebModule'), []);
});

test('templates keep separators, extension settings and decimals', () => {
  const layer = {
    hasVideo: true,
    video: 'Intro.mov',
    hasMapping: true,
    mapping: 'LED',
    fields: { brightness: { value: 3 } },
  };
  const settings = { template: '{video} | {mapping} @ {brightness:1}', stripExt: true };
  assert.equal(desiredName(layer, settings), 'Intro | LED @ 3.0');
  layer.mapping = '';
  settings.stripExt = false;
  assert.equal(desiredName(layer, settings), 'Intro.mov @ 3.0');
});
