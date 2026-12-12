import type {PlayerHandle} from '../types';
import {inRange, type Command, type Monitor, type Send} from './protocol';

type Runtime = PlayerHandle['vm']['runtime'];

const visible = (runtime: Runtime, record: Runtime): boolean => {
    if (!record || record.get('visible') === false) return false;
    const targetId = record.get('targetId');
    if (!targetId) return runtime.isMonitoredVariableInScene?.(record.get('id')) ?? true;
    const target = runtime.getTargetById(targetId);
    return !!target && (!runtime.scenes || runtime.scenes.isForeground(target));
};

const asText = (value: unknown): string => String(value ?? '').slice(0, 8192);

export const stageDisplay = (vm: PlayerHandle['vm'], send: Send) => {
    const runtime = vm.runtime;
    let question = 0;
    let nextToken = 0;
    let tokens = new Map<string, number>();
    let sliders = new Map<number, string>();
    let lists = new Map<number, number>();
    const ask = (text: string | null): void => {
        question = text == null ? 0 : ++nextToken;
        send({type: 'question', question: question ? asText(text) : null, token: question});
    };
    runtime.on('QUESTION', ask);

    let queued = false;
    const refresh = (): void => {
        queued = false;
        const items: Monitor[] = [];
        const current = new Map<string, number>();
        const offsets = new Map<number, number>();
        sliders = new Map();
        let top = 5;
        runtime._monitorState?.forEach((record: Runtime, id: string) => {
            if (!visible(runtime, record)) return;
            const token = tokens.get(id) ?? ++nextToken;
            current.set(id, token);
            const params = record.get('params')?.toJS?.() ?? record.get('params') ?? {};
            const mode = record.get('mode');
            const raw = record.get('value');
            const isList = mode === 'list' || Array.isArray(raw);
            const values = Array.isArray(raw) || Number.isInteger(raw?.size) ? raw : [];
            const length = values.length ?? values.size;
            const first = Math.min(lists.get(token) ?? 0, Math.max(0, length - 1));
            const height = record.get('height') || 120;
            // Send a viewport and a small overscan, even when a counter updates every frame.
            const count = Math.min(512, Math.ceil(height / 16) + 4);
            const rows = isList ? values.slice(first, first + count) : null;
            const name = params.VARIABLE ?? params.LIST ?? Object.values(params)[0] ?? record.get('opcode');
            const item: Monitor = {
                token, label: [record.get('spriteName'), name].filter(Boolean).map(asText).join(': '),
                value: rows ? Array.from<string, string>(rows, asText) : asText(raw),
                large: mode === 'large', x: record.get('x') ?? 5, y: record.get('y') ?? top,
                width: record.get('width') || 100, height
            };
            if (isList) {
                offsets.set(token, first);
                item.list = {first, length};
            }
            if (mode === 'slider' && record.get('opcode') === 'data_variable') {
                item.slider = {min: record.get('sliderMin') ?? 0, max: record.get('sliderMax') ?? 100,
                    step: record.get('isDiscrete') === false ? 0.01 : 1};
                sliders.set(token, id);
            }
            items.push(item);
            top += isList ? item.height + 5 : item.slider ? 49 : 30;
        });
        tokens = current;
        lists = offsets;
        send({type: 'monitors', items});
    };
    const schedule = (): void => {
        if (queued) return;
        queued = true;
        setTimeout(refresh, 33);
    };
    for (const event of ['MONITORS_UPDATE', 'SCENE_SWITCHED', 'SCENES_UPDATE']) vm.on(event, schedule);
    runtime.on('SCENE_STATE_UPDATE', schedule);
    refresh();

    return (msg: Extract<Command, {type: 'slider' | 'answer' | 'scroll'}>): void => {
        if (msg.type === 'scroll') {
            if (lists.has(msg.token) && Number.isSafeInteger(msg.first) && msg.first >= 0) {
                lists.set(msg.token, msg.first);
                schedule();
            }
            return;
        }
        if (msg.type === 'answer') {
            if (question && msg.token === question && typeof msg.value === 'string' && msg.value.length <= 8192) {
                ask(null);
                runtime.emit('ANSWER', msg.value);
            }
            return;
        }
        const id = sliders.get(msg.token);
        if (!id) return;
        const record = runtime._monitorState.get(id);
        if (!visible(runtime, record) || record.get('mode') !== 'slider' || record.get('opcode') !== 'data_variable') return;
        const min = record.get('sliderMin') ?? 0;
        const max = record.get('sliderMax') ?? 100;
        if (!inRange(msg.value, min, max)) return;
        const step = record.get('isDiscrete') === false ? 0.01 : 1;
        const value = min + Math.round((msg.value - min) / step) * step;
        if (value <= max) vm.setVariableValue(record.get('targetId') ?? runtime.getTargetForStage().id, id, value);
    };
};
