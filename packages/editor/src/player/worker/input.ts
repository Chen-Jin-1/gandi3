import type {PlayerHandle} from '../types';
import {inRange, type Command, type Pointer} from './protocol';

export const stageInput = (vm: PlayerHandle['vm'], canvas: OffscreenCanvas) => {
    const runtime = vm.runtime;
    const ui = () => (runtime as any).gameUI;
    const keys = new Map<string, Extract<Command, {type: 'key'}>>();
    const sticks = new Set<string>();
    const buttons = new Set<number>();
    let drag: {id: string; x: number; y: number; moved: boolean} | undefined;
    const cancelDrag = (): void => {
        if (drag?.moved) vm.stopDrag(drag.id);
        drag = undefined;
    };
    runtime.on('SCENE_WILL_SWITCH', cancelDrag);
    const release = (): void => {
        ui()?.blur();
        cancelDrag();
        for (const {key, code, keyCode} of keys.values()) {
            vm.postIOData('keyboard', keyCode === undefined ? {key, isDown: false} : {key, code, keyCode, isDown: false});
        }
        for (const id of sticks) vm.postIOData('joystick', {id, direction: 0, distance: 0});
        for (const button of buttons) vm.postIOData('mouse', {isDown: false, button, wasDragged: true});
        keys.clear();
        sticks.clear();
        buttons.clear();
    };
    const pointer = ({x, y, action, button, touch}: Pointer): void => {
        if (!inRange(x, -8, 9) || !inRange(y, -8, 9) || !Number.isInteger(button) ||
            !inRange(button, 0, 4) || !['move', 'up', 'down', 'cancel'].includes(action)) return;
        const {clientWidth, clientHeight} = canvas as OffscreenCanvas & {clientWidth: number; clientHeight: number};
        const point = {x: x * clientWidth, y: y * clientHeight, canvasWidth: clientWidth, canvasHeight: clientHeight};
        const sx = (x - 0.5) * runtime.stageWidth;
        const sy = (0.5 - y) * runtime.stageHeight;
        if (button === 0 && !drag && ui()?.pointer(action, x, y)) return;
        if (action === 'move') {
            if (drag) {
                const target = runtime.getTargetById(drag.id);
                if (!target?.draggable) cancelDrag();
                else {
                    if (!drag.moved) {
                        target.goToFront();
                        vm.startDrag(drag.id);
                        drag.moved = true;
                    }
                    vm.postSpriteInfo({x: sx + drag.x, y: sy + drag.y, force: true}, drag.id);
                }
            }
            vm.postIOData('mouse', point);
            return;
        }
        const isDown = action === 'down';
        if (buttons.has(button) === isDown) return;
        const wasDragged = action === 'cancel' || !!drag?.moved;
        if (isDown) {
            buttons.add(button);
            if (button === 0 && inRange(x, 0, 1) && inRange(y, 0, 1)) {
                const id = vm.getTargetIdForDrawableId(runtime.renderer.pick(point.x, point.y));
                const target = id && runtime.getTargetById(id);
                if (target?.draggable) drag = {id, x: target.x - sx, y: target.y - sy, moved: false};
            }
        } else {
            buttons.delete(button);
            if (button === 0) cancelDrag();
        }
        vm.postIOData('mouse', {...point, button, isDown, wasDragged, ...(touch === true ? {isTouch: true} : {})});
    };
    return (msg: Command): void => {
        switch (msg.type) {
        case 'blur':
        case 'stop':
            release();
            break;
        case 'pointer':
            pointer(msg);
            break;
        case 'wheel':
            if (inRange(msg.x, -100000, 100000) && inRange(msg.y, -100000, 100000)) {
                if (!ui()?.wheel(msg.y)) vm.postIOData('mouseWheel', {deltaX: msg.x, deltaY: msg.y});
            }
            break;
        case 'key': {
            const {key, down, code, keyCode} = msg;
            if (typeof down !== 'boolean' || typeof key !== 'string' || !key || key.length > 64 ||
                (code !== undefined && (typeof code !== 'string' || code.length > 64)) ||
                (keyCode !== undefined && (!Number.isInteger(keyCode) || !inRange(keyCode, 0, 65535)))) return;
            if (down && ui()?.key(key)) return;
            if (down && keys.size >= 128 && !keys.has(key)) return;
            if (down) keys.set(key, msg);
            else keys.delete(key);
            // A missing virtual keyCode must stay absent. The keyboard groups keys by own property.
            vm.postIOData('keyboard', keyCode === undefined ? {key, isDown: down} : {key, isDown: down, code, keyCode});
            break;
        }
        case 'joystick': {
            const {id, direction, distance} = msg;
            if (typeof id !== 'string' || !/^joystick[\w-]{0,32}$/i.test(id) ||
                !inRange(direction, -180, 180) || !inRange(distance, 0, 100)) return;
            if (distance && sticks.size >= 16 && !sticks.has(id)) return;
            if (distance) sticks.add(id);
            else sticks.delete(id);
            vm.postIOData('joystick', {id, direction, distance});
            break;
        }
        }
    };
};
