// The trust root is a versioned file deployed beside the player. Project URLs,
// editor extension services and postMessage data cannot select code or digests.
interface Catalog {
    base: string;
    files: Record<string, string>;
    resources?: Record<string, {sha256: string; source?: string}>;
    bundled?: boolean;
    spine?: Record<string, string>;
}

interface Script {
    src: string;
    setAttribute(name: string, value: string): void;
    onload(event: {type: 'load'; target: Script}): void;
    onerror(event: {type: 'error'; target: Script}): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Entry = {info: {extensionId: string}; Extension: () => Promise<any>};

export const verifiedBytes = async (url: URL, digest: string): Promise<ArrayBuffer> => {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid extension digest');
    const response = await fetch(url, {redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer'});
    if (!response.ok) throw new Error('Unavailable extension resource: ' + url.pathname);
    const bytes = await response.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    if (digest !== actual) throw new Error('Extension digest mismatch: ' + url.pathname);
    return bytes;
};

const sourceURL = (catalog: Catalog, path: string): URL => catalog.bundled ?
    new URL('../release-extensions/' + path, self.location.href) : new URL(path, new URL('../../', catalog.base));

const verifiedScript = async (catalog: Catalog, address: string): Promise<string> => {
    const base = new URL(catalog.base);
    const url = new URL(address);
    const file = url.pathname.split('/').pop()!;
    const digest = Object.hasOwnProperty.call(catalog.files, file) && catalog.files[file];
    if (base.protocol !== 'https:' || !/^[\w.-]+\.js$/.test(file) ||
        url.href !== new URL(file, base).href || !digest) {
        throw new Error('Unapproved extension resource');
    }
    const target = catalog.bundled ? sourceURL(catalog, 'static/js/' + file) : url;
    return new TextDecoder().decode(await verifiedBytes(target, digest));
};

export const loadCatalog = async (media = false) => {
    const url = new URL('../release-extensions.json', self.location.href);
    const response = await fetch(url, {mode: 'same-origin', redirect: 'error', credentials: 'omit'});
    if (!response.ok) throw new Error('Release extension catalog unavailable');
    const catalog: Catalog = await response.json();
    const root = new URL('../../', catalog.base);
    const resourceFetch: typeof fetch = async (input, init) => {
        const address = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (!address.href.startsWith(root.href)) return fetch(input, init);
        const path = address.href.slice(root.href.length);
        const resource = catalog.resources?.[path];
        if (!resource?.sha256) throw new Error('Unapproved extension resource');
        const bytes = await verifiedBytes(sourceURL(catalog, resource.source ?? path), resource.sha256);
        const type = path.endsWith('.wasm') ? 'application/wasm' :
            path.endsWith('.json') ? 'application/json' : 'application/octet-stream';
        return new Response(bytes, {headers: {'Content-Type': type}});
    };
    // The legacy webpack entry requests its lazy chunks via script tags. Keep the
    // loader and its chunk registry private to this catalog, away from the page.
    const scope: {
        location: Location;
        scratchExtensions?: {default(): Promise<{default: Record<string, Entry>}>};
    } = {location: self.location};
    const scripts: string[] = [];
    let capture = media;
    const load = async (src: string, entry = false): Promise<void> => {
        const source = await verifiedScript(catalog, src);
        if (capture) scripts.push(source);
        const execute = new Function('self', 'window', 'document', 'fetch', source);
        execute(scope, entry ? scope : self, entry ? loaderDocument : document, resourceFetch);
    };
    const loaderDocument = {
        getElementsByTagName: () => [],
        createElement: () => ({setAttribute() {}}),
        head: {
            appendChild(script: Script) {
                load(script.src).then(
                    () => script.onload({type: 'load', target: script}),
                    () => script.onerror({type: 'error', target: script})
                );
            }
        }
    };
    await load(new URL('main.js', catalog.base).href, true);
    if (!scope.scratchExtensions) throw new Error('Invalid extension catalog');
    const service = await scope.scratchExtensions.default();
    const entries = new Map<string, Entry>();
    for (const [key, entry] of Object.entries(service.default)) {
        const id = entry.info?.extensionId ?? key;
        if (typeof entry.Extension === 'function') entries.set(id, entry);
    }
    // Capture only the media entry and its dependencies for the audio frame.
    if (media) await entries.get('GandiMedia')?.Extension();
    capture = false;
    const spineModule = async (file: string, dependencies: Record<string, unknown>) => {
        const digest = catalog.spine?.[file];
        if (!digest || !catalog.bundled) throw new Error('Missing release skeleton module');
        const source = await verifiedBytes(sourceURL(catalog, 'spine/' + file), digest);
        const module = {exports: null};
        const require = (name: string) => {
            if (!Object.prototype.hasOwnProperty.call(dependencies, name)) throw new Error('Invalid skeleton import');
            return dependencies[name];
        };
        new Function('module', 'require', 'window', new TextDecoder().decode(source))(module, require, undefined);
        return module.exports;
    };
    return {entries, mediaScripts: scripts, spineModule};
};
