const {own, kinds} = require('./schema');

// A costume stores only its definition. Each sprite/clone owns a distinct set
// of live nodes, so editing a slider never mutates the shared costume.
const definition = costume => {
    const doc = costume && costume.gandiUI;
    return doc && doc.version === 1 && Array.isArray(doc.nodes) && doc.nodes.length ? doc : null;
};

const layerKey = (costume, id) => '@layer:' + JSON.stringify([costume.id, id]);

const mount = (ui, costume, name, owner, container = ui.root) => {
    const doc = definition(costume);
    if (!doc || !name || ui.get(name)) return null;
    const root = ui.add('group', name, container, {width: doc.width, height: doc.height, radius: 0});
    if (!root) return null;
    root.owner = owner;
    root.partsByName = new Map();
    root.partsById = new Map();
    for (const row of doc.nodes) {
        if (!row || !own(kinds, row.kind) || typeof row.name !== 'string' || !row.name) continue;
        const parent = row.parent ? root.partsByName.get(row.parent) : root;
        const n = parent && ui.add(row.kind, name + '/' + row.name, parent, {...row, id: ''});
        if (!n) {
            ui.remove(root);
            return null;
        }
        n.owner = owner;
        if (row.id) {
            n.layerKey = layerKey(costume, row.id);
            root.partsById.set(n.layerKey, n);
        }
        n.origin = row.name;
        n.instance = name;
        root.partsByName.set(row.name, n);
    }
    return root;
};

// Keep the Scratch visible flag intact. Only suppress the flat copy while
// the UI compositor owns the artwork.
const overlay = (target, active) => {
    if (!!target._uiCostumeActive === active) return;
    target._uiCostumeActive = active;
    if (target.renderer && target.drawableID != null) {
        target.renderer.updateDrawableVisible(target.drawableID,
            !active && target.visible && !target._animVis?.hide);
        target.runtime.requestRedraw();
    }
};

const sync = (ui, target) => {
    if (ui.members.has(target)) return ui.members.get(target).content || null;
    const costume = target.sprite?.costumes?.[target.currentCostume];
    const doc = definition(costume);
    let entry = ui.costumeInstances.get(target);
    const active = doc && !doc.manual && !target.isStage && !target.tilemapState && target._sceneView == null;
    if (entry && (!active || entry.doc !== doc || entry.costume !== costume || !ui.refs.has(entry.root.ref))) {
        if (ui.refs.has(entry.root.ref)) ui.remove(entry.root);
        ui.costumeInstances.delete(target);
        entry = null;
    }
    if (!active) {
        overlay(target, false);
        return null;
    }
    if (!entry) {
        const root = mount(ui, costume, '@costume:' + target.id, target);
        if (!root) {
            overlay(target, false);
            return null;
        }
        entry = {root, doc, costume};
        root.p.pivotY = Number.isFinite(doc.pivotY) ? doc.pivotY : 50;
        ui.costumeInstances.set(target, entry);
    }
    overlay(target, true);
    const root = entry.root;
    const visible = !!target.visible && !target._animVis?.hide;
    if (root.p.visible !== visible) ui.set(root, 'visible', visible);
    const position = target._visPosition ? target._visPosition() : [target.x, target.y];
    const direction = target._getRenderedDirectionAndScale?.();
    const scale = direction?.scale?.[0] ?? target.size ?? 100;
    const scaleY = direction?.scale?.[1] ?? Math.abs(scale);
    const angle = (direction?.direction ?? target.direction ?? 90) - 90;
    const opacity = 100 - (target._visEffect ? target._visEffect('ghost') : target.effects?.ghost || 0);
    const p = root.p;
    p.pivotX = Number.isFinite(doc.pivotX) ? doc.pivotX : 50;
    if (p.x !== position[0] || p.y !== position[1] || p.scale !== scale ||
        p.rotation !== angle || root.scaleY !== scaleY || p.opacity !== opacity) {
        Object.assign(p, {x: position[0], y: position[1], scale, rotation: angle, opacity});
        root.scaleY = scaleY;
        ui.dirty = true;
    }
    return root;
};

const belongs = (rt, stage, target) => !rt.scenes || !stage.sceneId || target.sceneId === stage.sceneId ||
    rt.scenes.isInScene(target, stage.sceneId);

const update = ui => {
    const rt = ui.host.runtime;
    const stage = ui.stage;
    for (const [target, member] of ui.members) {
        if (rt.getTargetById(target.id) !== target || !belongs(rt, stage, target)) ui.remove(member);
        else updateMember(ui, member);
    }
    for (const [target, badge] of ui.badges) {
        if (rt.getTargetById(target.id) !== target || !belongs(rt, stage, target)) ui.remove(badge);
        else {
            const visible = target.visible && !target._animVis?.hide;
            if (visible !== badge.p.visible) ui.set(badge, 'visible', visible);
        }
    }
    for (const root of ui.manualCostumes) {
        if (rt.getTargetById(root.owner.id) !== root.owner) ui.remove(root);
    }
    for (const [target, entry] of ui.costumeInstances) {
        if (rt.getTargetById(target.id) === target && belongs(rt, stage, target)) continue;
        if (ui.refs.has(entry.root.ref)) ui.remove(entry.root);
        ui.costumeInstances.delete(target);
        overlay(target, false);
    }
    for (const target of rt.targets || []) {
        if (target.isStage || !(target._uiCostumeActive || target.sprite?.costumes?.[target.currentCostume]?.gandiUI)) continue;
        if (!belongs(rt, stage, target)) continue;
        sync(ui, target);
    }
};

// 容器只接管显示。克隆体仍是原来的 target，局部变量、脚本和造型切换互相独立。
const updateMember = (ui, node) => {
    const target = node.member;
    const costume = target.sprite.costumes[target.currentCostume];
    const doc = definition(costume);
    const dir = target._getRenderedDirectionAndScale?.();
    const sx = dir?.scale?.[0] ?? target.size ?? 100;
    const sy = dir?.scale?.[1] ?? Math.abs(sx);
    const resolution = costume?.bitmapResolution || 1;
    const w = doc?.width || (costume?.size?.[0] || 1) / resolution;
    const h = doc?.height || (costume?.size?.[1] || 1) / resolution;
    const angle = (dir?.direction ?? 90) - 90;
    const visible = !!costume && target.visible && !target._animVis?.hide;
    const opacity = 100 - (target._visEffect ? target._visEffect('ghost') : target.effects?.ghost || 0);
    const px = doc?.pivotX ?? (costume?.rotationCenterX ?? w * resolution / 2) * 100 / resolution / w;
    const py = doc?.pivotY ?? (costume?.rotationCenterY ?? h * resolution / 2) * 100 / resolution / h;
    const fields = {width: w * Math.abs(sx) / 100, height: h * Math.abs(sy) / 100, visible,
        pivotX: px, pivotY: py, rotation: angle, opacity, scale: sx < 0 ? -100 : 100};
    const scaleY = sy < 0 ? -100 : 100;
    if (node.scaleY !== scaleY) ui.dirty = true;
    node.scaleY = scaleY;
    for (const key of Object.keys(fields)) if (node.p[key] !== fields[key]) ui.set(node, key, fields[key]);
    if (node.costume !== costume || node.doc !== doc) {
        if (node.content) ui.remove(node.content);
        node.costume = costume;
        node.doc = doc;
        node.content = doc ? mount(ui, costume, node.p.name + '/@layers', target, node) : null;
        ui.dirty = true;
    }
    if (node.content) {
        node.content.scaleY = Math.abs(sy);
        if (node.content.p.scale !== Math.abs(sx)) ui.set(node.content, 'scale', Math.abs(sx));
    }
    const brightness = target._visEffect ? target._visEffect('brightness') : target.effects?.brightness || 0;
    const hue = target._visEffect ? target._visEffect('color') : target.effects?.color || 0;
    if (node.brightness !== brightness || node.hue !== hue) {
        node.brightness = brightness;
        node.hue = hue;
        ui.dirty = true;
    }
    overlay(target, true);
};

const join = (ui, target, parent, x, y) => {
    if (!parent || !target || target.isStage || target.tilemapState || target._sceneView != null) return null;
    const entry = ui.costumeInstances.get(target);
    const old = ui.members.get(target);
    for (let n = parent; n; n = n.parent) if (n === old || n === entry?.root) return null;
    const node = old || ui.add('image', '@member:' + target.id, parent, {hit: 'block', radius: 0});
    if (!node) return null;
    if (entry) {
        ui.remove(entry.root);
        ui.costumeInstances.delete(target);
    }
    if (node.parent !== parent) ui.reparent(node, parent, parent.children.length);
    ui.members.set(target, node);
    node.member = node.owner = target;
    const tag = ui.badges.get(target);
    if (tag && tag.parent !== node) {
        ui.reparent(tag, node, node.children.length);
        ui.set(tag, 'anchorY', 0);
    }
    ui.set(node, 'x', x);
    ui.set(node, 'y', y);
    updateMember(ui, node);
    return node;
};

const badge = (ui, target, costume, x, y) => {
    if (!target || target.isStage || !definition(costume)) return null;
    ui.remove(ui.badges.get(target));
    const member = ui.members.get(target);
    const node = mount(ui, costume, '@badge:' + target.id, target, member || ui.root);
    if (!node) return null;
    node.badge = target;
    ui.badges.set(target, node);
    Object.assign(node.p, {x, y, pivotY: 100, anchorY: member ? 0 : 50, hit: 'ignore'});
    return node;
};

module.exports = {definition, mount, sync, update, overlay, layerKey, join, badge};
