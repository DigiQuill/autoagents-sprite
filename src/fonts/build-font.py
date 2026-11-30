"""Build the PDF fallback from the two pinned Noto fonts (see README.md)."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def static_subset(font, destination, axes, characters):
    options = subset.Options()
    options.hinting = False
    options.layout_features = []
    options.drop_tables += ['BASE', 'vhea', 'vmtx', 'STAT', 'GSUB', 'GPOS', 'GDEF', 'DSIG']
    selected = subset.Subsetter(options=options)
    selected.populate(unicodes=characters)
    selected.subset(font)
    instantiateVariableFont(font, axes, inplace=True, static=True).save(destination)


def build(east_asian_path, european_path, output_path):
    east_asian = TTFont(east_asian_path, recalcTimestamp=False)
    european = TTFont(european_path, recalcTimestamp=False)
    upstream_date = max(east_asian['head'].modified, european['head'].modified)
    east_asian_characters = set(east_asian.getBestCmap())
    european_characters = set(european.getBestCmap()) - east_asian_characters
    with TemporaryDirectory() as temporary:
        east_asian_subset = Path(temporary) / 'cjk.ttf'
        european_subset = Path(temporary) / 'lgc.ttf'
        static_subset(east_asian, east_asian_subset, {'wght': 400}, east_asian_characters)
        static_subset(european, european_subset, {'wght': 400, 'wdth': 100}, european_characters)
        combined = Merger().merge([east_asian_subset, european_subset])

    family = 'Axis CJK Sans'
    names = {1: family, 2: 'Regular', 3: 'AxisCJKSans-Regular 1.0', 4: family + ' Regular',
             6: 'AxisCJKSans-Regular', 16: family, 17: 'Regular'}
    for name_id, value in names.items():
        combined['name'].removeNames(nameID=name_id)
        combined['name'].setName(value, name_id, 3, 1, 0x409)
        combined['name'].setName(value, name_id, 1, 0, 0)
    combined['head'].created = combined['head'].modified = upstream_date
    combined.recalcTimestamp = False
    combined.save(output_path)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('noto_sans_cjk', type=Path)
    parser.add_argument('noto_sans', type=Path)
    parser.add_argument('output', type=Path)
    arguments = parser.parse_args()
    build(arguments.noto_sans_cjk, arguments.noto_sans, arguments.output)
