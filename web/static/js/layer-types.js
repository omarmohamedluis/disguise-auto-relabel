import { moduleLabel, templateFields } from './template.js';

export const SETTINGS_KEY = 'autoRelabel.settings.v3';

const oldVideoTemplate = '{video} | {mapping}';

// Start with the controls that distinguish a layer. Only fields exposed by
// this Designer version can be suggested or used in an automatic template.
const preferred = {
  AudioModule: ['track', 'output', 'volume', 'balance', 'mode'],
  WebModule: ['bookmark', 'mapping', 'Command', 'width', 'height'],
  BitmapModule: ['bitmap', 'mapping', 'size', 'rotation'],
  BitmapMoveModule: ['bitmap', 'mapping', 'scale'],
  TextModule: ['font', 'mapping', 'fontSize'],
  TrackModule: ['refTrack', 'playMode', 'tTrackStart'],
  TrackJumpModule: ['cue', 'play mode'],
  CameraControlModule: ['camera', 'command'],
  CameraCutControl: ['mrSet', 'selectedResource', 'indirectionController'],
  AnimateCamera: ['camera', 'view angle', 'distance from pivot'],
  AnimateCamera2: ['camera', 'position', 'camera locked'],
  OscControlModule: ['osc device', 'command', 'variable 1'],
  DmxControlModule: ['mapping', 'dmx command 1', 'value 1'],
  DmxShareModule: ['mapping', 'output', 'enable blackout'],
  MidiNoteModule: ['device', 'channel', 'note', 'velocity'],
  MtcModule: ['iDevice', 'type', 'play mode'],
  MDCModule: ['controlDevice', 'powerControl', 'panelControl'],
  ScreenPositionModule: ['config', 'axes', 'master'],
  SceneAnimationModule: ['mesh', 'mode', 'speed'],
  StageRenderModule: ['renderLayer', 'mapping', 'brightness'],
  TrackingMarkerModule: ['markerImage', 'mapping', 'markerSize'],
  TwoPoint5DModule: ['asset', 'mapping', 'mode'],
  LutModule: ['lutfile', 'mapping', 'brightness'],
  CDLModule: ['cdl', 'mapping', 'brightness'],
  RGBColourModule: ['red', 'green', 'blue'],
  FadeModule: ['group 0', 'fade 0', 'brightness'],
  ComposeModule: ['mapping', 'source 1', 'source 2'],
  ChromaKeyModule: ['mapping', 'colourCutoff', 'colourFeathering'],
  ColourAdjustModule: ['mapping', 'ccBrightness', 'ccContrast'],
  ChannelRouterModule: ['mapping', 'rComponent', 'gComponent'],
  FilmicGrainModule: ['mapping', 'grainAmount', 'grainLuma'],
  PongModule: ['mapping', 'ballSpeed', 'batSpeed'],
  StrobeModule: ['mapping', 'rate', 'brightness'],
  TimecodeReadoutModule: ['mapping', 'display', 'size'],
};

const common = [
  'video', 'track', 'bookmark', 'bitmap', 'refTrack', 'target', 'presets', 'mapping',
  'control device', 'command', 'variable', 'request', 'trigger', 'label', 'gridMode',
  'speed', 'type', 'angle', 'radius', 'size', 'strength', 'mode', 'effect', 'drywetblend',
  'sharpness', 'blur amount', 'repeats', 'zoom', 'timing', 'step', 'uvEncoding',
  'playbackMode', 'endPointBehaviour', 'brightness', 'blendMode',
];

export function typeId(layer) {
  // Display names can change or coincide. Designer's class name is the persistent key.
  return layer.module || 'Layer';
}

export function readSettings(get, onReadError) {
  function read(key) {
    try {
      return JSON.parse(get(key));
    } catch {
      onReadError?.();
      return null;
    }
  }
  const saved = read(SETTINGS_KEY);
  if (saved?.templates) return migrateGlobal(saved);
  let previous = read('autoRelabel.settings.v2');
  if (!previous) {
    const old = read('autoRelabel.settings.v1');
    if (old) {
      const parts = [];
      if (old.useVideo !== false) parts.push('{video}');
      if (old.useMapping !== false) parts.push('{mapping}');
      if (old.order === 'mv') parts.reverse();
      previous = { ...old, template: parts.join(old.sep ?? ' | ') || oldVideoTemplate };
    }
  }
  return migrateGlobal({
    enabled: previous?.enabled ?? true,
    stripExt: previous?.stripExt ?? true,
    legacy: previous?.template,
    templates: {},
  });
}

function migrateGlobal(settings) {
  // A pre-tab template belonged to Video. Never inherit it on unrelated types.
  const { legacy, ...current } = settings;
  if (legacy && legacy !== oldVideoTemplate) {
    for (const id of ['VariableVideoModule', 'VideoModule']) {
      if (!current.templates[id]) current.templates[id] = { template: legacy, stripExt: current.stripExt };
    }
  }
  return current;
}

export function profileFor(settings, type) {
  const saved = settings.templates[type.id];
  return {
    template: saved?.template ?? type.defaultTemplate,
    stripExt: saved?.stripExt ?? settings.stripExt,
  };
}

export function fieldPlan(settings, types) {
  const byType = new Map();
  for (const [id, type] of types) {
    byType.set(id, templateFields(profileFor(settings, type).template));
  }
  // Custom templates are already known even before a type first appears.
  for (const [id, saved] of Object.entries(settings.templates)) {
    if (!byType.has(id) && saved.template != null) byType.set(id, templateFields(saved.template));
  }
  return byType;
}

function makeType(id, label, fields, count = 0) {
  const available = [...fields.values()].filter(f => f.readable && f.name !== 'module');
  const names = new Set(available.map(f => f.name).sort());
  const resources = [...names].filter(name => fields.get(name).kind === 'resource' && name !== 'palette');
  const order = [...(preferred[id] || []), ...common, ...resources, ...names];
  const ranked = [...new Set(order)].filter(name => names.has(name));
  const quick = [...ranked.slice(0, 3), 'module', ...ranked.slice(3, 5)];
  const defaultTemplate = quick.slice(0, 3).map(name => '{' + name + '}').join(' | ');
  return { id, label, fields, count, defaultTemplate, quick };
}

export function layerTypes(layers, catalog = {}) {
  const types = new Map();
  for (const layer of layers) {
    const id = typeId(layer);
    if (!types.has(id)) {
      const fields = new Map(Object.values(catalog[layer.module || ''] || {}).map(f => [f.name, f]));
      types.set(id, { label: moduleLabel(layer) || id, fields, count: 0 });
    }
    const type = types.get(id);
    type.count++;
    for (const token of ['video', 'mapping']) {
      if ((token === 'video' ? layer.hasVideo : layer.hasMapping) && !type.fields.has(token)) {
        type.fields.set(token, { name: token, userName: token, kind: 'resource', readable: true });
      }
    }
  }
  for (const [id, type] of types) {
    types.set(id, makeType(id, type.label, type.fields, type.count));
  }
  return types;
}

export function tabTypes(onTrack, extraTypes) {
  const types = new Map(onTrack);
  for (const entry of extraTypes) {
    if (types.has(entry.module)) continue;
    const fields = new Map(Object.entries(entry.fields || {}).map(([name, kind]) =>
      [name, { name, kind, userName: name, readable: kind !== 'unknown' && kind !== 'string' }]
    ));
    types.set(entry.module, makeType(entry.module, moduleLabel(entry) || entry.module, fields));
  }
  const labels = new Map();
  const tabs = [...types.values()].map(type => ({ ...type }));
  for (const type of tabs) {
    const same = labels.get(type.label);
    if (same) {
      same.label = same.id;
      type.label = type.id;
    }
    labels.set(type.label, type);
  }
  const priority = type => type.count ? (type.id === 'VariableVideoModule' ? 0 : 1) : 2;
  return tabs.sort((a, b) => priority(a) - priority(b) || a.label.localeCompare(b.label));
}

export function tokensFor(type) {
  const { quick } = type;
  const available = [...type.fields.values()].filter(f => f.readable);
  const more = available.filter(f => !quick.includes(f.name))
    .sort((a, b) => a.userName.localeCompare(b.userName));
  return { quick, more };
}
