const {local, inside, interactive, point, caretAt} = require('./layout');
const {clamp, thumbRadius} = require('./schema');
const bindings = require('./bindings');

class Input {
    constructor () {
        this.captures = new Map();
        this.focus = null;
        this.keyboardFocus = false;
        this.hover = null;
    }

    emit (n, event, extra = {}) {
        if (!n || this.preview || this.muted) return;
        const v = n.virtual;
        const target = v ? v.owner : n;
        let context = target;
        while (context && !context.itemKey && !context.category) context = context.parent;
        const data = {event, name: target.p.name, ref: target.ref, key: context?.itemKey || '', category: context?.category || '',
            origin: target.origin || (v && target.p.template) || n.p.name,
            part: n.p.name, instance: target.instance || '', value: n.p.value, item: v ? v.item : '', index: v ? v.index : 0,
            x: 0, y: 0, ...bindings.eventData(target), ...extra};
        this.host.runtime.startHats('gandiUI_when', {EVENT: event}, target.owner || null, {gandiUI: data}, this.stage.sceneId);
    }

    pressed (n) {
        for (const c of this.captures.values()) if (c.n === n && !c.scrolling) return true;
        return false;
    }

    focusOn (n, caret) {
        if (n && (!n.active || !n.onStage || (this.modal && !inside(n, this.modal)))) return;
        if (this.focus === n) {
            if (caret !== undefined) this.host.selectText(this, n, caret, caret);
            return;
        }
        const old = this.focus;
        this.focus = n;
        this.dirty = true;
        if (old) {
            old.editing = false;
            old.composition = null;
            this.emit(old, 'blur');
        }
        if (n) this.emit(n, 'focus');
        if (!this.preview && ((old && old.p.kind === 'input') || (n && n.p.kind === 'input'))) {
            this.host.edit(this, n && n.p.kind === 'input' ? n : null, caret);
        }
    }

    activate (n, coords) {
        if (!n.active) return;
        bindings.choose(this, n);
        if (n.member && !this.preview) this.host.runtime.ioDevices?.mouse?._activateClickHats(n.member);
        if (n.action && !this.preview) n.action();
        if (n.virtual) {
            n.virtual.owner.selected = n.virtual.index - 1;
            this.dirty = true;
        }
        if (n.p.kind === 'toggle') this.set(n, 'value', n.p.value ? 0 : 1, 'player');
        this.emit(n, 'click', coords);
    }

    cancel (key) {
        for (const [id, c] of this.captures) {
            if (key !== undefined && key !== id) continue;
            this.captures.delete(id);
            this.emit(c.n, 'cancel');
            this.dirty = true;
        }
    }

    scroller (n) {
        while (n && n.p.kind !== 'scroll' && n.p.kind !== 'list') n = n.parent;
        return n;
    }

    ripple (n, x, y, color, duration) {
        if (!n || !n.onStage || duration <= 0) return;
        const cx = x + n.w / 2;
        const cy = n.h / 2 - y;
        const radius = Math.hypot(Math.max(cx, n.w - cx), Math.max(cy, n.h - cy));
        n.waves = (n.waves || []).slice(-3);
        n.waves.push({cx, cy, radius, color, duration: Math.min(30, duration) * 1000, t: 0});
        this.effects.add(n);
        this.dirty = true;
    }

    advanceEffects (dt) {
        for (const n of this.effects) {
            if (n.waves) n.waves = n.waves.filter(w => (w.t += dt / w.duration) < 1);
            if (n.speed) {
                const old = n.p.scroll;
                this.set(n, 'scroll', clamp(old + n.speed * dt, 0, n.maxScroll));
                n.speed *= Math.exp(-dt / 190);
                if (Math.abs(n.speed) < 0.01 || (dt && old === n.p.scroll)) n.speed = 0;
            }
            if (n.shift) {
                n.shift.t += dt / n.shift.duration;
                if (n.shift.t >= 1) n.shift = null;
            }
            if (!n.waves?.length && !n.speed && !n.shift) this.effects.delete(n);
            this.dirty = true;
        }
    }

    wheel (x, y, delta) {
        const hit = this.pick(x, y);
        const scroller = this.scroller(hit);
        if (scroller && scroller.active) {
            scroller.speed = 0;
            this.set(scroller, 'scroll', scroller.p.scroll + delta);
        }
        return !!(hit || this.modal);
    }

    pointer (action, x, y, id = 0) {
        const hit = this.pick(x, y);
        let c = this.captures.get(id);
        if (action === 'cancel') {
            this.cancel(id);
            return !!c;
        }
        if (action === 'move' && id === 0 && hit !== this.hover) {
            this.emit(this.hover, 'leave');
            this.hover = hit;
            this.emit(hit, 'enter');
            this.dirty = true;
        }
        if (action === 'down') {
            // 即使点中已有焦点的控件，也应收起键盘提示，保留输入光标与焦点事件。
            if (this.keyboardFocus) {
                this.keyboardFocus = false;
                this.dirty = true;
            }
            if (c) this.cancel(id);
            const closing = this.modal && this.windows[this.windows.length - 1].closing;
            if (!hit || !hit.active || closing) {
                this.focusOn(null);
                return !!(hit || this.modal);
            }
            const caret = !this.preview && !hit.virtual && hit.p.kind === 'input' && hit.composition == null ?
                caretAt(this, hit, local(hit.matrix, x, y)[0]) : undefined;
            this.focusOn(hit.virtual ? hit.virtual.owner : hit, caret);
            const scroll = this.scroller(hit);
            if (scroll) scroll.speed = 0;
            c = {n: hit, x, y, dx: hit.p.dx, dy: hit.p.dy, scroll, top: scroll && scroll.p.scroll, row: hit.virtual};
            c.time = Date.now();
            c.caret = caret;
            this.captures.set(id, c);
            this.dirty = true;
        }
        if (!c) return action === 'move' && !!(hit || this.modal);
        const n = c.n;
        const p = n.p;
        const [lx, ly] = local(n.matrix, x, y);
        const coords = {x: lx - n.w / 2, y: n.h / 2 - ly, pointer: id};
        if (action === 'down') {
            if (p.ripple) this.ripple(n, coords.x, coords.y, p.rippleColor, p.rippleTime);
            this.emit(n, 'down', coords);
        }
        if (action === 'move') {
            const moved = Math.hypot(x - c.x, y - c.y) > 3;
            if (moved && c.caret !== undefined && !c.scrolling &&
                (!c.scroll || Math.abs(x - c.x) >= Math.abs(y - c.y))) c.selecting = true;
            if (c.selecting) {
                this.host.selectText(this, n, c.caret, caretAt(this, n, lx));
                c.dragged = true;
            } else if (c.scrolling || (moved && c.scroll && !p.draggable && p.kind !== 'slider')) {
                c.scrolling = true;
                const m = c.scroll.matrix;
                const now = Date.now();
                const old = c.scroll.p.scroll;
                this.set(c.scroll, 'scroll', c.top + local(m, c.x, c.y)[1] - local(m, x, y)[1]);
                c.speed = clamp((c.scroll.p.scroll - old) / Math.max(8, now - c.time), -3, 3);
                c.time = now;
            } else {
                if (p.draggable && moved) {
                    const m = n.parent.matrix;
                    const start = local(m, c.x, c.y);
                    const end = local(m, x, y);
                    this.set(n, 'dx', c.dx + end[0] - start[0]);
                    this.set(n, 'dy', c.dy + start[1] - end[1]);
                    c.dragged = true;
                }
                this.emit(n, 'drag', coords);
            }
        }
        if (p.kind === 'slider') {
            const r = thumbRadius(n);
            this.set(n, 'value', p.min + (p.max - p.min) * clamp((lx - r) / Math.max(1, n.w - 2 * r), 0, 1), 'player');
        }
        if (action === 'up') {
            if (c.scrolling && c.scroll.p.inertia && Date.now() - c.time < 90) {
                c.scroll.speed = c.speed;
                this.effects.add(c.scroll);
            }
            this.captures.delete(id);
            this.dirty = true;
            if (c.scrolling || (c.row && c.row.version !== c.row.owner.version)) this.emit(n, 'cancel');
            else {
                this.emit(n, 'up', coords);
                if (hit === n && !c.dragged) this.activate(n, coords);
            }
        }
        return true;
    }

    key (key, shift) {
        this.ensure();
        const modal = this.modal;
        const n = this.focus;
        if (key === 'Escape') {
            if (n && n.p.kind === 'input') this.focusOn(null);
            else if (modal) this.close(modal, 0.15, '');
            else this.focusOn(null);
            return !!(n || modal);
        }
        if (!n && !modal && key !== 'Tab') return false;
        if (!this.keyboardFocus && ['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
            this.keyboardFocus = true;
            this.dirty = true;
        }
        if (n && n.p.kind === 'list' && n.items.length &&
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(key)) {
            const last = n.items.length - 1;
            const delta = n.selected < 0 ? 0 : key === 'ArrowDown' ? n.cols : key === 'ArrowUp' ? -n.cols :
                key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
            n.selected = key === 'Home' ? 0 : key === 'End' ? last : clamp((n.selected ?? -1) + delta, 0, last);
            const y = Math.floor(n.selected / n.cols) * (n.p.rowHeight + n.p.gap);
            const bottom = y + n.p.rowHeight + n.p.padding * 2 - n.h;
            this.set(n, 'scroll', Math.max(bottom, Math.min(y, n.p.scroll)));
            this.dirty = true;
            this.ensure();
            const row = n.rows.get(n.selected);
            if (row && (key === 'Enter' || key === ' ')) this.activate(row);
            return true;
        }
        if (n && n.p.kind === 'slider' && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            this.set(n, 'value', n.p.value + (key === 'ArrowLeft' ? -1 : 1) * (n.p.step || 1), 'player');
            return true;
        }
        if (n && (key === 'Enter' || key === ' ')) {
            if (n.p.kind === 'input') {
                this.emit(n, 'submit');
                this.focusOn(null);
            } else this.activate(n);
            return true;
        }
        const dir = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1]};
        if (key === 'Tab' || Object.prototype.hasOwnProperty.call(dir, key)) {
            const candidates = this.order.filter(k => k.active && interactive(k) && k.p.hit !== 'pass' &&
                k.p.hit !== 'ignore' && k.p.kind !== 'panel' && !k.virtual && (!modal || inside(k, modal)));
            if (!candidates.length) return !!modal;
            const index = candidates.indexOf(n);
            let next = candidates[index < 0 ? 0 : (index + (shift ? -1 : 1) + candidates.length) % candidates.length];
            if (index >= 0 && key !== 'Tab') {
                const [dx, dy] = dir[key];
                const [x, y] = point(n.matrix, n.w / 2, n.h / 2);
                let best = Infinity;
                for (const candidate of candidates) {
                    const [cx, cy] = point(candidate.matrix, candidate.w / 2, candidate.h / 2);
                    const along = (cx - x) * dx + (cy - y) * dy;
                    const score = along + Math.abs((cx - x) * dy - (cy - y) * dx) * 2;
                    if (along > 0 && score < best) {
                        best = score;
                        next = candidate;
                    }
                }
            }
            this.focusOn(next);
            return true;
        }
        return !!modal;
    }
}
module.exports = Input;
