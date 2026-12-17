import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(desktopDir, '..', '..');

const load = async (relative, {define = {}, alias = {}} = {}) => {
    const {outputFiles} = await build({
        entryPoints: [path.join(desktopDir, relative)],
        absWorkingDir: desktopDir,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20',
        write: false,
        logLevel: 'silent',
        define,
        alias
    });
    const code = outputFiles[0].text;
    return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
};

const parser = await load('../editor/src/config/extensionServiceURLs.ts');
const integrationModule = await load('src/packagerRuntime/officialExtensionServices.ts');
const pluginModule = await load('src/packagerRuntime/officialExtensionServicePlugin.ts');
const manifestModule = await load('src/packagerRuntime/officialExtensionServiceManifest.ts');
const networkModule = await load('src/packagerRuntime/officialExtensionServiceNetwork.ts');
const buildConfig = await load('src/packagerRuntime/buildConfig.ts', {
    define: {__GANDI_PACKAGER_EXTENSION_SERVICES_RAW__: JSON.stringify(' https://build.example.test/ext.js , bad://url ')},
    alias: {
        '@/config/extensionServiceURLs': path.join(repoRoot, 'packages/editor/src/config/extensionServiceURLs.ts')
    }
});
const buildConfigEmpty = await load('src/packagerRuntime/buildConfig.ts', {
    define: {__GANDI_PACKAGER_EXTENSION_SERVICES_RAW__: JSON.stringify('')},
    alias: {
        '@/config/extensionServiceURLs': path.join(repoRoot, 'packages/editor/src/config/extensionServiceURLs.ts')
    }
});

const {createOfficialExtensionServiceIntegration} = integrationModule;
const {createOfficialExtensionServicePlugin, projectNeedsOfficialExtensionServices} = pluginModule;
const {OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH} = manifestModule;
const {officialExtensionServiceOrigins, isOfficialExtensionServiceURL} = networkModule;

const fakeManager = (initial = []) => {
    let current = [...initial];
    const setCalls = [];
    return {
        setCalls,
        get services() {
            return current;
        },
        getGandiExternalExtensionServices() {
            return current;
        },
        setGandiExternalExtensionServices(services) {
            current = [...services];
            setCalls.push([...services]);
        }
    };
};

const fakeProject = (extensions, extra = {}) => ({
    json: {targets: [], extensions, ...extra},
    analysis: {extensions}
});

test('shared parser accepts the editor VITE_GANDI_EXTENSION_SERVICES format', () => {
    assert.deepEqual(parser.parseExtensionServiceURLs(
        ' https://one.example.test/main.js , /local/service.js,http://two.example.test/s.js ,, javascript:alert(1), //proxy.example.test/x.js '
    ), [
        'https://one.example.test/main.js',
        '/local/service.js',
        'http://two.example.test/s.js'
    ]);
    assert.deepEqual(parser.parseExtensionServiceURLs(undefined), []);
    assert.deepEqual(parser.parseExtensionServiceURLs('  ,  '), []);
});

test('build-time extension service config is parsed; empty config stays empty', () => {
    assert.deepEqual(buildConfig.buildExtensionServiceURLs(), ['https://build.example.test/ext.js']);
    assert.deepEqual(buildConfigEmpty.buildExtensionServiceURLs(), []);
});

test('runtime integration sets configured services synchronously and leaves unconfigured VMs alone', async () => {
    const manager = fakeManager();
    const integration = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: manager},
        configuredURLs: [],
        resources: null
    });
    await integration.beforeLoad?.();
    assert.deepEqual(manager.setCalls, []);
    assert.equal(integration.dispose, undefined);

    const remoteManager = fakeManager();
    const remote = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: remoteManager},
        configuredURLs: ['https://extensions.example.test/main.js'],
        resources: null
    });
    assert.deepEqual(remoteManager.services, ['https://extensions.example.test/main.js']);
    assert.equal(remoteManager.setCalls.length, 1);
    await remote.beforeLoad?.();
    assert.deepEqual(remoteManager.services, ['https://extensions.example.test/main.js']);
    assert.equal(remoteManager.setCalls.length, 1);
});

test('runtime integration switches to packaged blob resources before load and revokes on dispose', async () => {
    const serviceSource = 'globalThis.scratchExtensions={default:()=>({})};';
    const servicePath = 'extension-services/official/service-0.js';
    const manifest = JSON.stringify({
        version: 1,
        services: [{url: 'https://extensions.example.test/main.js', path: servicePath}]
    });
    const files = new Map([
        [OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH, new TextEncoder().encode(manifest).buffer],
        [servicePath, new TextEncoder().encode(serviceSource).buffer]
    ]);
    const manager = fakeManager();
    const integration = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: manager},
        configuredURLs: ['https://extensions.example.test/main.js'],
        usePackagedServices: true,
        resources: {
            async read(resourcePath) {
                if (!files.has(resourcePath)) throw new Error('Resource is not packaged.');
                return files.get(resourcePath);
            }
        }
    });
    assert.deepEqual(manager.services, ['https://extensions.example.test/main.js']);

    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    let capturedBlob;
    const revoked = [];
    URL.createObjectURL = blob => {
        capturedBlob = blob;
        return 'blob:https://player.test/official-service';
    };
    URL.revokeObjectURL = url => revoked.push(url);
    try {
        await integration.beforeLoad?.();
        assert.deepEqual(manager.services, ['blob:https://player.test/official-service']);
        assert.equal(await capturedBlob.text(), serviceSource);
        integration.dispose?.();
        assert.deepEqual(revoked, ['blob:https://player.test/official-service']);
    } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
    }
});

test('runtime integration uses resources.url when available and ignores missing/corrupt manifests', async () => {
    const resources = {
        async url(resourcePath) {
            assert.equal(resourcePath, 'extension-services/official/service-0.js');
            return 'blob:from-resource-bridge';
        },
        async read(resourcePath) {
            assert.equal(resourcePath, OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH);
            return new TextEncoder().encode(JSON.stringify({
                version: 1,
                services: [{url: 'https://extensions.example.test/main.js', path: 'extension-services/official/service-0.js'}]
            })).buffer;
        }
    };
    const manager = fakeManager();
    const playerManager = fakeManager();
    const playerIntegration = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: playerManager},
        configuredURLs: ['https://extensions.example.test/main.js'],
        resources
    });
    await playerIntegration.beforeLoad?.();
    assert.deepEqual(playerManager.services, ['https://extensions.example.test/main.js']);

    const integration = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: manager},
        configuredURLs: ['https://extensions.example.test/main.js'],
        usePackagedServices: true,
        resources
    });
    await integration.beforeLoad?.();
    assert.deepEqual(manager.services, ['blob:from-resource-bridge']);

    const corruptManager = fakeManager();
    const corrupt = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: corruptManager},
        configuredURLs: ['https://extensions.example.test/main.js'],
        usePackagedServices: true,
        resources: {
            async read() {
                return new TextEncoder().encode('{not json').buffer;
            }
        }
    });
    await corrupt.beforeLoad?.();
    assert.deepEqual(corruptManager.services, ['https://extensions.example.test/main.js']);
});

test('project detection only requests official services for bare non-bundled extension ids', () => {
    assert.equal(projectNeedsOfficialExtensionServices(fakeProject([])), false);
    assert.equal(projectNeedsOfficialExtensionServices(fakeProject(['pen', 'gandiPhysics'])), false);
    assert.equal(projectNeedsOfficialExtensionServices(fakeProject(['moreDataTypes'])), true);
    assert.equal(projectNeedsOfficialExtensionServices(fakeProject(['moreDataTypes'], {
        extensionURLs: {moreDataTypes: 'https://extensions.example.test/custom.js'}
    })), false);
    assert.equal(projectNeedsOfficialExtensionServices(fakeProject(['moreDataTypes'], {
        gandi: {wildExtensions: {moreDataTypes: {id: 'moreDataTypes', url: 'https://extensions.example.test/custom.js'}}}
    })), false);
    assert.equal(projectNeedsOfficialExtensionServices({
        json: {targets: [], scenes: [{extensionURLs: {moreDataTypes: 'https://extensions.example.test/scene.js'}}]},
        analysis: {extensions: ['moreDataTypes']}
    }), false);
});

test('precompile plugin collects configured official service resources and runtime consumes them', async () => {
    const serviceURL = 'https://extensions.example.test/static/js/main.js';
    const serviceSource = 'globalThis.scratchExtensions={default:()=>({moreDataTypes:{}})};';
    const requests = [];
    const plugin = createOfficialExtensionServicePlugin({
        urls: [serviceURL],
        fetcher: async (url, init) => {
            requests.push({url, init});
            return new Response(serviceSource, {status: 200, headers: {'content-type': 'text/javascript'}});
        }
    });
    const files = await plugin.files?.({
        project: fakeProject(['moreDataTypes']),
        signal: new AbortController().signal
    });
    assert.deepEqual(requests.map(request => request.url), [serviceURL]);
    assert.equal(requests[0].init.credentials, 'omit');
    assert.equal(files.length, 2);
    const byPath = new Map(files.map(file => [file.path, file]));
    const manifestFile = byPath.get(OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH);
    const manifest = JSON.parse(new TextDecoder().decode(manifestFile.data));
    assert.equal(manifest.version, 1);
    assert.deepEqual(manifest.services, [{
        url: serviceURL,
        path: 'extension-services/official/service-0.js'
    }]);
    const serviceFile = byPath.get('extension-services/official/service-0.js');
    assert.equal(new TextDecoder().decode(serviceFile.data), serviceSource);

    const packaged = new Map(files.map(file => [
        file.path,
        file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + file.data.byteLength)
    ]));
    const manager = fakeManager();
    const integration = createOfficialExtensionServiceIntegration({
        vm: {extensionManager: manager},
        configuredURLs: [serviceURL],
        usePackagedServices: true,
        resources: {
            async read(resourcePath) {
                if (!packaged.has(resourcePath)) throw new Error('Resource is not packaged.');
                return packaged.get(resourcePath);
            }
        }
    });
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    let capturedBlob;
    URL.createObjectURL = blob => {
        capturedBlob = blob;
        return 'blob:packaged-service';
    };
    URL.revokeObjectURL = () => {};
    try {
        await integration.beforeLoad?.();
        assert.deepEqual(manager.services, ['blob:packaged-service']);
        assert.equal(await capturedBlob.text(), serviceSource);
        integration.dispose?.();
    } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
    }
});

test('precompile plugin does no work when unconfigured or project needs no official service', async () => {
    let calls = 0;
    const fetcher = async () => {
        calls++;
        return new Response('', {status: 200});
    };
    const unconfigured = createOfficialExtensionServicePlugin({urls: [], fetcher});
    assert.deepEqual(await unconfigured.files?.({
        project: fakeProject(['moreDataTypes']),
        signal: new AbortController().signal
    }), []);
    const configured = createOfficialExtensionServicePlugin({
        urls: ['https://extensions.example.test/main.js'],
        fetcher
    });
    assert.deepEqual(await configured.files?.({
        project: fakeProject(['pen']),
        signal: new AbortController().signal
    }), []);
    assert.deepEqual(await configured.files?.({
        project: fakeProject(['moreDataTypes'], {extensionURLs: {moreDataTypes: 'https://extensions.example.test/ext.js'}}),
        signal: new AbortController().signal
    }), []);
    assert.equal(calls, 0);
});

test('compiler sandbox only proxies requests to configured official service origins', () => {
    const origins = officialExtensionServiceOrigins([
        'https://extensions.example.test/static/js/main.js',
        '/relative/service.js',
        'javascript:alert(1)'
    ], 'http://127.0.0.1:5173/');
    assert.deepEqual([...origins].sort(), ['http://127.0.0.1:5173', 'https://extensions.example.test']);
    assert.equal(isOfficialExtensionServiceURL('https://extensions.example.test/static/js/catalog.js?t=1', origins), true);
    assert.equal(isOfficialExtensionServiceURL('http://127.0.0.1:5173/relative/chunk.js', origins), true);
    assert.equal(isOfficialExtensionServiceURL('https://other.example.test/catalog.js', origins), false);
    assert.equal(isOfficialExtensionServiceURL('https://extensions.example.test.evil.test/x.js', origins), false);
    assert.equal(isOfficialExtensionServiceURL('blob:https://extensions.example.test/123', origins), false);
    assert.equal(officialExtensionServiceOrigins([]).size, 0);
});

test('precompile plugin skips failed services but fails clearly when none can be collected', async () => {
    const okURL = 'https://extensions.example.test/two.js';
    const badURL = 'https://extensions.example.test/one.js';
    const partial = createOfficialExtensionServicePlugin({
        urls: [badURL, okURL],
        fetcher: async url => url === okURL
            ? new Response('ok', {status: 200})
            : new Response('nope', {status: 502})
    });
    const files = await partial.files?.({
        project: fakeProject(['moreDataTypes']),
        signal: new AbortController().signal
    });
    const manifest = JSON.parse(new TextDecoder().decode(
        files.find(file => file.path === OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH).data
    ));
    assert.deepEqual(manifest.services.map(service => service.url), [okURL]);

    const failing = createOfficialExtensionServicePlugin({
        urls: [badURL],
        fetcher: async () => new Response('nope', {status: 502})
    });
    await assert.rejects(
        failing.files?.({project: fakeProject(['moreDataTypes']), signal: new AbortController().signal}),
        /Could not collect official extension service for precompilation: HTTP 502/
    );
});
