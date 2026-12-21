const {own} = require('./schema');

const scope = (node, key) => {
    for (let n = node; n; n = n.parent) {
        if (n.params && own(n.params, key)) return n;
    }
    return null;
};

const get = (n, key) => {
    const root = scope(n, key);
    return root ? root.params[key] : '';
};

const put = (ui, target, key, value) => {
    if (!target || !key || !['string', 'number', 'boolean'].includes(typeof value)) return;
    if (!target.params) target.params = Object.create(null);
    if (target.params[key] !== value) {
        target.params[key] = value;
        ui.dirty = true;
    }
};

module.exports = {scope, get, put};
