export const BUILTIN = ['video', 'mapping', 'module'];

export function parseTemplate(tpl) {
  const parts = [];
  const re = /\{([^{}]+)\}/g;
  let last = 0,
    m;
  while ((m = re.exec(tpl))) {
    parts.push({ lit: tpl.slice(last, m.index) });
    let body = m[1].trim(),
      dec = null;
    const dm = /^(.*?):(\d)$/.exec(body);
    if (dm) {
      body = dm[1].trim();
      dec = Number(dm[2]);
    }
    parts.push({ tok: body, dec });
    last = re.lastIndex;
  }
  parts.push({ lit: tpl.slice(last) });
  return parts;
}
export function templateFields(tpl) {
  const out = [];
  parseTemplate(tpl).forEach(p => {
    if (p.tok && !BUILTIN.includes(p.tok) && !out.includes(p.tok)) out.push(p.tok);
  });
  return out;
}
function stripExt(name) {
  const m = /^(.*)\.([A-Za-z0-9]{1,5})$/.exec(name);
  return m ? m[1] : name;
}
function fmtNumber(n, dec) {
  if (dec != null) return n.toFixed(dec);
  return String(Math.round(n * 1000) / 1000);
}
export function fmtField(info, dec) {
  if (!info || info.value == null || info.value === '') return '';
  const v = info.value;
  if (typeof v === 'number') {
    const opts = info.options || [];
    if (opts.length && Number.isInteger(v) && v >= 0 && v < opts.length) return String(opts[v]);
    return fmtNumber(v, dec);
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
export function moduleLabel(layer) {
  return (layer.moduleUserName || layer.module || '').trim().replace(/(?:\s*module|\s+layer)$/i, '');
}

function tokenValue(L, tok, dec, stripExtension) {
  if (tok === 'video') return L.hasVideo && L.video ? (stripExtension ? stripExt(L.video) : L.video) : '';
  if (tok === 'mapping') return L.hasMapping ? L.mapping || '' : '';
  if (tok === 'module') return moduleLabel(L);
  const value = fmtField(L.fields && L.fields[tok], dec);
  return stripExtension && (tok === 'track' || tok === 'bitmap') ? stripExt(value) : value;
}
// Literal text made only of spaces and separator punctuation (" | ", " @ ", " - ") is a joiner:
// it appears only between two present values. Anything else ("[", "] ", "v") is structural
// and always stays. The whole name is empty when no token has a value.
const SEP_RE = /^[\s|\-_\/\\,:;@.~+&*#]*$/;
export function desiredName(L, settings) {
  const parts = parseTemplate(settings.template);
  let out = '',
    any = false;
  for (let i = 1; i < parts.length - 1; i += 2) {
    const lit = i === 1 ? '' : parts[i - 1].lit; // the leading literal is added as the prefix below
    const v = tokenValue(L, parts[i].tok, parts[i].dec, settings.stripExt);
    if (!v) {
      if (!SEP_RE.test(lit)) out += lit;
      continue;
    }
    if (any || !SEP_RE.test(lit)) out += lit;
    out += v;
    any = true;
  }
  if (!any) return '';
  return (parts[0].lit + out + parts[parts.length - 1].lit).replace(/\s+/g, ' ').trim();
}
