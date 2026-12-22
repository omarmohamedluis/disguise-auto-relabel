import { parseTemplate, templateFields } from './template.js';
import { tabTypes, profileFor, tokensFor } from './layer-types.js';
import { onOff, quote } from './log.js';

const IGNORED = '@ignored';

export function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  );
}

export function createTemplatePanel(settings, onEdit, render, log) {
  const $ = id => document.getElementById(id);
  const el = Object.fromEntries([
    'types', 'jump', 'editor', 'typeInfo', 'template', 'tokens', 'insert',
    'stripExt', 'stripLabel', 'stripText', 'tplerr',
  ].map(id => [id, $(id)]));
  let types = [];
  let active;
  let previous;

  function validate() {
    const tpl = el.template.value;
    if ((tpl.match(/\{/g) || []).length !== (tpl.match(/\}/g) || []).length) {
      el.tplerr.textContent = 'Unbalanced braces in template.';
      return false;
    }
    if (!parseTemplate(tpl).some(p => p.tok)) {
      el.tplerr.textContent = 'Template has no tokens; nothing would be renamed.';
      return false;
    }
    const names = templateFields(tpl);
    const missing = names.filter(f => active.fields.size && !active.fields.has(f));
    const unsafe = names.filter(f => active.fields.has(f) && !active.fields.get(f).readable);
    const warnings = [];
    if (missing.length) warnings.push('Unknown fields for ' + active.label + ': ' + missing.join(', '));
    if (unsafe.length) warnings.push('Unreadable fields: ' + unsafe.join(', '));
    el.tplerr.textContent = warnings.join('. ');
    return true;
  }

  function change() {
    if (el.editor.hidden) return;
    const { id, label } = active;
    const before = profileFor(settings, active);
    const value = { template: el.template.value, stripExt: el.stripExt.checked };
    const valid = validate();
    if (before.stripExt !== value.stripExt) log(label + ' · Strip extension ' + onOff(value.stripExt));
    if (before.template !== value.template) {
      const warning = el.tplerr.textContent;
      log.later('template:' + id, label + ' · Name template ' + quote(value.template) +
        (warning ? ' · ' + warning : ''), warning ? 'warn' : 'info');
    }
    onEdit(active, value, valid);
  }

  function insert(token) {
    if (!token || el.editor.hidden) return;
    const input = el.template;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.setRangeText(token, start, end, 'end');
    input.focus();
    log(active.label + ' · Inserted ' + quote(token), 'debug');
    change();
  }

  function select(id, focus = false) {
    active = types.find(t => t.id === id) || types.find(t => t.id === previous) || types[0];
    if (active && active.id !== IGNORED) previous = active.id;
    el.editor.hidden = !active || active.id === IGNORED;
    el.jump.hidden = types.length < 6;
    el.typeInfo.textContent = !active ? 'No layer types on this track. Enable Develop to configure templates.'
      : active.id === IGNORED ? 'Ignored layers keep their names. Unignore removes protection without renaming.'
      : active.count ? '' : 'No ' + active.label + ' layers on this track. Tokens come from Designer metadata.';
    el.types.innerHTML = types.map((type, i) => {
      const current = type === active;
      const ignored = type.id === IGNORED;
      const count = type.count ? '<small>' + type.count + '</small>' : '';
      return '<button role="tab" id="type-' + i + '" data-type="' + esc(type.id) +
        '" title="' + esc(ignored ? type.label : type.id) + '" aria-controls="' +
        (ignored ? 'layers' : 'editor') + '" aria-selected="' + current +
        '" tabindex="' + (current ? 0 : -1) + '">' + esc(type.label) + count + '</button>';
    }).join('');
    if (!active) return;
    const tab = el.types.querySelector('[aria-selected="true"]');
    if (tab) {
      if (!el.editor.hidden) el.editor.setAttribute('aria-labelledby', tab.id);
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (focus) tab.focus({ preventScroll: true });
    }
    el.jump.value = active.id;
    if (el.editor.hidden) return;
    const profile = profileFor(settings, active);
    if (el.template.value !== profile.template) el.template.value = profile.template;
    el.stripExt.checked = profile.stripExt;
    const media = ['video', 'track', 'bitmap'].find(name => active.fields.get(name)?.readable);
    el.stripLabel.hidden = !media;
    el.stripText.textContent = media ? 'Strip extension from {' + media + '}' : '';
    const { quick, more } = tokensFor(active);
    el.tokens.innerHTML =
      '<button data-token=" | " class="separator" title="Insert separator with spaces" aria-label="Insert vertical separator with spaces">|</button>' +
      quick.map(name => '<button data-token="{' + esc(name) + '}">{' + esc(name) + '}</button>').join('');
    el.insert.innerHTML = '<option value="">Insert token...</option>' +
      '<optgroup label="Main tokens">' + quick.map(name => '<option>{' + esc(name) + '}</option>').join('') +
      '</optgroup>' + (more.length ? '<optgroup label="Other fields">' + more.map(f => {
        const label = f.userName !== f.name ? f.userName + ' (' + f.name + ')' : f.name;
        return '<option value="{' + esc(f.name) + '}">' + esc(label) + ' [' + esc(f.kind) + ']</option>';
      }).join('') + '</optgroup>' : '');
    validate();
  }

  function choose(id, focus) {
    const previousId = active?.id;
    select(id, focus);
    if (active && active.id !== previousId) log('Selected tab ' + active.label + ' (' + active.count + ')');
    render();
  }

  el.types.addEventListener('click', event => {
    const tab = event.target.closest('[data-type]');
    if (tab) choose(tab.dataset.type, true);
  });
  el.types.addEventListener('keydown', event => {
    const index = types.indexOf(active);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: types.length - 1 }[event.key];
    if (next == null || !types.length) return;
    event.preventDefault();
    choose(types[(next + types.length) % types.length].id, true);
  });
  el.jump.addEventListener('change', () => choose(el.jump.value, false));
  el.template.addEventListener('input', change);
  el.stripExt.addEventListener('change', change);
  el.insert.addEventListener('change', () => {
    insert(el.insert.value);
    el.insert.value = '';
  });
  el.tokens.addEventListener('click', event => insert(event.target.closest('[data-token]')?.dataset.token));

  return {
    get selected() { return active?.id; },
    get label() { return active?.label; },
    get showingIgnored() { return active?.id === IGNORED; },
    refresh(onTrack, extraTypes, ignoredCount) {
      types = tabTypes(onTrack, extraTypes);
      if (ignoredCount) types.push({ id: IGNORED, label: 'Ignored', count: ignoredCount });
      el.jump.replaceChildren(...types.map(t => new Option(t.label, t.id)));
      select(active?.id);
    },
  };
}
