"""Independent IFC4 schema, parametric geometry and metadata readback.
Run directly with the existing pinned IfcOpenShell parser environment, or via
validate_exports.py/export-parsers CI. No receiving-application claim follows.
"""
from __future__ import annotations
import csv
import itertools
import json
import math
import sys
from pathlib import Path


def verify(directory: Path) -> None:
    import ifcopenshell
    import ifcopenshell.geom
    import ifcopenshell.validate
    import ifcopenshell.util.element
    import ifcopenshell.util.placement
    import ifcopenshell.util.shape
    errors = []

    def check(condition, message):
        if not condition:
            errors.append(message)
            print('FAIL', message)

    def close(a, b, tolerance=1e-7):
        return all(abs(x-y) <= tolerance for x, y in zip(a, b))

    source = json.loads((directory / 'source.json').read_text())
    objects = {o['id']: o for o in source['objects'] if o['visible'] and o['kind'] not in ('part', 'world')}
    palette = {m['id']: m for m in source['settings']['parts-materials']['materials']}
    model = ifcopenshell.open(str(directory / 'parametric.ifc'))
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger, express_rules=True)
    check(not logger.statements, f'IFC schema/EXPRESS errors: {logger.statements}')
    check(model.schema == 'IFC4', 'IFC4 schema')
    units = [u for u in model.by_type('IfcSIUnit') if u.UnitType == 'LENGTHUNIT']
    check(len(units) == 1 and units[0].Name == 'METRE' and units[0].Prefix is None, 'metres, no implicit mm conversion')
    roots = model.by_type('IfcRoot')
    check(len({p.GlobalId for p in roots}) == len(roots), 'unique GlobalIds')
    for root in roots:
        check(len(ifcopenshell.guid.expand(root.GlobalId)) == 32, 'valid compressed IFC identity')
    check(all(len(model.by_type(kind)) == 1 for kind in ('IfcProject', 'IfcSite', 'IfcBuilding', 'IfcBuildingStorey')), 'single local project/site/building/storey')
    storey = model.by_type('IfcBuildingStorey')[0]
    products = {p.Tag: p for p in model.by_type('IfcBuildingElementProxy')}
    check(set(products) == set(objects), 'all and only visible source objects')
    contained = model.by_type('IfcRelContainedInSpatialStructure')
    check(len(contained) == 1 and contained[0].RelatingStructure == storey and {p.Tag for p in contained[0].RelatedElements} == set(objects), 'storey containment')
    settings = ifcopenshell.geom.settings()
    settings.set('use-world-coords', True)
    settings.set('precision', 1e-10)

    def rotate(v, degrees):
        x,y,z = v
        ax,ay,az = (math.radians(degrees[k]) for k in ('x','y','z'))
        y,z = y*math.cos(ax)-z*math.sin(ax), y*math.sin(ax)+z*math.cos(ax)
        x,z = x*math.cos(ay)+z*math.sin(ay), -x*math.sin(ay)+z*math.cos(ay)
        x,y = x*math.cos(az)-y*math.sin(az), x*math.sin(az)+y*math.cos(az)
        return [x,y,z]

    def z_up(v):
        return [v[0], -v[2], v[1]]

    proxy_ids = {'assembly','generated','figure','wall','window'}
    measured = []
    for identifier, o in objects.items():
        product = products[identifier]
        w,d,h = (o['size'][k] for k in ('width','depth','height'))
        if identifier == 'ramp':
            profile = [(-d/2,-h/2), (d/2,-h/2), (d/2,h/2)]
        elif identifier in ('stair','stepped'):
            p = o['params']
            n = max(1, math.floor(h/p['riser'] + .5)) if identifier == 'stair' else p['steps']
            tread = min(p['going'], d/n) if identifier == 'stair' else p['treadDepth']
            rise = h/n if identifier == 'stair' else p['riserHeight']
            # Independent union boundary of the declared steps and landing.
            raw = [(0,0)]
            for i in range(n):
                raw += [(i*tread,(i+1)*rise), ((i+1)*tread,(i+1)*rise)]
            if n*rise < h: raw += [(n*tread,h)]
            raw += [(d,h),(d,0)]
            profile = [(z-d/2, y-h/2) for z,y in raw]
        else:
            profile = [(-d/2,-h/2), (d/2,-h/2), (d/2,h/2), (-d/2,h/2)]
        polygon_area = abs(sum(p[0]*q[1]-q[0]*p[1] for p,q in zip(profile, profile[1:]+profile[:1])))/2
        wanted_volume = polygon_area*w
        cloud = []
        for x,(z,y) in itertools.product((-w/2,w/2),profile):
            local = rotate([x,y,z],o['rotation'])
            cloud.append(z_up([o['position'][k]+local[i] for i,k in enumerate(('x','y','z'))]))
        wanted_lo = [min(v[i] for v in cloud) for i in range(3)]
        wanted_hi = [max(v[i] for v in cloud) for i in range(3)]
        try:
            shape = ifcopenshell.geom.create_shape(settings,product)
            geometry = shape.geometry
            coordinates = list(zip(geometry.verts[0::3],geometry.verts[1::3],geometry.verts[2::3]))
            lo = [min(v[i] for v in coordinates) for i in range(3)]
            hi = [max(v[i] for v in coordinates) for i in range(3)]
            volume = ifcopenshell.util.shape.get_volume(geometry)
            check(close(lo,wanted_lo) and close(hi,wanted_hi), f'{identifier} world extents: {lo}..{hi}, wanted {wanted_lo}..{wanted_hi}')
            check(math.isclose(volume,wanted_volume,rel_tol=1e-7,abs_tol=1e-15), f'{identifier} volume {volume}, wanted {wanted_volume}')
            check(len(geometry.faces)>0, f'{identifier} real tessellated body')
            measured.append({'id':identifier,'volumeM3':volume,'triangles':len(geometry.faces)//3,'min':lo,'max':hi})
        except Exception as error:
            check(False,f'{identifier} geometry refused by IfcOpenShell: {error}')
        placement = ifcopenshell.util.placement.get_local_placement(product.ObjectPlacement)
        axes = [z_up(rotate(v,o['rotation'])) for v in ([1,0,0],[0,0,-1],[0,1,0])]
        centre = z_up([o['position'][k] for k in ('x','y','z')])
        base = [centre[i]-axes[2][i]*h/2 for i in range(3)]
        check(close(placement[:3,3],base),f'{identifier} WORLD base placement; no parent double transform')
        check(all(close(placement[:3,i],axes[i],1e-10) for i in range(3)),f'{identifier} ZYX orientation and proper Y-up to Z-up conversion')
        check(product.ObjectPlacement.PlacementRelTo == storey.ObjectPlacement,f'{identifier} world pose relative to storey')
        props = ifcopenshell.util.element.get_psets(product)['Pset_ScenographistProvenance']
        expected_representation = 'bounding-box proxy' if identifier in proxy_ids else 'authored parametric profile' if identifier in ('ramp','stair','stepped') else 'authored parametric box'
        check(props['GeometryRepresentation'] == expected_representation,f'{identifier} explicit geometric fidelity')
        check(props['Provenance'] == o['provenance'] and 'generic' in props['BimSemantics'],f'{identifier} source provenance/limited BIM semantics')
        if o['parentId']: check(props['SourceParentId'] == o['parentId'],f'{identifier} source parent ID')
        if o['asset']: check(props['SourceAsset'] == o['asset'] and product.Name.endswith('(visual only)'),f'{identifier} generated proxy')
        if o['material']:
            name = palette.get(o['material'],{'name':o['material']})['name']
            check(props['MaterialId'] == o['material'] and props['MaterialName'] == name,f'{identifier} full owner material name and ID')
    reordered = ifcopenshell.open(str(directory/'reordered.ifc'))
    check({p.Tag:p.GlobalId for p in reordered.by_type('IfcBuildingElementProxy')} == {p.Tag:p.GlobalId for p in products.values()},'identities survive order/revision changes')
    material_bindings = {r.Name:r for r in model.by_type('IfcRelAssociatesMaterial')}
    for identifier in {o['material'] for o in objects.values() if o['material']}:
        name = palette.get(identifier,{'name':identifier})['name']
        binding = material_bindings[identifier]
        check(binding.RelatingMaterial.Description == name and len(binding.RelatingMaterial.Name)<=255,f'{identifier} native material plus full Unicode description')
        check({p.Tag for p in binding.RelatedObjects} == {o['id'] for o in objects.values() if o['material'] == identifier},f'{identifier} native associations scoped by ID')
    check(len({r.RelatingMaterial.id() for r in material_bindings.values()}) == len(material_bindings),'independent material IDs are not merged by same display name')
    source_groups = {o['id']:o for o in objects.values() if any(c['parentId']==o['id'] for c in objects.values())}
    groups = {g.Name:g for g in model.by_type('IfcGroup')}
    check(set(groups) == {o['name'] for o in source_groups.values()},'explicit organizational hierarchy')
    for identifier,o in source_groups.items():
        relations = groups[o['name']].IsGroupedBy
        members = relations[0].RelatedObjects if len(relations)==1 else []
        wanted = {products[identifier].id()} | {groups[c['name']].id() if c['id'] in source_groups else products[c['id']].id() for c in objects.values() if c['parentId']==identifier}
        check({m.id() for m in members} == wanted,f'{identifier} organizational members and nested groups')
    mapping = json.loads((directory/'schedule-map.json').read_text())
    rows = list(csv.DictReader((directory/'schedule.csv').open(newline='')))
    check(len(rows) == len(mapping['rows']),'schedule CSV and sidecar row count')
    for i,row in enumerate(mapping['rows']):
        check(row['csvRecord'] == i+2 and row['item'] == rows[i]['Item'] and str(row['quantity']) == rows[i]['Quantity'],'schedule logical CSV record')
        check(row['ifcGlobalIds'] == [products[k].GlobalId for k in row['objectIds']],'schedule IFC identity association')
        for identifier in row['objectIds']:
            props=ifcopenshell.util.element.get_psets(products[identifier])['Pset_ScenographistProvenance']
            check(props['ScheduleRowKey'] == row['key'],'schedule key in IFC')
        check((row['materialName'] or '') == rows[i]['Finish'],'schedule full material names')
    (directory/'readback.json').write_text(json.dumps({'parser':ifcopenshell.version,'schemaErrors':len(logger.statements),'products':measured,'failures':errors},indent=2))
    print('IFC geometry evidence ' + json.dumps([{k:p[k] for k in ('id','volumeM3','triangles')} for p in measured]))
    print(f'IFC parametric readback: {len(products)} products, {len(material_bindings)} materials, {len(groups)} groups; {len(logger.statements)} schema/EXPRESS errors; {len(errors)} failures')
    if errors: raise AssertionError('; '.join(errors))


if __name__ == '__main__':
    if len(sys.argv)!=2: raise SystemExit('Usage: verify_ifc_geometry.py <fixture directory>')
    verify(Path(sys.argv[1]))
