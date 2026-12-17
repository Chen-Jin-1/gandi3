export interface GandiIntegrationContext {
    vm: unknown;
    renderer: unknown;
    configuration: unknown;
    projectId(): string;
}

export interface GandiIntegration {
    beforeLoad?(bytes: Uint8Array): void | Promise<void>;
    afterLoad?(): void | Promise<void>;
    dispose?(): void;
}

export interface GandiDriverOptions {
    compileOnly?: boolean;
    compilerWaiting?(message: string): void;
    engineResources?: unknown;
    setup?(context: GandiIntegrationContext): GandiIntegration;
}

export function createGandiDriver(
    options?: GandiDriverOptions
): import('@gandi-packager/player').RuntimeDriver;
