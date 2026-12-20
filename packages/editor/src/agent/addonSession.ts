// Only the currently trusted development extension is passed to test runners. Never put it in SB3.
export interface RunnerAddon {id: string; source: string; uploaded?: boolean}
export interface Upload {kind: 'extension' | 'plugin'; source: string; filename: string; watched?: boolean}
export interface AddonRequest {check(): void; signal: AbortSignal; upload?: Upload}
let current: RunnerAddon | undefined;
type Handler = (action: string, id?: string, request?: AddonRequest) => Promise<unknown>;
let handler: Handler | undefined;
export const bindAddonCommand = (fn?: Handler) => { handler = fn; };
export const addonCommand: Handler = async (action, id, request) => {
    if (!handler) throw Error('DevKit unavailable in this editor');
    return handler(action, id, request);
};
export const runnerAddon = () => current;
export const setRunnerAddon = (value: typeof current): void => {
    current = value;
    window.dispatchEvent(new Event('gandi-addon-changed'));
};

export const importAddon = async (source: string) => {
    const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
    try { return await import(/* @vite-ignore */ url); }
    finally { URL.revokeObjectURL(url); }
};
