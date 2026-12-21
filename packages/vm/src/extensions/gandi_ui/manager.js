const Tree = require('./tree');
const costumes = require('./costumes');
const schema = require('./schema');
const {point} = require('./layout');
const {Library, styleKeys} = require('./library');

class Manager {
    constructor (runtime) {
        this.runtime = runtime;
        this.schema = schema;
        this.styleKeys = styleKeys;
        this.paused = new Set();
        this.trees = new WeakMap();
        this.images = new WeakMap();
        this.down = new Set();
        this.last = 0;
        runtime.on('SCENE_WILL_SWITCH', () => this.blur());
        runtime.on('PROJECT_RUN_PAUSE', paused => {
            if (paused) this.blur();
        });
        runtime.on('RUNTIME_DISPOSED', () => this.reset());
    }

    blur () {
        if (this.current) {
            this.current.muted = true;
            this.current.cancel();
            this.current.focusOn(null);
            this.current.muted = false;
            this.current.hover = null;
            this.current.dirty = true;
        }
        this.down.clear();
    }

    restoreMember (target) {
        costumes.overlay(target, false);
    }

    restore (ui) {
        if (!ui) return;
        for (const target of ui.members.keys()) this.restoreMember(target);
        for (const target of ui.costumeInstances.keys()) this.restoreMember(target);
    }

    reset () {
        this.restore(this.current);
        this.blur();
        for (const id of this.paused) this.runtime.scenes.resumeScene(id);
        this.paused.clear();
        this.trees = new WeakMap();
        this.current = null;
        this.ctx = null;
        this.renderer = null;
        this.last = 0;
        if (this.runtime.renderer && this.runtime.renderer.setUIOverlay) this.runtime.renderer.setUIOverlay(null);
    }

    resetStage (stage) {
        if (!stage) return;
        this.paused.delete(stage.sceneId);
        const tree = this.trees.get(stage);
        if (!tree) return;
        this.restore(tree);
        if (this.current === tree) this.blur();
        for (const win of tree.windows) win.done = true;
        for (const n of tree.nodes.values()) for (const track of n.tracks.values()) track.done = true;
        this.trees.delete(stage);
    }

    pause (stage, paused) {
        const id = stage.sceneId;
        if (paused && this.runtime.scenes.pauseScene(id)) this.paused.add(id);
        if (!paused && this.paused.delete(id)) this.runtime.scenes.resumeScene(id);
    }

    records (stage) {
        const doc = stage.extensionStorage && stage.extensionStorage.gandiUI;
        return doc && doc.version === 1 && Array.isArray(doc.nodes) ? doc.nodes : [];
    }

    save (stage, nodes) {
        if (nodes.length) stage.extensionStorage.gandiUI = {version: 1, nodes};
        else delete stage.extensionStorage.gandiUI;
        this.pause(stage, false);
        this.resetStage(stage);
        this.runtime.emitProjectChanged();
        this.step();
    }

    preview (stage, rows, scope = '') {
        return new Tree(this, stage, rows, true, scope);
    }

    previewCostume (stage, owner, doc) {
        const ui = this.preview(stage, []);
        ui.library = new Library(this.records(stage));
        const root = costumes.mount(ui, {gandiUI: doc}, '@preview', owner);
        return {ui, root};
    }

    tree (stage = this.runtime.getTargetForStage()) {
        if (!stage) return null;
        const doc = stage.extensionStorage && stage.extensionStorage.gandiUI;
        const existing = this.trees.get(stage);
        if (!existing || existing.document !== doc) {
            if (existing) {
                this.pause(stage, false);
                this.resetStage(stage);
            }
            const tree = new Tree(this, stage, this.records(stage));
            tree.document = doc;
            this.trees.set(stage, tree);
        }
        return this.trees.get(stage);
    }

    step () {
        const rt = this.runtime;
        const renderer = rt.renderer;
        const ui = this.tree();
        const now = rt.projectMSecsNow();
        const dt = this.last && ui === this.current ? Math.max(0, now - this.last) : 0;
        this.last = now;
        if (ui !== this.current) {
            this.restore(this.current);
            this.blur();
            this.current = ui;
            if (ui) ui.dirty = true;
        }
        if (ui) costumes.update(ui);
        if (!ui || !ui.nodes.size) {
            if (this.ctx) {
                if (renderer && renderer.setUIOverlay) renderer.setUIOverlay(null);
                this.ctx = null;
            }
            return;
        }
        if (renderer && renderer.setUIOverlay) {
            // 直接对齐最终帧缓冲的两个维度。由逻辑舞台推算倍率会受取整影响，导致整屏再次插值。
            const {width, height} = renderer.canvas;
            const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(3840 * 2160 / (width * height)));
            const w = Math.max(1, Math.round(width * scale));
            const h = Math.max(1, Math.round(height * scale));
            if (!this.ctx || this.renderer !== renderer || this.ctx.canvas.width !== w || this.ctx.canvas.height !== h) {
                this.renderer = renderer;
                const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                this.ctx = canvas.getContext('2d');
            }
        }
        if (ui.step(dt, this.ctx)) renderer.setUIOverlay(this.ctx.canvas);
        for (const n of ui.nodes.values()) {
            if (!n.actor || !n.onStage) continue;
            const actor = rt.getTargetById(n.actor);
            if (actor && actor.setXY) actor.setXY(...ui.position(n));
        }
    }

    pointer (action, x, y, id = 0) {
        const ui = this.current;
        if (!ui || !ui.nodes.size || this.runtime.paused) return false;
        this.x = x * ui.width;
        this.y = y * ui.height;
        const used = ui.pointer(action, this.x, this.y, id);
        if (action === 'down' && used) this.down.add(id);
        if (action === 'up' || action === 'cancel') return this.down.delete(id) || used;
        return used || this.down.has(id);
    }

    wheel (amount, x, y) {
        const ui = this.current;
        if (!ui || !ui.nodes.size || this.runtime.paused) return false;
        return ui.wheel(x === undefined ? this.x : x * ui.width, y === undefined ? this.y : y * ui.height, amount);
    }

    key (key, shift = false) {
        const ui = this.current;
        return !!(ui && ui.nodes.size && !this.runtime.paused && ui.key(key, shift));
    }

    selectText (ui, n, anchor, caret) {
        const field = this.field;
        if (!field || ui !== this.current || field.ref !== n.ref || n.composition != null) return;
        n.start = Math.min(anchor, caret);
        n.end = Math.max(anchor, caret);
        field.selection = {start: n.start, end: n.end, backwards: anchor > caret, revision: field.selection.revision + 1};
        field.select?.(field.selection);
        ui.dirty = true;
    }

    edit (ui, n, caret) {
        if (ui !== this.current) return;
        if (!n) {
            this.field = null;
        } else {
            n.editing = true;
            n.start = n.end = caret ?? String(n.p.value).length;
            const [x, y] = point(n.matrix, 0, 0);
            this.field = {
                ref: n.ref, value: String(n.p.value), x: x / ui.width, y: y / ui.height,
                width: Math.hypot(n.matrix[0], n.matrix[1]) * n.w / ui.width,
                selection: {start: n.start, end: n.end, backwards: false, revision: 0},
                update: (value, start, end, commit) => {
                    if (ui.focus !== n) return;
                    this.field.value = value;
                    n.composition = commit ? null : value;
                    if (commit) this.setInput(ui, n, value);
                    n.start = start;
                    n.end = end;
                    ui.dirty = true;
                },
                blur: () => {
                    if (ui.focus === n) ui.focusOn(null);
                }
            };
        }
        this.runtime.emit('GANDI_UI_EDIT', this.field);
    }

    setInput (ui, n, value) {
        ui.set(n, 'value', value, 'player');
        if (this.field) this.field.value = String(n.p.value);
    }

    updateMask (ui, n) {
        const mask = n.p.maskMode === 'none' ? null :
            this.picture(ui, n.p.maskSprite || n.owner?.getName(), n.p.maskImage);
        if (mask !== n.mask) {
            n.mask = mask;
            ui.dirty = true;
        }
    }

    updateSprite (ui, n, item) {
        const rt = this.runtime;
        const target = name => name && rt.getSpriteTargetByName(name);
        const actor = n.badge ? n.parent === ui.root ? n.badge : null : target(n.p.follow);
        const m = rt.renderer && rt.renderer._projection;
        const bounds = n.badge && actor && actor.drawableID != null && m && actor.getBounds?.();
        const x = actor && actor.x;
        const y = bounds ? bounds.top : actor && actor.y;
        const pos = actor && m ? [
            (1 + m[0] * x + m[4] * y + m[12]) * ui.width / 2,
            (1 - m[1] * x - m[5] * y - m[13]) * ui.height / 2
        ] : actor ? [ui.width / 2 + x, ui.height / 2 - y] : null;
        if (!!pos !== !!n.world || (pos && (n.world[0] !== pos[0] || n.world[1] !== pos[1]))) {
            n.world = pos;
            ui.dirty = true;
        }
        const name = n.p.itemCostume && item !== undefined ? String(item) : n.p.image;
        const image = n.member ? n.content ? null : this.assetPicture(ui, n.costume) :
            n.p.sprite ? this.picture(ui, n.p.sprite, name) :
                name && n.binding?.props?.image !== undefined && n.owner ? this.picture(ui, n.owner.getName(), name) :
                    this.vector(ui, n.artwork);
        if (image !== n.image) {
            n.image = image;
            ui.dirty = true;
        }
    }

    // 画板图层只作为图片解码，绝不将作品里的 SVG 注入编辑器 DOM。
    vector (ui, art) {
        if (!art || typeof art.svg !== 'string' || typeof art !== 'object') return null;
        if (!this.images.has(art)) {
            const entry = {pending: true, image: null};
            this.images.set(art, entry);
            const finish = image => {
                entry.image = image;
                entry.pending = false;
            };
            if (typeof Image === 'function') {
                const url = URL.createObjectURL(new Blob([art.svg], {type: 'image/svg+xml'}));
                const img = new Image();
                img.onload = img.onerror = () => {
                    URL.revokeObjectURL(url);
                    finish(img.naturalWidth ? img : null);
                };
                img.src = url;
            } else if (this.runtime.renderer && this.runtime.renderer.rasterUI) {
                this.runtime.renderer.rasterUI(art.svg).then(finish, () => finish(null));
            } else finish(null);
        }
        const entry = this.images.get(art);
        if (entry.pending) ui.waitingForImage = true;
        return entry.image;
    }

    picture (ui, sprite, name) {
        if (!sprite) return null;
        const rt = this.runtime;
        const source = sprite === '@stage' ? ui.stage : ui.preview ?
            rt.scenes.peerTargets(ui.stage).find(t => !t.isStage && t.getName() === sprite) :
            rt.getSpriteTargetByName(sprite);
        const costumes = source && source.sprite && source.sprite.costumes;
        const costume = costumes && (name ? costumes.find(c => c.name === name) : costumes[source.currentCostume]);
        return this.assetPicture(ui, costume);
    }

    assetPicture (ui, costume) {
        const rt = this.runtime;
        const asset = costume && costume.asset;
        if (!asset) return null;
        if (asset && !this.images.has(asset)) {
            const entry = {image: null, pending: true};
            this.images.set(asset, entry);
            const finish = image => {
                entry.pending = false;
                entry.image = image;
            };
            if (typeof Image === 'function' && asset.encodeDataURI) {
                const img = new Image();
                img.onload = () => finish(img);
                img.onerror = () => finish(null);
                img.src = asset.encodeDataURI();
            } else if (costume.dataFormat === 'svg' && rt.renderer && rt.renderer.rasterUI) {
                rt.renderer.rasterUI(new TextDecoder().decode(asset.data)).then(finish, () => finish(null));
            } else if (typeof createImageBitmap === 'function' && asset.data) {
                createImageBitmap(new Blob([asset.data], {type: asset.assetType.contentType})).then(finish, () => finish(null));
            } else finish(null);
        }
        const entry = this.images.get(asset);
        if (entry.pending) ui.waitingForImage = true;
        return entry.image;
    }
}
module.exports = Manager;
