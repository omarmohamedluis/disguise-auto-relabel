const MODULE = 'auto_relabel';
const scripts = new URL('../../../scripts/', import.meta.url);

function versionNumber(value) {
  if (
    !['number', 'string'].includes(typeof value) ||
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw new Error('Invalid Designer version in project status.');
  }
  return Number(value);
}

// Compare components, so r34.10 sorts after r34.4. Hotfixes share the same adapter.
export function selectProfile(version, profiles) {
  const major = versionNumber(version?.major);
  const minor = versionNumber(version?.minor);
  function atLeast(bound) {
    const [a, b] = bound.split('.').map(versionNumber);
    return major > a || (major === a && minor >= b);
  }
  if (!atLeast('30.7')) {
    throw new Error('is this a 4x4? ... come on... update to 30.7 or grater to use the tool');
  }
  const matches = profiles.filter(p => atLeast(p.from) && (p.until == null || !atLeast(p.until)));
  if (matches.length !== 1) {
    throw new Error(
      `Designer r${major}.${minor} has ${matches.length ? 'overlapping profiles' : 'no compatible profile'} in scripts/versions.json.`
    );
  }
  return matches[0];
}

async function readFile(path) {
  const response = await fetch(new URL(path, scripts), { cache: 'no-store' });
  if (!response.ok) throw new Error(`Cannot load scripts/${path} (HTTP ${response.status}).`);
  const source = (await response.text()).trim();
  if (!source || source.startsWith('<')) throw new Error(`Invalid file scripts/${path}.`);
  return source;
}

async function request(base, path, data) {
  const options = data
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }
    : { cache: 'no-store' };
  const response = await fetch(base + path, options);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || (body.status && body.status.code !== 0)) {
    const reason = body?.status?.message || `HTTP ${response.status}`;
    throw new Error(`${path} — ${reason}${body?.pythonLog ? ' ' + body.pythonLog.trim() : ''}`);
  }
  return body;
}

function pyStr(s) {
  // Python unicode literal with everything outside printable ASCII escaped.
  // Non-ASCII bytes in script source have crashed Designer, so never send them raw.
  let out = "u'";
  for (const ch of String(s == null ? '' : s)) {
    const c = ch.codePointAt(0);
    if (ch === "'" || ch === '\\') out += '\\' + ch;
    else if (c < 32 || c > 126)
      out += c > 0xffff ? '\\U' + c.toString(16).padStart(8, '0') : '\\u' + c.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + "'";
}

function pyArg(value) {
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return Array.isArray(value) ? '[' + value.map(pyArg).join(', ') + ']' : pyStr(value);
}

// Live Update evaluates expressions outside the registered module. Share the
// exact Python reader with snapshot() so the two paths sample the same field.
function liveExpression(reader, display, field) {
  const sample = `(${reader})(f, t)`;
  return `(lambda f, t: None if f is None else (${display})(${sample}))(object.findSequence(${pyStr(field)}), object.tStart)`;
}

export async function connectDesigner(director, onVersion = () => {}) {
  const base = `http://${director}/api/session/`;
  const status = await request(base, 'status/project');
  const version = status.result?.version;
  const label = `r${versionNumber(version?.major)}.${versionNumber(version?.minor)}.${versionNumber(version?.hotfix ?? 0)}`;
  onVersion(label);
  const profile = selectProfile(version, JSON.parse(await readFile('versions.json')));
  const [common, display, adapter, reader] = await Promise.all([
    readFile('auto_relabel.py'),
    readFile('display_value.py'),
    readFile(`${profile.folder}/adapter.py`),
    readFile(`${profile.folder}/reader.py`),
  ]);
  const contents = [common, adapter, `_display_value = (${display})`, `_read_value = (${reader})\n`].join(
    '\n\n'
  );
  if (/[^\x00-\x7f]/.test(contents)) throw new Error('Designer Python scripts must use ASCII.');
  await request(base, 'python/registermodule', { moduleName: MODULE, contents });

  // One Python request in flight per session, including after a failed call.
  let queue = Promise.resolve();
  let active = true;
  function call(method, ...args) {
    const run = queue.then(async () => {
      if (!active) throw new Error('Session closed.');
      const script = `return ${method}(${args.map(pyArg).join(', ')})`;
      const body = await request(base, 'python/execute', { moduleName: MODULE, script });
      if (!active) throw new Error('Session closed.');
      let result = body.returnValue;
      for (let i = 0; i < 2 && typeof result === 'string'; i++) result = JSON.parse(result);
      if (!result?.ok) throw new Error(result?.error || `Invalid response from ${method}`);
      return result;
    });
    queue = run.catch(() => {});
    return run;
  }

  return {
    profile,
    projectPath: status.result.projectPath || '',
    wsUrl: `ws://${director}/api/session/liveupdate`,
    valueExpression: field => liveExpression(reader, display, field),
    tracks: () => call('list_tracks'),
    layerTypes: () => call('list_layer_types'),
    snapshot: (uid, fields, byType = []) => call('snapshot', uid, fields, byType),
    rename: (uid, items, followGui = false) => call('rename_many', uid, items, followGui),
    close: () => {
      active = false;
    },
  };
}
