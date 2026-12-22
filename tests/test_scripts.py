"""Run with Python 2.7 or 3. No Designer session or project required."""
from __future__ import print_function
import json
import os
import sys
import types
import unittest


SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'scripts')


def source(*parts):
    with open(os.path.join(SCRIPTS, *parts)) as stream:
        return stream.read().strip()


class Fake(object):
    def __init__(self, **attrs):
        self.__dict__.update(attrs)


def fake_designer(version):
    d3 = types.ModuleType('d3')
    d3.dirty = []
    d3.markDirty = d3.dirty.append
    d3.Track = type('Track', (Fake,), {})
    video_module = type('VariableVideoModule', (Fake,), {'__username__': 'Video Layer'})

    def field(name, kind, value):
        key = type(kind, (object,), {})()
        seq = Fake(nKeys=lambda: 1, key=lambda i: key)
        f = Fake(name=name, sequence=seq, options=lambda: [])
        if kind == 'KeyString':
            return f
        if version >= (32, 0):
            f.getSequencedValue = lambda t: Fake(value=value)
        elif kind == 'KeyResource':
            seq.evalResource = lambda t: value
        else:
            f.eval = lambda t, ttl: value
        return f

    fields = [field('video', 'KeyResource', Fake(description='Intro.mov')),
              field('mapping', 'KeyResource', Fake(description='LED')),
              field('brightness', 'KeyFloat', 42.5), field('text', 'KeyString', None)]
    by_name = {f.name: f for f in fields}
    layer = Fake(name='Video 1', uid=-1, tStart=8, fields=fields, findSequence=by_name.get)
    if version >= (32, 0):
        layer.moduleType = video_module
    else:
        layer.module = video_module()
    track = d3.Track(uid=1, description='Main', path='objects/track/main.apx',
                     layers=[Fake(getLeafLayers=lambda: [layer])], saves=[])
    track.saveOnDelete = lambda: track.saves.append(True)
    d3.state = Fake()
    if version < (30, 8):
        d3.state.track = track
    else:
        d3.guisystem = Fake(track=track)
    d3.resourceManager = Fake(allResources=lambda cls: [track])
    return d3, track, layer


def load_module(version):
    d3, track, layer = fake_designer(version)
    sys.modules['d3'] = d3
    folder, = [p['folder'] for p in json.loads(source('versions.json'))
               if tuple(map(int, p['from'].split('.'))) <= version
               and (p.get('until') is None or version < tuple(map(int, p['until'].split('.'))))]
    code = '\n\n'.join([source('auto_relabel.py'), source(folder, 'adapter.py'),
                        '_display_value = (' + source('display_value.py') + ')',
                        '_read_value = (' + source(folder, 'reader.py') + ')'])
    module = types.ModuleType('auto_relabel')
    if sys.version_info[0] == 3:
        module.unicode, module.long = str, int
    eval(compile(code, 'auto_relabel', 'exec'), module.__dict__)
    return module, d3, track, layer


class ScriptsTest(unittest.TestCase):
    def test_layer_names_in_both_designer_byte_encodings(self):
        plugin, _, _, layer = load_module((34, 4))
        for value in (b'Se\xf1al', b'Se\xc3\xb1al', u'Se\u00f1al'):
            layer.name = value
            self.assertEqual(u'Se\u00f1al', plugin.snapshot('', [])['layers'][0]['name'])

    def test_snapshots(self):
        for version in [(30, 7), (30, 8), (32, 0), (32, 3), (34, 4), (35, 0)]:
            plugin, _, _, _ = load_module(version)
            self.assertEqual('0x1', plugin.list_tracks()['current'])
            result = plugin.snapshot('', ['brightness', 'text'])
            json.dumps(result)
            row, = result['layers']
            self.assertEqual('0xffffffffffffffff', row['uid'])
            self.assertEqual('VariableVideoModule', row['module'])
            self.assertEqual('Video Layer', row['moduleUserName'])
            self.assertEqual(('Intro.mov', 'LED'), (row['video'], row['mapping']))
            self.assertEqual(42.5, row['fields']['brightness']['value'])
            self.assertFalse(row['fields']['text']['readable'])

    def test_per_type_fields_do_not_mix(self):
        plugin, _, track, video = load_module((34, 4))
        audio_type = type('AudioModule', (Fake,), {'__username__': 'AudioModule'})
        audio = Fake(uid=22, name='Sound', moduleType=audio_type, fields=[video.fields[2]],
                     tStart=8, findSequence=video.findSequence)
        track.layers.append(Fake(getLeafLayers=lambda: [audio]))
        result = plugin.snapshot('', [], [['AudioModule', ['brightness']]])
        v, a = result['layers']
        self.assertNotIn('brightness', v['fields'])
        self.assertEqual(42.5, a['fields']['brightness']['value'])
        self.assertNotIn('video', result['fieldCatalog']['AudioModule'])
        self.assertTrue(result['fieldCatalog']['VariableVideoModule']['video']['readable'])

    def test_develop_discovers_nested_module_types_without_instantiation(self):
        plugin, _, _, _ = load_module((34, 4))
        plugin.Module = type('Module', (Fake,), {})
        parent = type('MediaModule', (plugin.Module,), {})
        child = type('VariableVideoModule', (parent,), {'__username__': 'VideoModule'})
        result = plugin.list_layer_types()
        names = {t['module']: t['moduleUserName'] for t in result['types']}
        self.assertEqual('VideoModule', names[child.__name__])
        self.assertIn('MediaModule', names)

    def test_follow_blocks_old_track_writes_but_allows_explicit_pins(self):
        for version in [(30, 7), (31, 0), (34, 4)]:
            plugin, d3, track, layer = load_module(version)
            gui = getattr(d3, 'guisystem', d3.state)
            item = ['0xffffffffffffffff', 'Video 1', 'Intro | LED']
            gui.track = Fake(uid=2)
            self.assertFalse(plugin.rename_many('0x1', [item], True)['ok'])
            self.assertEqual('Video 1', layer.name)
            self.assertEqual([], d3.dirty)
            self.assertTrue(plugin.rename_many('0x1', [item], False)['results'][0]['ok'])
            gui.track = track
            item = [item[0], item[2], 'Outro | LED']
            self.assertTrue(plugin.rename_many('0x1', [item], True)['results'][0]['ok'])

    def test_rename_checks_current_name_and_track(self):
        plugin, d3, track, layer = load_module((34, 4))
        item = ['0xffffffffffffffff', 'Video 1', u'Ni\u00f1o']
        self.assertFalse(plugin.rename_many('0x3', [item])['ok'])
        layer.name = 'Manual'
        self.assertFalse(plugin.rename_many('0x1', [item])['results'][0]['ok'])
        self.assertEqual('Manual', layer.name)
        layer.name = 'Video 1'
        self.assertTrue(plugin.rename_many('0x1', [item])['results'][0]['ok'])
        self.assertEqual(item[2], layer.name)
        self.assertEqual([layer], d3.dirty)
        self.assertEqual([True], track.saves)


if __name__ == '__main__':
    unittest.main()
