# Shared Designer module (Python 2.7, ASCII). The loader appends the chosen
# adapter and reader before registering the complete module.
from d3 import *

UID_MASK = 0xFFFFFFFFFFFFFFFF

# Field kinds we never sample: reading KeyString values natively crashes Designer.
UNSAFE_KINDS = ('string', 'unknown')


def _hex_uid(uid):
    """Turn a d3 uid (signed long) into the 0x... form Live Update accepts."""
    try:
        n = int(str(uid).rstrip('Ll'), 0)
    except Exception:
        return ''
    return '0x%x' % (n & UID_MASK)


def _u(x):
    """Best-effort unicode conversion of a d3 string value."""
    # Designer may return Windows byte strings (e.g. 0xf1) or UTF-8.
    # Avoid an implicit ASCII decode: Designer reports even caught decode errors.
    if isinstance(x, bytes):
        decoded = x.decode('utf-8', 'replace')
        return x.decode('cp1252', 'replace') if u'\ufffd' in decoded else decoded
    try:
        return unicode(x)
    except Exception:
        pass
    try:
        return str(x).decode('utf-8')
    except Exception:
        pass
    try:
        return str(x)
    except Exception:
        return u''


def _field_kind(f):
    """Classify a FieldSequence by its first key's class (safe to read), else by typeName."""
    try:
        seq = f.sequence
        n = seq.nKeys()
        if n and n > 0:
            kn = type(seq.key(0)).__name__
            if kn == 'KeyFloat':
                return 'float'
            if kn == 'KeyResource' or kn == 'KeyAsKeyContainer':
                return 'resource'
            if kn == 'KeyString':
                return 'string'
            return kn.lower()
    except Exception:
        pass
    try:
        tn = _u(f.typeName).lower()
        if 'string' in tn or 'text' in tn:
            return 'string'
        if 'float' in tn:
            return 'float'
        if tn:
            return tn
    except Exception:
        pass
    return 'unknown'


def _plain(value):
    """Convert the displayed value to a JSON-safe number or unicode string."""
    v = _display_value(value)
    if v is None:
        return None
    if isinstance(v, (int, long, float)):
        return float(v)
    return _u(v)


def _field_value(layer, name):
    """Sample one field at the layer start. None if the layer has no such field.

    Always use field sequences. Direct mapping access can crash Designer."""
    try:
        f = layer.findSequence(name)
    except Exception:
        f = None
    if f is None:
        return None
    kind = _field_kind(f)
    info = {'kind': kind, 'readable': kind not in UNSAFE_KINDS, 'value': None, 'options': []}
    if not info['readable']:
        return info
    try:
        opts = f.options()
        info['options'] = [_u(opts[i]) for i in range(len(opts))]
    except Exception:
        pass
    try:
        info['value'] = _plain(_read_value(f, float(layer.tStart)))
    except Exception:
        pass
    return info


def _find_track(track_uid_hex):
    if track_uid_hex:
        tracks = resourceManager.allResources(Track)
        for i in range(len(tracks)):
            t = tracks[i]
            try:
                if _hex_uid(t.uid) == track_uid_hex:
                    return t
            except Exception:
                pass
        # A stale UID must never redirect a write to the current GUI track.
        return None
    try:
        return _current_track()
    except Exception:
        return None


def _leaf_layers(track):
    """All content layers of a track, groups unwrapped. Iterates by index on purpose."""
    out = []
    layers = track.layers
    for i in range(len(layers)):
        try:
            leaves = layers[i].getLeafLayers()
        except Exception:
            leaves = [layers[i]]
        for j in range(len(leaves)):
            out.append(leaves[j])
    return out


def _catalog_fields(layer):
    """The same field name can have different types on different modules."""
    catalog = {}
    fields = getattr(layer, 'fields', [])
    for i in range(len(fields)):
        try:
            f = fields[i]
            name = _u(f.name)
            if name:
                kind = _field_kind(f)
                catalog[name] = {'name': name, 'userName': _u(getattr(f, 'userName', '')) or name,
                                 'kind': kind, 'readable': kind not in UNSAFE_KINDS}
        except Exception:
            pass
    return catalog


def _unavailable(info):
    # Older metadata interfaces may not provide these predicates.
    for key in ('isDerogated', 'isRestricted'):
        check = getattr(info, key, None)
        if check and (not callable(check) or check()):
            return True
    return False


def _declared_fields(cls):
    """Develop only. Inspect metadata without constructing a module or reading any values."""
    fields = {}
    for parent in reversed(cls.__mro__):
        if not issubclass(parent, Module):
            continue
        info = getattr(parent, '_classInfo', None)
        if info is None or _unavailable(info):
            continue
        for i in range(len(info.fields)):
            try:
                f = info.fields[i]
                if _unavailable(f):
                    continue
                if not any(type(f.attrs[j]).__name__ == 'MappedTypeAttribute'
                           for j in range(len(f.attrs))):
                    continue
                name = _u(f.undecoratedName)
                kind = f.type.__name__
                if kind in ('float', 'int', 'bool', 'long'):
                    fields[name] = 'float'
                elif kind in ('Vec2', 'Vec3', 'Colour'):
                    axes = {'Vec2': 'xy', 'Vec3': 'xyz', 'Colour': 'rgba'}[kind]
                    for axis in axes:
                        fields[name + '.' + axis] = 'float'
                elif issubclass(f.type, Resource):
                    fields[name] = 'resource'
            except Exception:
                continue
        for i in range(len(info.attrs)):
            removed = getattr(info.attrs[i], 'removeFields', [])
            for j in range(len(removed)):
                for name in list(fields):
                    if name.split('.')[0] == removed[j]:
                        del fields[name]
    return fields


def list_layer_types():
    """Enumerate registered module classes, including descendants such as VariableVideoModule."""
    types = {}
    pending = list(Module.__subclasses__())
    while pending:
        cls = pending.pop()
        key = _u(cls.__name__)
        if key in types:
            continue
        pending.extend(cls.__subclasses__())
        info = getattr(cls, '_classInfo', None)
        if info is not None and _unavailable(info):
            continue
        entry = {'module': key, 'moduleUserName': _u(getattr(cls, '__username__', '')) or key,
                 'fields': {}}
        types[key] = entry
        try:
            entry['fields'] = _declared_fields(cls)
        except Exception:
            pass  # Older versions may expose the class without field metadata.
    return {'ok': True, 'types': list(types.values())}


def _current_uid():
    try:
        return _hex_uid(_current_track().uid)
    except Exception:
        return ''


def list_tracks():
    """All non-trashed tracks plus the uid of the track open in the GUI."""
    rows = []
    tracks = resourceManager.allResources(Track)
    for i in range(len(tracks)):
        t = tracks[i]
        try:
            if str(t.path).lower().startswith('trash/'):
                continue
            rows.append({'uid': _hex_uid(t.uid), 'name': _u(t.description)})
        except Exception:
            pass
    return {'ok': True, 'tracks': rows, 'current': _current_uid()}


def snapshot(track_uid_hex, field_names, by_type=None):
    """Read only the fields used by each module's template, plus video and mapping."""
    requested = dict(by_type or [])
    track = _find_track(track_uid_hex)
    if track is None:
        return {'ok': False, 'error': 'No track found'}
    rows = []
    catalog = {}
    leaves = _leaf_layers(track)
    for i in range(len(leaves)):
        l = leaves[i]
        try:
            try:
                module_type = _module_type(l)
            except Exception:
                module_type = None
            mod = _u(getattr(module_type, '__name__', ''))
            muser = _u(getattr(module_type, '__username__', ''))
            if mod not in catalog:
                catalog[mod] = _catalog_fields(l)
            video = _field_value(l, 'video')
            mapping = _field_value(l, 'mapping')
            fields = {}
            for name in requested.get(mod, field_names):
                fv = _field_value(l, name)
                if fv is not None:
                    fields[name] = fv
            rows.append({
                'uid': _hex_uid(l.uid),
                'name': _u(l.name),
                'module': mod,
                'moduleUserName': muser,
                'hasVideo': bool(video and video['readable']),
                'hasMapping': bool(mapping and mapping['readable']),
                'video': (video or {}).get('value') or u'',
                'mapping': (mapping or {}).get('value') or u'',
                'fields': fields,
                'tStart': float(l.tStart),
            })
        except Exception:
            pass
    return {
        'ok': True,
        'track': {'uid': _hex_uid(track.uid), 'name': _u(track.description)},
        'layers': rows,
        'fieldCatalog': catalog,
    }


def _assign_name(layer, new_name):
    try:
        layer.name = new_name
        return True
    except Exception:
        pass
    try:
        layer.name = new_name.encode('utf-8')
        return True
    except Exception:
        return False


def rename_many(track_uid_hex, items, follow_gui=False):
    """Apply [layer UID, expected name, new name] rows in a single short batch."""
    # GUI events can arrive after a queued write. Check again at the point of mutation.
    if follow_gui and (not track_uid_hex or _current_uid() != track_uid_hex):
        return {'ok': False, 'error': 'Active track changed in Designer'}
    track = _find_track(track_uid_hex)
    if track is None:
        return {'ok': False, 'error': 'No track found'}
    by_uid = {_hex_uid(layer.uid): layer for layer in _leaf_layers(track)}
    results = []
    changed = False
    for uid, expected, name in items:
        layer = by_uid.get(uid)
        if not uid or layer is None:
            results.append({'uid': uid, 'ok': False, 'error': 'Layer not found'})
            continue
        old = _u(layer.name)
        if old == name:
            ok = True
        elif old != expected:
            results.append({'uid': uid, 'ok': False, 'name': old, 'error': 'Name changed in Designer'})
            continue
        else:
            markDirty(layer)
            ok = _assign_name(layer, name)
            changed = changed or ok
        back = _u(layer.name)
        results.append({'uid': uid, 'ok': ok and back == name, 'old': old, 'name': back})
    if changed:
        track.saveOnDelete()
    return {'ok': True, 'results': results}
