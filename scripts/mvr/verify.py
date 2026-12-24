"""Independent reader checks. No imports from the TypeScript exporter.

pymvr supplies scene graph and matrix decoding; pygdtf supplies fixture profiles.
Python zipfile/ElementTree independently check packaging and reference integrity.
Golden world transforms use trigonometric matrices computed from source scenes.
This is parser interoperability evidence, not a professional application import.
"""
import argparse
import copy
import io
import json
import math
from pathlib import Path
import tempfile
import uuid
import zipfile
import xml.etree.ElementTree as ET
import pymvr
import pygdtf

IDENTITY = [[1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]]
C = [[1., 0., 0., 0.], [0., 0., -1., 0.], [0., 1., 0., 0.], [0., 0., 0., 1.]]
CI = [[1., 0., 0., 0.], [0., 0., 1., 0.], [0., -1., 0., 0.], [0., 0., 0., 1.]]
def mul(a, b):
    return [[sum(a[i][k]*b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]
def golden(obj):
    x, y, z = [math.radians(obj['rotation'][axis]) for axis in 'xyz']
    cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    rx = [[1,0,0,0],[0,cx,-sx,0],[0,sx,cx,0],[0,0,0,1]]
    ry = [[cy,0,sy,0],[0,1,0,0],[-sy,0,cy,0],[0,0,0,1]]
    rz = [[cz,-sz,0,0],[sz,cz,0,0],[0,0,1,0],[0,0,0,1]]
    result = mul(mul(mul(C, rz), mul(ry, rx)), CI)
    result[0][3], result[1][3], result[2][3] = obj['position']['x']*1000, -obj['position']['z']*1000, obj['position']['y']*1000
    return result

def close(actual, expected, label):
    assert all(math.isfinite(v) for row in actual for v in row), label
    for i in range(4):
        for j in range(4):
            assert abs(actual[i][j]-expected[i][j]) < (1e-4 if j == 3 else 1e-8), (label, i, j, actual, expected)

# The generic profile each fixture type must use: name, beam type, then (attribute, from, to) in channel order.
PROFILES = {
    'wash': ('Generic_Wash', 'Wash', [('Dimmer', 0, 100)]),
    'profile': ('Generic_Profile', 'Spot', [('Dimmer', 0, 100)]),
    'fresnel': ('Generic_Fresnel', 'Fresnel', [('Dimmer', 0, 100)]),
    'moving head': ('Generic_Moving_Head', 'Spot', [('Dimmer', 0, 100), ('Pan', -270, 270), ('Tilt', -135, 135)]),
}

def xyY(colour):
    """CIE x, y and Y (0 to 100) of '#rrggbb', from the Rec.709 primaries and D65 rather than a rounded matrix."""
    def xyz(x, y): return [x/y, 1, (1-x-y)/y]
    def det(m): return sum(m[0][i]*(m[1][(i+1)%3]*m[2][(i+2)%3]-m[1][(i+2)%3]*m[2][(i+1)%3]) for i in range(3))
    white = (0.3127, 0.3290)
    primaries = [xyz(0.64, 0.33), xyz(0.30, 0.60), xyz(0.15, 0.06)]
    total = [0., 0., 0.]
    for i, primary in enumerate(primaries):
        encoded = int(colour[1+2*i:3+2*i], 16)/255
        linear = encoded/12.92 if encoded <= 0.04045 else ((encoded+0.055)/1.055)**2.4
        # Cramer's rule: how much of this primary the white point needs.
        share = det([xyz(*white) if j == i else primaries[j] for j in range(3)])/det(primaries)
        total = [t+linear*share*v for t, v in zip(total, primary)]
    s = sum(total)
    return (total[0]/s, total[1]/s, total[1]*100) if s else (*white, 0.)

def read_zip(source, root):
    archive = zipfile.ZipFile(source)
    assert archive.testzip() is None, 'CRC'
    assert len(set(archive.namelist())) == len(archive.namelist()), 'duplicate names'
    assert root in archive.namelist(), root
    for info in archive.infolist():
        assert '/' not in info.filename and '\\' not in info.filename, info.filename
        assert info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
        assert not info.flag_bits & 1, 'encrypted'
    return archive

# Every element the exporter writes, by parent, with its exact attributes and whether it holds text. Anything else is an
# addition: a receiving application would show or trust something the designer never made.
SCENE_ELEMENTS = {
    'GeneralSceneDescription': ({'verMajor', 'verMinor', 'provider', 'providerVersion'}, {'UserData', 'Scene'}),
    'UserData': (set(), {'Data'}),
    'Data': ({'provider', 'ver'}, {'Scene', 'SourceObject', 'Aim', 'Warning'}),
    'Data/Scene': ({'id', 'provenance', 'sourceProvenance'}, set()),
    'SourceObject': ({'uuid', 'id', 'kind', 'provenance'}, set()),
    'Aim': ({'object', 'reference', 'pan', 'tilt'}, set()),
    'Scene': (set(), {'AUXData', 'Layers'}),
    'AUXData': (set(), {'Position'}),
    'AUXData/Position': ({'name', 'uuid'}, set()),
    'Layers': (set(), {'Layer'}),
    'Layer': ({'name', 'uuid'}, {'ChildList'}),
    'ChildList': (set(), {'FocusPoint', 'GroupObject', 'Fixture'}),
    'FocusPoint': ({'name', 'uuid'}, {'Matrix', 'Geometries'}),
    'Geometries': (set(), set()),
    'GroupObject': ({'name', 'uuid'}, {'Matrix', 'ChildList'}),
    'Fixture': ({'name', 'uuid'}, {'Matrix', 'GDTFSpec', 'GDTFMode', 'Focus', 'Position', 'Function', 'FixtureID',
        'FixtureIDNumeric', 'UnitNumber', 'Addresses', 'Alignments', 'Color', 'CustomId', 'ChildList'}),
    'Addresses': (set(), {'Address'}),
    'Alignments': (set(), {'Alignment'}),
    'Alignment': ({'geometry', 'direction', 'up'}, set()),
}
# These hold text and nothing else.
SCENE_TEXT = {'Warning': set(), 'Matrix': set(), 'GDTFSpec': set(), 'GDTFMode': set(), 'Focus': set(), 'Position': set(),
    'Function': set(), 'FixtureID': set(), 'FixtureIDNumeric': set(), 'UnitNumber': set(), 'Address': {'break'}, 'Color': set(), 'CustomId': set()}
# The attributes of the fixture type, channels, geometry and beam are compared value by value in check_profile().
PROFILE_ELEMENTS = {
    'GDTF': ({'DataVersion'}, {'FixtureType'}),
    'FixtureType': (None, {'AttributeDefinitions', 'Wheels', 'PhysicalDescriptions', 'Models', 'Geometries', 'DMXModes', 'Revisions'}),
    'AttributeDefinitions': (set(), {'FeatureGroups', 'Attributes'}),
    'FeatureGroups': (set(), {'FeatureGroup'}),
    'FeatureGroup': ({'Name', 'Pretty'}, {'Feature'}),
    'Feature': ({'Name'}, set()),
    'Attributes': (set(), {'Attribute'}),
    'Attribute': ({'Name', 'Pretty', 'Feature', 'PhysicalUnit'}, set()),
    'Wheels': (set(), set()),
    'PhysicalDescriptions': (set(), set()),
    'Models': (set(), {'Model'}),
    'Model': ({'Name', 'Length', 'Width', 'Height', 'PrimitiveType'}, set()),
    'Geometries': (set(), {'Geometry'}),
    'Geometry': (None, {'Axis', 'Beam'}),
    'Axis': (None, {'Axis', 'Beam'}),
    'Beam': (None, set()),
    'DMXModes': (set(), {'DMXMode'}),
    'DMXMode': ({'Name', 'Geometry'}, {'DMXChannels', 'Relations', 'FTMacros'}),
    'DMXChannels': (set(), {'DMXChannel'}),
    'DMXChannel': (None, {'LogicalChannel'}),
    'LogicalChannel': (None, {'ChannelFunction'}),
    'ChannelFunction': (None, set()),
    'Relations': (set(), set()),
    'FTMacros': (set(), set()),
    'Revisions': (set(), set()),
}
# Elements that may appear more than once under one parent.
REPEATED = {'SourceObject', 'Aim', 'Warning', 'Position', 'FocusPoint', 'GroupObject', 'Fixture', 'FeatureGroup', 'Attribute', 'DMXChannel'}

def check_elements(root, elements, text=()):
    """Nothing in the file beyond what the exporter writes."""
    def visit(node, parent):
        where = parent+'/'+node.tag
        assert not (node.tail or '').strip(), ('unexpected text', where)
        if where in elements or (node.tag in elements and node.tag not in text):
            attributes, children = elements.get(where, elements.get(node.tag))
            assert not (node.text or '').strip(), ('unexpected text', where)
        else:
            assert node.tag in text, ('unexpected element', where)
            attributes, children = text[node.tag], set()
        assert attributes is None or set(node.attrib) == attributes, ('unexpected attribute', where, sorted(set(node.attrib) ^ attributes))
        tags = [n.tag for n in node]
        for tag in tags:
            assert tag in children, ('unexpected element', where+'/'+tag)
            assert tag in REPEATED or tags.count(tag) == 1, ('unexpected element', where+'/'+tag, 'more than one')
        for child in node:
            visit(child, node.tag)
    visit(root, '')

WARNINGS = [
    'MVR uses generic visual-only GDTF bodies and synthetic dimmer/pan/tilt modes, not manufacturer-verified profiles or hardware patch definitions.',
    'MVR preserves mounting rotation and a separate focus target; importer focus/fixture replacement behaviour needs application verification.',
    'MVR rig export omits scenery, truss geometry, photometric calibration, cues, protocols and rigging certification. Source provenance in UserData may be discarded by other applications.',
]
HIDDEN_WARNING = 'Hidden fixtures are omitted from the MVR rig.'
FEATURES = {'Dimmer': ('Dimmer', 'Dimmer', 'Dimmer'), 'Position': ('Position', 'Position', 'PanTilt')}
ATTRIBUTES = {'Dimmer': ('Dim', 'Dimmer.Dimmer', 'None'), 'Pan': ('P', 'Position.PanTilt', 'Angle'), 'Tilt': ('T', 'Position.PanTilt', 'Angle')}

# Written out here rather than read from the exporter: every attribute a profile's behaviour or claims depend on.
CHANNEL = {'DMXBreak': '1', 'Highlight': 'None'}
LOGICAL = {'Snap': 'No', 'Master': 'None', 'MibFade': '0', 'DMXChangeTimeLimit': '0'}
FUNCTION = {'OriginalAttribute': '', 'DMXFrom': '0/1', 'Default': '0/1', 'RealFade': '0', 'RealAcceleration': '0'}
# Tag and name of each geometry, outermost first. A nested part is placed by its Position, so none may have one.
GEOMETRIES = [('Geometry', 'Body'), ('Beam', 'Beam')]
MOVING_GEOMETRIES = [('Geometry', 'Body'), ('Axis', 'Yoke'), ('Axis', 'Head'), ('Beam', 'Beam')]

def check_profile(description, kind, beam_angle):
    """The profile holds the values a generic one may hold, and no attribute beyond them."""
    moving = kind == 'moving head'
    fixture = description.find('./FixtureType')
    label = PROFILES[kind][0].replace('_', ' ')
    expected = {'Name': PROFILES[kind][0], 'ShortName': label, 'LongName': label, 'Manufacturer': 'Scenographist',
        'Description': f'Generic {kind} profile written by Scenographist', 'Thumbnail': '', 'RefFT': '', 'CanHaveChildren': 'No'}
    assert {k: v for k, v in fixture.attrib.items() if k != 'FixtureTypeID'} == expected, ('profile text', dict(fixture.attrib))
    groups = [(n.get('Name'), n.get('Pretty'), *(f.get('Name') for f in n)) for n in description.iter('FeatureGroup')]
    assert groups == [FEATURES['Dimmer'], *([FEATURES['Position']] if moving else [])], ('attribute definitions', groups)
    attributes = [(n.get('Name'), n.get('Pretty'), n.get('Feature'), n.get('PhysicalUnit')) for n in description.iter('Attribute')]
    assert attributes == [(name, *ATTRIBUTES[name]) for name, _, _ in PROFILES[kind][2]], ('attribute definitions', attributes)
    model = description.find('.//Model')
    assert (model.get('Name'), model.get('PrimitiveType')) == ('Body', 'Cube'), ('model', dict(model.attrib))
    for channel in description.iter('DMXChannel'):
        assert {k: v for k, v in channel.attrib.items() if k not in ('Offset', 'Geometry', 'InitialFunction')} == CHANNEL, ('channel settings', dict(channel.attrib))
        assert [n.tag for n in channel] == ['LogicalChannel'], ('channel settings', 'one logical channel')
        logical = channel[0]
        assert {k: v for k, v in logical.attrib.items() if k != 'Attribute'} == LOGICAL, ('channel settings', dict(logical.attrib))
        assert [n.tag for n in logical] == ['ChannelFunction'], ('channel settings', 'one channel function')
        function = logical[0]
        assert {k: v for k, v in function.attrib.items() if k not in ('Name', 'Attribute', 'PhysicalFrom', 'PhysicalTo')} == FUNCTION, ('channel settings', dict(function.attrib))
        assert len(function) == 0, ('channel settings', 'no channel sets')
    # Depth first, so the order also gives the nesting: each part holds the next.
    parts, level = [], fixture.find('Geometries')
    while len(level):
        assert len(level) == 1, ('geometry', 'one part inside each')
        level = level[0]
        parts.append(level)
    assert [(n.tag, n.get('Name')) for n in parts] == (MOVING_GEOMETRIES if moving else GEOMETRIES), ('geometry', kind)
    for part in parts[:-1]:
        assert set(part.attrib) == {'Name', 'Model'}, ('geometry', dict(part.attrib))
    # LampType is the exporter's placeholder, not a measured fact about a real fixture.
    values = {k: v for k, v in parts[-1].attrib.items() if k not in ('Name', 'Model', 'BeamType', 'BeamAngle')}
    assert values.keys() == {'FieldAngle', 'LampType'}, ('beam values', values)
    assert float(values['FieldAngle']) == beam_angle, ('beam values', values)
    assert values['LampType'] == ('LED' if moving else 'Discharge'), ('beam values', values)

def verify(path, rig):
    scene = rig['scene']
    source = {o['id']: o for o in scene['objects']}
    archive = read_zip(path, 'GeneralSceneDescription.xml')
    root = ET.fromstring(archive.read('GeneralSceneDescription.xml'))
    assert (root.get('verMajor'), root.get('verMinor')) == ('1', '6')
    mappings = {n.get('uuid'): n for n in root.findall('./UserData/Data/SourceObject')}
    assert root.find('./UserData/Data/Scene').get('provenance') == 'visual only'
    assert root.find('./UserData/Data/Scene').get('id') == scene['id'], 'another scene'
    hidden = any(o['kind'] == 'fixture' and not o['visible'] for o in scene['objects'])
    warnings = [n.text for n in root.findall('./UserData/Data/Warning')]
    assert warnings == WARNINGS+([HIDDEN_WARNING] if hidden else []), ('warnings', warnings)
    # The walk below starts at the layer, so a layer transform would move the whole rig unseen.
    assert len(root.findall('./Scene/Layers/Layer')) == 1, 'layer count'
    assert all(n.find('Matrix') is None for n in root.findall('./Scene/Layers/Layer')), 'layer transform'
    # Use the common prose/XSD representation even for position-reference-only
    # groups, whose fixtures need not be their scene-graph children.
    for group in root.findall('.//GroupObject'):
        assert group.find('ChildList') is not None, 'GroupObject missing explicit ChildList'
    parsed = pymvr.GeneralSceneDescription(str(path))
    definitions = root.findall('./Scene/Layers/Layer') + root.findall('.//GroupObject') + root.findall('.//Fixture') + root.findall('.//FocusPoint') + root.findall('./Scene/AUXData/Position')
    ids = [n.get('uuid') for n in definitions]
    assert len(set(ids)) == len(ids)
    for value in ids:
        uuid.UUID(value)
    positions = {n.get('uuid'): n.get('name') for n in root.findall('./Scene/AUXData/Position')}
    focuses = {n.get('uuid'): n for n in root.findall('.//FocusPoint')}
    seen, fixture_ids, checked_profiles = set(), set(), set()
    # pymvr represents the three basis columns as rows, then origin as row 4.
    def walk(children, parent, parent_id=None):
        for node in children.group_objects + children.fixtures:
            sid = mappings[str(node.uuid)].get('id')
            obj = source[sid]
            rows = node.matrix.matrix
            local = [[rows[col][row] for col in range(4)] for row in range(3)] + [[0,0,0,1]]
            world = mul(parent, local)
            close(world, golden(obj), sid)
            assert obj['parentId'] == parent_id, (sid, parent_id)
            assert mappings[str(node.uuid)].get('provenance') == obj['provenance']
            assert node.name == obj['name'], ('name', sid)
            seen.add(sid)
            if obj['kind'] == 'fixture':
                p = obj['params']
                fixture_ids.add(sid)
                assert int(node.fixture_id_numeric) == p['channel']
                assert int(node.unit_number) == p['channel']
                # On the lighting position the source names, not just on one that exists.
                assert positions[str(node.position)] == source[p['positionId']]['params']['label'], ('position', sid)
                assert str(node.focus) in focuses
                focus = focuses[str(node.focus)]
                focus_rows = pymvr.Matrix(focus.findtext('Matrix')).matrix
                target = [p['focus']['x']*1000, -p['focus']['z']*1000, p['focus']['y']*1000]
                assert all(abs(focus_rows[3][i]-target[i]) < 1e-6 for i in range(3))
                assert focus.find('Geometries') is not None
                fxml = next(f for f in root.findall('.//Fixture') if f.get('uuid') == str(node.uuid))
                # The string FixtureID is what most receivers display; the numeric field alone does not cover it.
                assert fxml.findtext('FixtureID') == str(p['channel']), (sid, fxml.findtext('FixtureID'))
                assert int(fxml.findtext('./Addresses/Address')) == (p['universe']-1)*512+p['address']
                # One address, on the first DMX break.
                addresses = [(n.get('break'), int(n.text)) for n in fxml.findall('./Addresses/Address')]
                assert addresses == [('0', (p['universe']-1)*512+p['address'])], ('addresses', sid)
                assert fxml.findtext('Function') == p['purpose'], ('function', sid)
                # The writer's matrix has four decimals: at most 3.1e-4 in x and y, and 0.015 in Y.
                colour = [float(v) for v in fxml.findtext('Color').split(',')]
                assert len(colour) == 3 and all(abs(a-b) <= t for a, b, t in zip(colour, xyY(p['colour']), (3.1e-4, 3.1e-4, 0.015))), ('colour', sid)
                alignment = fxml.find('./Alignments/Alignment')
                assert alignment.get('geometry') == 'Beam'
                direction = [float(v) for v in alignment.get('direction').split(',')]
                up = [float(v) for v in alignment.get('up').split(',')]
                assert abs(sum(v*v for v in direction)-1) < 1e-8
                assert abs(sum(v*v for v in up)-1) < 1e-8
                assert abs(sum(direction[i]*up[i] for i in range(3))) < 1e-8
                world_beam = [sum(world[i][j]*direction[j] for j in range(3)) for i in range(3)]
                displacement = [p['focus']['x']-obj['position']['x'], -(p['focus']['z']-obj['position']['z']), p['focus']['y']-obj['position']['y']]
                magnitude = math.sqrt(sum(v*v for v in displacement))
                assert all(abs(world_beam[i]-displacement[i]/magnitude) < 1e-8 for i in range(3))
                assert node.alignments is not None
                assert node.gdtf_spec in archive.namelist()
                profile_bytes = archive.read(node.gdtf_spec)
                gdtf_zip = read_zip(io.BytesIO(profile_bytes), 'description.xml')
                description = ET.fromstring(gdtf_zip.read('description.xml'))
                profile = pygdtf.FixtureType(io.BytesIO(profile_bytes))
                assert profile.data_version == '1.2'
                uuid.UUID(profile.fixture_type_id)
                mode = next(mode for mode in profile.dmx_modes if mode.name == node.gdtf_mode)
                assert len(mode.dmx_channels) == (3 if p['type'] == 'moving head' else 1)
                geometries = {n.get('Name') for n in description.findall('.//Geometries//*')}
                attributes = {n.get('Name') for n in description.findall('.//Attributes/Attribute')}
                mode_xml = next(n for n in description.findall('.//DMXMode') if n.get('Name') == node.gdtf_mode)
                assert mode_xml.get('Geometry') in geometries
                profile_name, beam_type, channels = PROFILES[p['type']]
                fixture_type = description.find('./FixtureType')
                assert (fixture_type.get('Name'), fixture_type.get('Manufacturer')) == (profile_name, 'Scenographist'), ('profile', sid)
                functions = [n.find('./LogicalChannel/ChannelFunction') for n in mode_xml.findall('./DMXChannels/DMXChannel')]
                assert [(f.get('Attribute'), float(f.get('PhysicalFrom')), float(f.get('PhysicalTo'))) for f in functions] == channels, ('channels', sid)
                for index, channel in enumerate(mode_xml.findall('./DMXChannels/DMXChannel')):
                    assert channel.get('Geometry') in geometries
                    assert int(channel.get('Offset')) == index+1
                    logical = channel.find('LogicalChannel')
                    assert logical.get('Attribute') in attributes
                    assert channel.get('InitialFunction') == channel.get('Geometry')+'_'+logical.get('Attribute')+'.'+logical.get('Attribute')+'.'+logical.find('ChannelFunction').get('Name')
                assert len(profile.geometries) > 0
                beam = description.find('.//Beam')
                assert float(beam.get('BeamAngle')) == p['beamAngle']
                assert beam.get('BeamType') == beam_type, ('beam type', sid)
                assert beam.get('LuminousFlux') is None, 'photometric value on a generic profile'
                check_profile(description, p['type'], p['beamAngle'])
                check_elements(description, PROFILE_ELEMENTS)
                assert [(m.length, m.width, m.height) for m in profile.models] == [(0.3,0.3,0.4)] # metres, not MVR mm
                checked_profiles.add(node.gdtf_spec)
            if node.child_list:
                walk(node.child_list, world, sid)
    for layer in parsed.scene.layers:
        walk(layer.child_list, IDENTITY)
    assert fixture_ids == {o['id'] for o in scene['objects'] if o['kind'] == 'fixture' and o['visible']}
    assert seen == set(source)
    # Nothing beside the objects walked: one focus point per fixture, one source record per object, and no unused position.
    assert sorted(focuses) == sorted(n.text for n in root.findall('.//Fixture/Focus')), 'focus points'
    assert sorted(n.get('id') for n in root.findall('./UserData/Data/SourceObject')) == sorted(seen), 'source records'
    assert set(positions) == {n.text for n in root.findall('.//Fixture/Position')}, 'unused position'
    assert root.find('./Scene/Layers/Layer').get('name') == scene['title']+' rig', 'layer name'
    assert all(n.text == '0' for n in root.iter('CustomId')), 'custom id'
    check_elements(root, SCENE_ELEMENTS, SCENE_TEXT)
    return {'rig': rig['id'], 'objects': len(seen), 'fixtures': len(fixture_ids), 'gdtf_profiles': len(checked_profiles), 'result': 'passed'}

def other(values, current):
    return next(v for v in values if v != current)

def swap(nodes, get, put):
    """Exchange a value between the first node and the first node that differs from it."""
    a = nodes[0]
    b = next(n for n in nodes if get(n) != get(a))
    x, y = get(a), get(b)
    put(a, y)
    put(b, x)

def edit_text(path, change):
    def edit(root):
        node = root.find(path)
        node.text = change(node.text)
    return edit

def edit_attribute(path, name, value):
    return lambda root: root.find(path).set(name, value)

def layer_shift(root):
    matrix = ET.Element('Matrix')
    matrix.text = '{1,0,0}{0,1,0}{0,0,1}{5000,0,0}'
    root.find('.//Layer').insert(0, matrix)

def wrong_position(root):
    node = root.find('.//Fixture/Position')
    node.text = other([n.get('uuid') for n in root.findall('./Scene/AUXData/Position')], node.text)

def second_address(root):
    ET.SubElement(root.find('.//Fixture/Addresses'), 'Address', {'break': '0'}).text = '77'

def swapped_names(root):
    swap(root.findall('.//Fixture'), lambda n: n.get('name'), lambda n, v: n.set('name', v))

def swapped_profiles(root):
    swap(root.findall('.//Fixture/GDTFSpec'), lambda n: n.text, lambda n, v: setattr(n, 'text', v))

def pan_tilt(root):
    for channels in (c for c in root.iter('DMXChannels') if len(c) == 3):
        channels[1], channels[2] = channels[2], channels[1]
        channels[1].set('Offset', '2')
        channels[2].set('Offset', '3')

def pan_range(root):
    for function in root.findall(".//ChannelFunction[@Attribute='Pan']"):
        function.set('PhysicalTo', '1')

def edit_every(tag, name, value):
    def edit(root):
        for node in root.iter(tag):
            node.set(name, value)
    return edit

def add(path, tag, attributes=None, text=None):
    def edit(root):
        ET.SubElement(root.find(path), tag, attributes or {}).text = text
    return edit

def second_mode(root):
    modes = root.find('.//DMXModes')
    extra = copy.deepcopy(modes[0])
    extra.set('Name', 'Other mode')
    modes.append(extra)

def second_model(root):
    models = root.find('.//Models')
    models.append(copy.deepcopy(models[0]))
    models[1].set('Name', 'Other')

NEW_ID = '11111111-2222-4333-8444-555555555555'
BEAM = './/Beam'
# Edits to the scene file, and to every GDTF profile that has what they change. verify() must refuse each one.
SCENE_EDITS = {
    'layer-moved': ('architectural', layer_shift, 'layer transform'),
    'wrong-lighting-position': ('architectural', wrong_position, 'position'),
    'swapped-fixture-names': ('concert', swapped_names, 'name'),
    'swapped-profiles': ('architectural', swapped_profiles, 'profile'),
    'wrong-colour': ('concert', edit_text('.//Fixture/Color', lambda _: '0.150000,0.060000,7.220000'), 'colour'),
    'second-address': ('concert', second_address, 'addresses'),
    'wrong-dmx-break': ('concert', edit_attribute('.//Fixture/Addresses/Address', 'break', '3'), 'addresses'),
    'wrong-function': ('concert', edit_text('.//Fixture/Function', lambda _: 'other'), 'function'),
    'another-scene': ('concert', edit_attribute('./UserData/Data/Scene', 'id', 'other'), 'another scene'),
    'warning-removed': ('concert', edit_text('./UserData/Data/Warning', lambda _: 'Certified.'), 'warnings'),
    'added-certification': ('concert', add('./UserData/Data', 'Warning', text='Certified by manufacturer'), 'warnings'),
    'added-truss': ('concert', add('.//Layer/ChildList', 'Truss', {'name': 'Extra', 'uuid': NEW_ID}), 'unexpected element'),
    'added-scene-object': ('concert', add('.//Layer/ChildList', 'SceneObject', {'name': 'Extra', 'uuid': NEW_ID}), 'unexpected element'),
    'added-layer': ('concert', add('.//Layers', 'Layer', {'name': 'Extra', 'uuid': NEW_ID}), 'layer count'),
    'added-position': ('concert', add('.//AUXData', 'Position', {'name': 'Extra', 'uuid': NEW_ID}), 'unused position'),
    'inverted-pan': ('concert', add('.//Fixture', 'DMXInvertPan', text='true'), 'unexpected element'),
    'added-gobo': ('concert', add('.//Fixture', 'Gobo', {'rotation': '0'}, 'gobo.png'), 'unexpected element'),
    'custom-command': ('concert', add('.//Fixture', 'CustomCommands'), 'unexpected element'),
    'added-attribute': ('concert', edit_attribute('.//Fixture', 'multipatch', NEW_ID), 'unexpected attribute'),
}
PROFILE_EDITS = {
    'pan-tilt-swapped': ('concert', pan_tilt, 'channels'),
    'pan-range': ('concert', pan_range, 'channels'),
    'real-manufacturer': ('concert', edit_attribute('./FixtureType', 'Manufacturer', 'Acme Lighting'), 'profile'),
    'invented-flux': ('concert', edit_attribute(BEAM, 'LuminousFlux', '20000'), 'photometric'),
    'wrong-beam-type': ('concert', edit_attribute(BEAM, 'BeamType', 'Wash'), 'beam type'),
    'channel-on-another-break': ('concert', edit_every('DMXChannel', 'DMXBreak', '2'), 'channel settings'),
    'half-range-unused': ('concert', edit_every('ChannelFunction', 'DMXFrom', '128/1'), 'channel settings'),
    'starts-at-full': ('concert', edit_every('ChannelFunction', 'Default', '255/1'), 'channel settings'),
    'beam-moved': ('concert', edit_attribute(BEAM, 'Position', '{1,0,0,0}{0,1,0,0}{0,0,1,1}{0,0,0,1}'), 'beam values'),
    'yoke-moved': ('concert', edit_every('Axis', 'Position', '{1,0,0,0}{0,1,0,0}{0,0,1,1}{0,0,0,1}'), 'geometry'),
    'wrong-field-angle': ('concert', edit_attribute(BEAM, 'FieldAngle', '170'), 'beam values'),
    'invented-beam-radius': ('concert', edit_attribute(BEAM, 'BeamRadius', '0.2'), 'beam values'),
    'invented-colour-temperature': ('concert', edit_attribute(BEAM, 'ColorTemperature', '3200'), 'beam values'),
    'invented-power': ('concert', edit_attribute(BEAM, 'PowerConsumption', '1000'), 'beam values'),
    'wrong-lamp-type': ('concert', edit_attribute(BEAM, 'LampType', 'Tungsten'), 'beam values'),
    'certified-description': ('concert', edit_attribute('./FixtureType', 'Description', 'Certified fixture'), 'profile text'),
    'physical-description': ('concert', add('.//PhysicalDescriptions', 'Emitters'), 'unexpected element'),
    'second-mode': ('concert', second_mode, 'unexpected element'),
    'second-model': ('concert', second_model, 'unexpected element'),
    'colour-wheel': ('concert', add('.//Wheels', 'Wheel', {'Name': 'Colours'}), 'unexpected element'),
    'rdm-protocol': ('concert', add('./FixtureType', 'Protocols'), 'unexpected element'),
    'mode-relation': ('concert', add('.//Relations', 'Relation', {'Name': 'Extra'}), 'unexpected element'),
    'false-revision': ('concert', add('.//Revisions', 'Revision', {'Text': 'Verified by manufacturer'}), 'unexpected element'),
    'wrong-model-shape': ('concert', edit_attribute('.//Model', 'PrimitiveType', 'Cylinder'), 'model'),
    'wrong-attribute-unit': ('concert', edit_every('Attribute', 'PhysicalUnit', 'Speed'), 'attribute definitions'),
}

def edited_file_check(path, rig, kind):
    """verify() must refuse the edited file, and for the reason the edit was made."""
    _, edit, reason = {**SCENE_EDITS, **PROFILE_EDITS}[kind]
    def rewrite(data, member):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            files = {n: archive.read(n) for n in archive.namelist()}
        root = ET.fromstring(files[member])
        edit(root)
        files[member] = ET.tostring(root, encoding='utf-8')
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, content in files.items(): archive.writestr(name, content)
        return out.getvalue()
    data = path.read_bytes()
    if kind in SCENE_EDITS:
        data = rewrite(data, 'GeneralSceneDescription.xml')
    else:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            files = {n: archive.read(n) for n in archive.namelist()}
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, content in files.items():
                archive.writestr(name, rewrite(content, 'description.xml') if name.endswith('.gdtf') else content)
        data = out.getvalue()
    with tempfile.TemporaryDirectory() as temp:
        broken = Path(temp)/'broken.mvr'
        broken.write_bytes(data)
        try: verify(broken, rig)
        except AssertionError as error:
            said = error.args[0] if error.args else ''
            said = said[0] if isinstance(said, tuple) else said
            assert str(said).startswith(reason), f'{kind} was refused for another reason: {said!r}'
            return
        raise AssertionError('Verifier failed to detect '+kind)

def negative_check(path, rig, kind):
    with zipfile.ZipFile(path) as archive:
        files = {n: archive.read(n) for n in archive.namelist()}
    root = ET.fromstring(files['GeneralSceneDescription.xml'])
    if kind == 'orientation-loss':
        for matrix in root.findall('.//Matrix'):
            rows = pymvr.Matrix(matrix.text).matrix
            matrix.text = '{1,0,0}{0,1,0}{0,0,1}{%s,%s,%s}' % tuple(rows[3][:3])
    elif kind == 'missing-group-childlist':
        group = next(g for g in root.findall('.//GroupObject') if g.find('ChildList') is not None and len(g.find('ChildList')) == 0)
        group.remove(group.find('ChildList'))
    else:
        matrix = root.find('.//GroupObject/Matrix')
        rows = pymvr.Matrix(matrix.text).matrix
        matrix.text = ''.join('{'+','.join(str(v) for v in row[:3])+'}' for row in rows[:3]+[[v/1000 for v in rows[3]]])
    files['GeneralSceneDescription.xml'] = ET.tostring(root, encoding='utf-8')
    with tempfile.TemporaryDirectory() as temp:
        broken = Path(temp)/'broken.mvr'
        with zipfile.ZipFile(broken, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items(): archive.writestr(name, data)
        try: verify(broken, rig)
        except AssertionError: return
        raise AssertionError('Verifier failed to detect '+kind)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    rigs = json.loads((Path(__file__).parents[2]/'tests/fixtures/mvr/rigs.json').read_text())
    for rig in rigs:
        print(json.dumps(verify(args.directory/(rig['id']+'.mvr'), rig)))
    if args.self_test:
        for kind in ('orientation-loss', 'metres-as-millimetres'):
            negative_check(args.directory/(rigs[0]['id']+'.mvr'), rigs[0], kind)
            print(json.dumps({'negative_regression': kind, 'detected': True}))
        rig = next(r for r in rigs if r['id'] == 'architectural')
        negative_check(args.directory/(rig['id']+'.mvr'), rig, 'missing-group-childlist')
        print(json.dumps({'negative_regression': 'missing-group-childlist', 'detected': True}))
        for kind, (rig_id, *_) in {**SCENE_EDITS, **PROFILE_EDITS}.items():
            edited_file_check(args.directory/(rig_id+'.mvr'), next(r for r in rigs if r['id'] == rig_id), kind)
            print(json.dumps({'negative_regression': kind, 'detected': True}))
