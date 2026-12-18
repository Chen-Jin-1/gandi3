// 换上的矢量造型还没转好时先照旧画原来那张（_skinHolds）：期限、每帧重复换同一张、换成别的（#833）。
// 不需要 GL：只用到 RenderWebGL 里管 drawable 和等待表的那几个方法，皮肤是假的。
const tap = require('tap');

global.window = global.window || {};
global.document = global.document || {createElement: () => ({getContext: () => {}})};
let now = 1000;
global.performance = {now: () => now};

const RenderWebGL = require('../../src/RenderWebGL.js');
const LayerManager = require('../../src/LayerManager.js');
const RenderConstants = require('../../src/RenderConstants.js');

const makeRenderer = () => {
    const r = Object.create(RenderWebGL.prototype);
    r._allDrawables = [];
    r._allSkins = [];
    r._drawList = [];
    r._drawOrderIndex = [];
    r._skinHolds = new Map();
    r._offstage = new Map();
    r._createOffstage = null;
    r._sceneSkins = new Set();
    r._nextDrawableId = RenderConstants.ID_NONE + 1;
    r._groupOrdering = [];
    r._layerGroups = {};
    r.layerManager = new LayerManager(r);
    r.tilemap = {picking: false, _drawableDestroyed: () => {}};
    r.dirty = false;
    r.setLayerGroupOrdering(['background', 'video', 'pen', 'sprite']);
    return r;
};

/** 假皮肤：pending 为真时「图还没到」。 */
const fakeSkin = (r, id, pending) => {
    const skin = {id, pending, hurried: 0, picturePending () { return this.pending; }, prepare () {},
        hurryPicture () { this.hurried++; }};
    r._allSkins[id] = skin;
    return skin;
};

/** 不经过 Drawable 的 skin 设值器（它要碰皮肤的事件），直接放一个记 skin 的对象。 */
const plainDrawable = r => {
    const id = r._nextDrawableId++;
    r._allDrawables[id] = {skin: null};
    return id;
};

tap.test('每帧都换成同一张还没到的造型：期限不往后推，到期就换上', t => {
    const r = makeRenderer();
    const red = fakeSkin(r, 1, false);
    const blue = fakeSkin(r, 2, true);
    const d = plainDrawable(r);
    r.updateDrawableSkinId(d, red.id);
    t.equal(r._allDrawables[d].skin, red, '先穿红的');

    r.updateDrawableSkinId(d, blue.id);
    t.equal(r._allDrawables[d].skin, red, '蓝的没到：照旧画红的');
    const until = r._skinHolds.get(r._allDrawables[d]).until;

    // 脚本每帧「换成蓝」，一帧 33 ms，跑 3 秒
    for (let i = 0; i < 90; i++) {
        now += 33;
        r.updateDrawableSkinId(d, blue.id);
        r._releaseSkinHolds(false);
    }
    t.equal(r._skinHolds.get(r._allDrawables[d]) && r._skinHolds.get(r._allDrawables[d]).until, void 0, '等待记录没了');
    t.equal(r._allDrawables[d].skin, blue, '两秒到了：换成蓝的（图到不了就画空的），不再一直画红的');
    t.ok(until <= 1000 + 2000, '期限是第一次换的时候定的');
    t.ok(blue.hurried > 1, '重复换的时候照样催它');
    t.end();
});

tap.test('图到了马上换上；等的时候换成第三张就等第三张', t => {
    const r = makeRenderer();
    const red = fakeSkin(r, 1, false);
    const blue = fakeSkin(r, 2, true);
    const green = fakeSkin(r, 3, true);
    const d = plainDrawable(r);
    r.updateDrawableSkinId(d, red.id);
    r.updateDrawableSkinId(d, blue.id);
    r.updateDrawableSkinId(d, green.id);
    t.equal(r._skinHolds.get(r._allDrawables[d]).skin, green, '等的是最后换的那张');
    green.pending = false;
    r._releaseSkinHolds(false);
    t.equal(r._allDrawables[d].skin, green);
    t.equal(r._skinHolds.size, 0);

    // 换回已经到了的那张：不等
    r.updateDrawableSkinId(d, red.id);
    t.equal(r._allDrawables[d].skin, red);
    t.end();
});
