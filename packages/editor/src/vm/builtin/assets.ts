import catA from './cat-a.svg?raw';
import backdrop1 from './backdrop1.svg?raw';
import moo from './moo.svg?raw';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface BuiltinAsset {
    /** The md5 of the bytes below, which is the id every project uses. */
    id: string;
    ext: string;
    svg: string;
}

/** `costume1` of a new sprite, `backdrop1` of a new project, and Moo. */
export const BUILTIN: BuiltinAsset[] = [
    {id: 'bcf454acf82e4504149f7ffe07081dbc', ext: 'svg', svg: catA},
    {id: 'cd21514d0531fdffb22204e0ec5ed84a', ext: 'svg', svg: backdrop1},
    {id: '3b9d82418377858b9d35a52c3f95f47c', ext: 'svg', svg: moo}
];

export const cacheBuiltinAssets = (storage: Any): void => {
    const encoder = new TextEncoder();
    for (const asset of BUILTIN) {
        storage.builtinHelper._store(
            storage.AssetType.ImageVector,
            storage.DataFormat.SVG,
            encoder.encode(asset.svg),
            asset.id
        );
    }
};
