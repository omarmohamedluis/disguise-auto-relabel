const TAG = '[AUTO-RELABEL]';
const methods = { warn: 'warn', err: 'error', debug: 'debug' };

export const onOff = enabled => enabled ? 'on' : 'off';

export function quote(value) {
  const text = String(value ?? '');
  return JSON.stringify(text.length > 140 ? text.slice(0, 139) + '…' : text);
}

export function createLogger(panel) {
  const recent = new Map();
  const timers = new Map();

  function log(message, level = 'info') {
    // Keep multi-line Python errors and long project values to one readable entry.
    const text = String(message).replace(/[\r\n]+/g, ' ').slice(0, 500);
    if (level === 'err' || level === 'warn') {
      // A broken connection or storage failure may recur on every poll or keystroke.
      const key = level + text;
      const now = Date.now();
      if (recent.get(key) > now) return;
      if (recent.size >= 50) recent.delete(recent.keys().next().value);
      recent.set(key, now + 15000);
    }

    console[methods[level] || 'log'](TAG + ' ' + text);
    if (level === 'debug') return;
    const line = document.createElement('div');
    line.className = level;
    line.textContent = new Date().toTimeString().slice(0, 8) + '  ' + text;
    panel.appendChild(line);
    while (panel.childElementCount > 200) panel.removeChild(panel.firstChild);
    panel.scrollTop = panel.scrollHeight;
  }

  // Typing and continuous field changes only log the last value for each key.
  log.later = (key, message, level, delay = 400) => {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      log(message, level);
    }, delay));
  };
  return log;
}
