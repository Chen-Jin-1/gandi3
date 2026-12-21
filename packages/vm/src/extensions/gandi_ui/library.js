const {own, fields, kinds, parts} = require('./schema');

// 共享外观不改变布局、内容、动画、数值和行为。覆盖记录只存作者实际改过的键。
const styleKeys = [
    'sliceTop', 'sliceRight', 'sliceBottom', 'sliceLeft', 'ripple', 'rippleColor', 'rippleTime', 'maskMode', 'maskSprite', 'maskImage',
    'bg', 'color', 'accent', 'radius', 'border', 'stroke', 'shadow', 'font', 'fontSize', 'bold', 'spacing',
    'leading', 'iconSize', 'imageFit', 'sprite', 'image', 'slice', 'appearance', 'pixelated', 'trackColor',
    'thumbColor', 'trackHeight', 'thumbSize', 'hoverColor', 'pressedColor', ...Object.keys(parts)
];

class Library {
    constructor (records) {
        this.byName = new Map();
        this.children = new Map();
        this.templates = new Map();
        if (!Array.isArray(records)) return;
        for (const row of records) {
            if (!row || typeof row.name !== 'string' || !row.name || this.byName.has(row.name) || !own(kinds, row.kind)) continue;
            this.byName.set(row.name, row);
            const parent = row.parent || '';
            if (!this.children.has(parent)) this.children.set(parent, []);
            this.children.get(parent).push(row);
        }
    }

    // 组件根只保留在库里。实例只存位置、定义名和局部覆盖，不把生成的子树写回作品。
    mount (tree, scope) {
        const rows = scope ? [this.byName.get(scope)] : this.children.get('') || [];
        for (const row of rows) {
            if (!row || (!scope && row.unit === 'component')) continue;
            this.mountRow(tree, tree.root, row);
        }
    }

    // 用于列表的组件不挂到舞台上，避免生成第二套可交互的节点。
    template (tree, name) {
        if (this.templates.has(name)) return this.templates.get(name);
        const root = this.byName.get(name);
        if (!root || root.unit !== 'component') return null;
        const build = (row, depth) => {
            const node = {p: tree.properties(row.kind, row.name, '', row), artwork: row.artwork,
                children: [], art: []};
            if (row.styleFrom) {
                node.styleFrom = row.styleFrom;
                node.source = Object.create(null);
                node.localStyle = new Set(Array.isArray(row.localStyle) ? row.localStyle : []);
                tree.syncStyle(node);
            }
            if (depth < 12) {
                node.children = (this.children.get(row.name) || []).filter(c => c.kind !== 'list')
                    .map(c => build(c, depth + 1));
            }
            return node;
        };
        const template = build(root, 0);
        this.templates.set(name, template);
        return template;
    }

    mountRow (tree, parent, row) {
        if (row.instanceOf) return this.instantiate(tree, row.instanceOf, parent, row.name, row);
        const node = tree.add(row.kind, row.name, parent, row);
        if (!node) return null;
        node.styleFrom = typeof row.styleFrom === 'string' ? row.styleFrom : '';
        node.localStyle = new Set(Array.isArray(row.localStyle) ? row.localStyle : []);
        for (const child of this.children.get(row.name) || []) this.mountRow(tree, node, child);
        return node;
    }

    instantiate (tree, source, parent, name, instance = {}) {
        const definition = this.byName.get(source);
        if (!definition || definition.unit !== 'component' || !parent || !name || tree.get(name)) return null;
        const patches = instance.patches;
        const visit = (row, container) => {
            const root = row === definition;
            const key = row.id || row.name;
            const overrides = patches && own(patches, key) ? patches[key] : null;
            const values = {...row};
            if (root) {
                values.x = instance.x || 0;
                values.y = instance.y || 0;
                values.visible = instance.visible !== false;
            }
            if (overrides && typeof overrides === 'object') {
                for (const k of Object.keys(overrides)) if (own(fields, k)) values[k] = overrides[k];
            }
            values.id = instance.id ? root ? instance.id : instance.id + '/' + key : '';
            const node = tree.add(row.kind, root ? name : name + '/' + row.name, container, values);
            if (!node) return null;
            node.origin = row.name;
            node.instance = name;
            node.definition = source;
            node.styleFrom = row.styleFrom;
            node.localStyle = new Set([...(Array.isArray(row.localStyle) ? row.localStyle : []),
                ...Object.keys(overrides || {})]);
            node.partKey = key;
            for (const child of this.children.get(row.name) || []) {
                if (!visit(child, node)) {
                    tree.remove(node);
                    return null;
                }
            }
            return node;
        };
        return visit(definition, parent);
    }
}
module.exports = {Library, styleKeys};
