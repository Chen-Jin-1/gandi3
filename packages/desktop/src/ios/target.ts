// Compatibility adapter for @gandi-packager/core 1.0.1. Based on upstream
// packages/core/src/desktop/ios.ts (40ccc239, MIT, see LICENSE). Replace with
// createIOSTarget once published. Template: Actions run 49082683933.
import {
    checkAbort, createAndroidTarget, sha256, unzipFiles, validateElectronSettings, zipFiles,
    type ElectronSettings, type ExportTarget
} from '@gandi-packager/core';
import type {ExportSettings} from '@/client/exportSettings';
import templateURL from './gandi-packager-ios-template.zip?url';
import preload from './ios-preload.js?raw';
import audioUnlock from './ios-audio-unlock.js?raw';

const templateHash = 'a00150007884cedd1662a5cb0539c71c9ef7373d9089586bf4dbafec5ed2bda2';
const utf8 = new TextEncoder();
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const strings = (values: string[]): string => values.map(value => `<string>${xml(value)}</string>`).join('');

async function icons(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], {type: 'image/png'}));
    const result: Record<string, Uint8Array> = {};
    try {
        for (const [file, size] of Object.entries({
            'AppIcon60x60@2x.png': 120, 'AppIcon60x60@3x.png': 180,
            'AppIcon76x76@2x~ipad.png': 152, 'AppIcon83.5x83.5@2x~ipad.png': 167
        })) {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            const ctx = canvas.getContext('2d')!;
            const scale = size / Math.max(image.width, image.height);
            const w = image.width * scale, h = image.height * scale;
            ctx.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
            const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG encoding failed'))));
            result[file] = new Uint8Array(await png.arrayBuffer());
        }
    } finally {
        image.close();
    }
    return result;
}

export const createIOSTarget = (desktop: ElectronSettings, ios: ExportSettings['ios']): ExportTarget => ({
    id: 'ios-ipa',
    async export(project, context) {
        const {signal} = context;
        checkAbort(signal);
        const {packageName, version, versionCode} = validateElectronSettings(desktop);
        const identifier = ios.bundleIdentifier.trim() || `org.gandipackager.app${(await sha256(utf8.encode(packageName))).slice(0, 12)}`;
        if (identifier.length > 155 || !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(identifier)) {
            throw new Error('Invalid iOS bundle identifier. Example: com.example.game');
        }
        if (!/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) throw new Error('Invalid iOS version. Example: 1.2.3');
        const archive = new Uint8Array(await (await fetch(templateURL, {signal})).arrayBuffer());
        if (await sha256(archive) !== templateHash) throw new Error('iOS template SHA-256 mismatch');
        const template = await unzipFiles(archive, signal);
        const manifest = JSON.parse(decode(template['manifest.json']));
        const scripts = {'ios-preload.js': preload, 'ios-audio-unlock.js': audioUnlock};
        const files: Parameters<typeof zipFiles>[0] = {};
        const name = packageName.normalize('NFKD').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'App';
        const root = `Payload/${name}.app/`;
        for (const [file, source] of Object.entries(scripts)) {
            const bytes = utf8.encode(source.replace(/\r\n/g, '\n'));
            const record = manifest.source.files.find((f: {path: string}) => f.path === `packages/core/src/desktop/${file}`);
            if (record?.sha256 !== await sha256(bytes)) throw new Error(`iOS bridge SHA-256 mismatch: ${file}`);
            files[root + file] = bytes;
        }
        const {title, width, height} = project.options;
        const {orientation, fullscreen} = ios;
        const orientations = (ipad: boolean): string => strings([
            ...(orientation === 'landscape' ? [] : ['UIInterfaceOrientationPortrait']),
            ...(ipad && orientation !== 'landscape' ? ['UIInterfaceOrientationPortraitUpsideDown'] : []),
            ...(orientation === 'portrait' ? [] : ['UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'])
        ]);
        const values: Record<string, string> = {
            BUNDLE_NAME: xml(packageName.slice(0, 64)), DISPLAY_NAME: xml(title.slice(0, 64)),
            BUNDLE_IDENTIFIER: identifier, VERSION: version, BUILD_NUMBER: String(versionCode)
        };
        // The exact XML layout is pinned by templateHash. Substitute metadata last
        // so user strings containing placeholders or $-sequences stay literal.
        let plist = decode(template['PlayerShell.app/Info.plist'])
            .replace('<string>${GANDI_ORIENTATIONS}</string>', orientations(false))
            .replace('<string>${GANDI_ORIENTATIONS}</string>', orientations(true))
            .replace(/(<key>UIStatusBarHidden<\/key>\s*)<true\/>/, `$1<${fullscreen}/>`)
            .replace(/\$\{GANDI_(\w+)\}/g, (_, key) => values[key]);

        // Android and iOS use the same single-document desktop site and PNG icon.
        // Use the public native preparation hook; no Android toolchain is invoked.
        const siteTarget = createAndroidTarget({desktop, build: async ({site, icon}) => {
            for (const [path, data] of Object.entries(await unzipFiles(site, signal))) files[root + 'www/' + path] = data;
            if (icon) {
                for (const [file, data] of Object.entries(await icons(icon.data))) files[root + file] = data;
                const primary = (names: string[]) => `<dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array>${strings(names)}</array></dict></dict>`;
                plist = plist.replace('</dict>\n</plist>', `<key>CFBundleIcons</key>${primary(['AppIcon60x60'])}` +
                    `<key>CFBundleIcons~ipad</key>${primary(['AppIcon60x60', 'AppIcon76x76', 'AppIcon83.5x83.5'])}</dict>\n</plist>`);
            }
            return {filename: 'site.apk', data: site};
        }});
        const {warnings} = await siteTarget.export(project, context);
        files[root + 'Info.plist'] = utf8.encode(plist);
        files[root + 'PlayerShell'] = [template['PlayerShell.app/PlayerShell'], {os: 3, attrs: 0o100755 << 16}];
        files[root + 'PkgInfo'] = template['PlayerShell.app/PkgInfo'];
        files[root + 'NATIVE-LICENSE.txt'] = template['LICENSE.txt'];
        files[root + 'application.json'] = utf8.encode(JSON.stringify({title, width, height, orientation, fullscreen}));
        files[root + 'native-shell.json'] = utf8.encode(JSON.stringify({...manifest, archiveSha256: templateHash}));
        checkAbort(signal);
        return {filename: `${name}-unsigned.ipa`, data: await zipFiles(files, signal), type: 'application/octet-stream',
            warnings: [...(warnings ?? []), 'This IPA is unsigned. Sign it before installing.']};
    }
});
