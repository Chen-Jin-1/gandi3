export interface CompilerResources {
    read(path: string): Promise<ArrayBuffer>;
}

interface CompilerIntegrationContext {
    vm: unknown;
    renderer: unknown;
    configuration: unknown;
    projectId(): string;
}

interface CompilerIntegration {
    beforeLoad?(bytes: Uint8Array): void | Promise<void>;
    afterLoad?(): void | Promise<void>;
    dispose?(): void;
}

export interface AuthoringCompilerOptions {
    setup?(context: CompilerIntegrationContext, resources: CompilerResources): CompilerIntegration;
}

export function installAuthoringCompiler(options?: AuthoringCompilerOptions): void;
