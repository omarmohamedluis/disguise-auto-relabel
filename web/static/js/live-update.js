const GUI = 'subsystem:GuiSystem';
const nonAscii = /[^\x00-\x7f]/;

// A raw Windows byte string can invalidate the whole WebSocket text frame.
// Convert only the byte strings that aren't already valid UTF-8.
function safeText(expression) {
  return "(lambda v: v.decode('cp1252','replace') if isinstance(v,bytes) and " +
    "u'\\ufffd' in v.decode('utf-8','replace') else v)(" + expression + ')';
}

// Live Update sends the complete subscription list after each change. Keep the
// requested paths distinct from the IDs already acknowledged by Designer.
export class LiveUpdate {
  constructor(designer, { onOpen, onClose, onValue, onError }) {
    this.designer = designer;
    this.wanted = new Map();
    this.byId = new Map();
    this.removing = new Set();
    this.queue = [];
    this.inFlight = 0;
    this.socket = new WebSocket(designer.wsUrl);
    this.socket.onopen = onOpen;
    this.socket.onclose = onClose;
    this.socket.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.subscriptions || msg.error || msg.propertyPathError) {
          if (this.inFlight) this.inFlight--;
          if (msg.subscriptions) this.updateIds(msg.subscriptions);
          this.flush();
        }
        for (const change of msg.valuesChanged || []) {
          const sub = this.byId.get(change.id);
          if (!sub) continue;
          if (change.error) onError(change.error, sub);
          else onValue(sub.uid, sub.prop, change.value);
        }
        if (msg.error || msg.propertyPathError) onError(msg.error || msg.propertyPathError);
      } catch (error) {
        onError(error.message);
      }
    };
  }

  send(message) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  // Designer can drop frames during a burst of track subscriptions. Each
  // subscribe/unsubscribe response returns the updated subscription list.
  queueRequest(message, uid) {
    this.queue.push({ message, uid });
    this.flush();
  }

  flush() {
    while (this.queue.length && this.inFlight < 2) {
      this.inFlight++;
      this.send(this.queue.shift().message);
    }
  }

  subscribe(uid, fields, frequency) {
    if (!uid || this.wanted.has(uid)) return;
    this.wanted.set(uid, fields);
    const object = uid === GUI ? GUI : `getByUID(${uid})`;
    const configuration = { updateFrequencyMs: frequency };
    const send = properties => this.queueRequest({ subscribe: { object, properties, configuration } }, uid);
    // Keep requests small. Long Python expressions can otherwise arrive as
    // fragmented JSON in Designer when a template subscribes to many fields.
    let batch = [];
    let size = 0;
    for (const property of fields.keys()) {
      const length = JSON.stringify(property).length + 1;
      if (batch.length && size + length > 800) {
        send(batch);
        batch = [];
        size = 0;
      }
      batch.push(property);
      size += length;
    }
    if (batch.length) send(batch);
  }

  watchGui() {
    this.subscribe(GUI, new Map([['object.track', 'guiTrack']]), 250);
  }

  watchTrack(uid) {
    this.subscribe(
      uid,
      new Map([
        ['object.layers', 'layers'],
        [safeText('object.description'), 'description'],
      ]),
      500
    );
  }

  watchLayer(layer, extraFields) {
    if (this.wanted.has(layer.uid)) return;
    const namePath = nonAscii.test(layer.name) ? safeText('object.name') : 'object.name';
    const fields = new Map([[namePath, 'name']]);
    const add = (field, prop) => fields.set(safeText(this.designer.valueExpression(field)), prop);
    if (layer.hasVideo) add('video', 'video');
    if (layer.hasMapping) add('mapping', 'mapping');
    for (const field of extraFields) {
      if (layer.fields[field]?.readable) add(field, 'f:' + field);
    }
    this.subscribe(layer.uid, fields, 250);
  }

  unsubscribe(uid) {
    this.wanted.delete(uid);
    this.queue = this.queue.filter(request => request.uid !== uid);
    const ids = [];
    for (const [id, sub] of this.byId) {
      if (sub.uid === uid) ids.push(id);
    }
    this.removeIds(ids);
  }

  removeIds(ids) {
    if (!ids.length) return;
    for (const id of ids) {
      this.byId.delete(id);
      this.removing.add(id);
    }
    this.queueRequest({ unsubscribe: { ids } });
  }

  updateIds(subscriptions) {
    this.byId.clear();
    const removing = new Set();
    const stale = [];
    for (const { id, objectPath, propertyPath } of subscriptions) {
      if (this.removing.has(id)) {
        removing.add(id);
        continue;
      }
      const uid = objectPath === GUI ? GUI : /^getByUID\((0x[0-9a-f]+)\)$/i.exec(objectPath)?.[1].toLowerCase();
      const prop = this.wanted.get(uid)?.get(propertyPath);
      if (prop) this.byId.set(id, { uid, prop, writable: propertyPath === 'object.name' });
      else stale.push(id); // Track changed before the subscription was acknowledged.
    }
    this.removing = removing;
    this.removeIds(stale);
  }

  rename(uid, value) {
    if (!this.designer.profile.liveRename || nonAscii.test(value)) return false;
    for (const [id, sub] of this.byId) {
      if (sub.uid === uid && sub.writable) return this.send({ set: [{ id, value }] });
    }
    return false;
  }

  close() {
    this.socket.onclose = null;
    this.socket.onmessage = null;
    this.socket.onopen = null;
    this.socket.close();
  }
}
