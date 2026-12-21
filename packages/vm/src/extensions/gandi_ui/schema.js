// 存档、积木和设计器共用这一套字段。只接受白名单内的标量，作品不能写入运行状态。
const kinds = {
    panel: '面板', group: '容器', label: '文字', button: '按钮', slider: '滑杆', toggle: '开关',
    progress: '进度条', input: '输入框', image: '图片', scroll: '滚动区', list: '列表', canvas: '画布'
};
const options = {
    maskMode: {none: '关闭', alpha: '透明度蒙版', inverse: '反向蒙版'},
    fillMode: {none: '完整', right: '向右', left: '向左', up: '向上', down: '向下', radial: '顺时针', center: '中央展开'},
    layout: {free: '自由', column: '竖排', row: '横排', grid: '网格', wrap: '换行', radial: '环形', path: '沿路径'},
    align: {center: '居中', left: '左对齐', right: '右对齐'},
    fit: {fixed: '固定', width: '按内容定宽', height: '按内容定高', stretch: '填满父级宽度', content: '内容撑开'},
    hit: {auto: '自动', block: '接收', pass: '穿透', ignore: '整组穿透'},
    overflow: {wrap: '换行', ellipsis: '省略', clip: '裁切'},
    appearance: {auto: '默认与造型', custom: '只画自定义外观', none: '仅交互'},
    slot: {free: '普通子元素', thumb: '跟随滑块', fill: '跟随填充宽度', track: '跟随轨道'},
    imageFit: {stretch: '拉伸', contain: '等比适应', cover: '等比铺满', tile: '平铺'},
    entrance: {scale: '缩放', fade: '淡入', slide: '滑入'},
    easing: {linear: '线性', in: '缓入', out: '缓出', smooth: '缓入缓出', back: '回弹', elastic: '弹性', bounce: '弹跳'}
};
const parts = {
    hoverImage: '悬停造型', pressedImage: '按下造型', focusImage: '焦点造型', disabledImage: '禁用造型',
    onImage: '开启造型', trackImage: '轨道造型', fillImage: '填充造型', thumbImage: '滑块造型'
};
const fields = {
    floating: '脱离自动布局',
    pathPoints: '路径点 JSON',
    parameter: '绑定参数', maxWidth: '最大宽度', maxHeight: '最大高度', inertia: '惯性滚动', reflow: '重排动画秒数',
    maskMode: '蒙版模式', maskSprite: '蒙版角色', maskImage: '蒙版造型', ripple: '按下涟漪', rippleColor: '涟漪颜色', rippleTime: '涟漪秒数',
    fillMode: '填充方向', fillPercent: '填充比例 %', sliceTop: '上边距', sliceBottom: '下边距', sliceLeft: '左边距', sliceRight: '右边距',
    x: 'X', y: 'Y', width: '宽度', height: '高度', anchorX: '横向锚点 %', anchorY: '纵向锚点 %',
    pivotX: '横向轴心 %', pivotY: '纵向轴心 %', dx: '水平偏移', dy: '垂直偏移', scale: '缩放 %',
    rotation: '旋转', opacity: '不透明度 %', visible: '显示', enabled: '启用', hit: '接收输入',
    layout: '布局', fit: '尺寸方式', padding: '内边距', gap: '间隔', columns: '列数', orbit: '环形半径',
    clip: '裁切子元素', scroll: '滚动位置', rowHeight: '行高', list: '来源列表', template: '行模板',
    text: '文字', font: '字体', fontSize: '字号', bold: '粗体', align: '文字对齐', overflow: '文字溢出',
    spacing: '字距', leading: '行距', reveal: '可见字数', color: '文字颜色', bg: '背景色', accent: '强调色',
    radius: '圆角', stroke: '描边颜色', border: '描边宽度', shadow: '阴影', image: '造型名', sprite: '角色名',
    appearance: '绘制方式', slot: '部件位置', imageFit: '造型缩放', pixelated: '像素画', iconSize: '图标大小',
    itemCostume: '列表项作造型名', entrance: '入场方式',
    trackColor: '轨道颜色', thumbColor: '滑块颜色', trackHeight: '轨道高度', thumbSize: '滑块大小',
    hoverColor: '悬停叠色', pressedColor: '按下叠色', ...parts,
    slice: '九宫格边距', value: '值', min: '最小值', max: '最大值', step: '步长', bind: '关联变量',
    writable: '双向同步', draggable: '允许拖动', follow: '跟随角色', data: '自定义数据', duration: '入场秒数', easing: '入场缓动',
    spring: '回弹力度', frequency: '弹性次数', damping: '衰减速度', backdropBlur: '弹窗后方界面模糊'
};
const defaults = {
    floating: false,
    pathPoints: '[[-100,0],[0,40],[100,0]]',
    parameter: '', maxWidth: 0, maxHeight: 0, inertia: false, reflow: 0,
    maskMode: 'none', maskSprite: '', maskImage: '', ripple: false, rippleColor: '#ffffff66', rippleTime: 0.42,
    fillMode: 'none', fillPercent: 100, sliceTop: -1, sliceBottom: -1, sliceLeft: -1, sliceRight: -1,
    x: 0, y: 0, width: 160, height: 36, anchorX: 50, anchorY: 50, pivotX: 50, pivotY: 50,
    dx: 0, dy: 0, scale: 100, rotation: 0, opacity: 100, visible: true, enabled: true, hit: 'auto',
    layout: 'free', fit: 'fixed', padding: 0, gap: 8, columns: 2, orbit: 72, clip: false, scroll: 0,
    rowHeight: 36, list: '', template: '', text: '', font: 'sans-serif', fontSize: 16, bold: false,
    align: 'center', overflow: 'ellipsis', spacing: 0, leading: 4, reveal: -1, color: '#f8fafc',
    bg: 'transparent', accent: '#50debd', radius: 8, stroke: '#86a5c5', border: 0, shadow: 0,
    image: '', sprite: '', slice: 0, value: 0, min: 0, max: 100, step: 1, bind: '', writable: true,
    appearance: 'auto', slot: 'free', imageFit: 'stretch', pixelated: false, iconSize: 0,
    itemCostume: false, entrance: 'scale',
    trackColor: '#475771', thumbColor: '', trackHeight: 0, thumbSize: 0,
    hoverColor: '#ffffff1a', pressedColor: '#00000033',
    ...Object.fromEntries(Object.keys(parts).map(key => [key, ''])),
    draggable: false, follow: '', data: '', duration: 0, easing: 'back', spring: 1.7, frequency: 3, damping: 7, backdropBlur: 0
};
const specific = {
    panel: {width: 288, height: 252, bg: '#19253b', radius: 16, padding: 16, shadow: 12, layout: 'column'},
    group: {width: 240, height: 144},
    button: {width: 144, bg: '#6055d9', bold: true},
    label: {height: 28, color: '#283451'},
    input: {bg: '#303e55', align: 'left', value: '', padding: 9},
    slider: {width: 192, height: 24, value: 50}, toggle: {width: 48, height: 26, max: 1},
    progress: {height: 12, value: 65}, image: {width: 80, height: 80},
    canvas: {height: 120}, scroll: {height: 160, width: 220, layout: 'column', clip: true},
    list: {height: 180, width: 220, bg: '#19253b', clip: true, padding: 6, gap: 4, text: '{item}'}
};
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = value => clamp(Number(value) || 0, -10000000, 10000000);
const positive = new Set(['width', 'height', 'padding', 'gap', 'radius', 'border', 'shadow', 'slice', 'scroll', 'step', 'duration',
    'iconSize', 'thumbSize', 'trackHeight']);
const coerce = (key, value, kind) => {
    if (own(options, key)) {
        const table = options[key];
        if (own(table, value)) return String(value);
        return Object.keys(table).find(k => table[k] === value) || defaults[key];
    }
    if (key === 'value' && kind === 'input') return String(value);
    if (typeof defaults[key] === 'boolean') return ![false, 0, '', '0', 'false', '否', '关'].includes(value);
    if (typeof defaults[key] === 'string') return String(value);
    const v = num(value);
    if (positive.has(key)) return Math.max(0, v);
    if (key === 'columns' || key === 'rowHeight' || key === 'fontSize') return clamp(Math.floor(v), 1, 4096);
    if (key === 'backdropBlur') return clamp(v, 0, 32);
    if (key === 'opacity' || key === 'fillPercent') return clamp(v, 0, 100);
    if (key === 'rippleTime' || key === 'reflow') return clamp(v, 0, 30);
    if (key === 'maxWidth' || key === 'maxHeight') return Math.max(0, v);
    return v;
};
const create = (kind, name, parent = '', id = '') => Object.assign(
    {kind, name, parent, id}, defaults, specific[kind], kind === 'label' || kind === 'button' ? {text: name} : {}
);
const ease = (mode, t, params = defaults) => {
    t = clamp(t, 0, 1);
    if (t === 0 || t === 1) return t;
    switch (mode) {
    case 'in': return t * t * t;
    case 'out': return 1 - Math.pow(1 - t, 3);
    case 'smooth': return t * t * (3 - 2 * t);
    case 'back': {
        const s = clamp(params.spring, 0, 12);
        return 1 + Math.pow(t - 1, 2) * ((s + 1) * (t - 1) + s);
    }
    case 'elastic': return 1 - Math.exp(-clamp(params.damping, 0, 40) * t) *
        Math.cos(t * 2 * Math.PI * clamp(params.frequency, 0.25, 20)) * (1 - t * t);
    case 'bounce': {
        if (t < 1 / 2.75) return 7.5625 * t * t;
        if (t < 2 / 2.75) return 7.5625 * Math.pow(t - 1.5 / 2.75, 2) + 0.75;
        if (t < 2.5 / 2.75) return 7.5625 * Math.pow(t - 2.25 / 2.75, 2) + 0.9375;
        return 7.5625 * Math.pow(t - 2.625 / 2.75, 2) + 0.984375;
    }
    default: return t;
    }
};
// 造型名允许含斜杠、花括号、中文和空格，只有占位符分隔符需要转义。
const escapeName = value => String(value).replace(/[%{}\/\r\n]/g, ch => encodeURIComponent(ch));
const iconToken = (sprite, costume) => `{icon:${escapeName(sprite)}/${escapeName(costume)}}`;
const iconRef = token => {
    const match = /^\{icon:([^{}\/]*)\/([^{}\/]*)\}$/.exec(token);
    if (!match) return null;
    try {
        return {sprite: decodeURIComponent(match[1]), image: decodeURIComponent(match[2])};
    } catch (e) {
        return null;
    }
};
const thumbRadius = n => Math.min(n.p.thumbSize ? n.p.thumbSize / 2 : Math.min(10, n.h / 2), n.w / 2);
const sliderParts = n => {
    const {w, h, p} = n;
    const toggle = p.kind === 'toggle';
    const amount = toggle ? Number(!!p.value) : clamp((p.value - p.min) / (p.max - p.min || 1), 0, 1);
    const inset = toggle ? Math.min(w, h) / 2 : p.kind === 'slider' ? thumbRadius(n) : 0;
    const x = inset + amount * (w - inset * 2);
    return {x, fill: toggle ? amount * w : x, size: toggle ? p.thumbSize || Math.max(0, inset * 2 - 6) : inset * 2,
        height: p.trackHeight || (p.kind === 'slider' ? Math.min(h, 6) : h)};
};
module.exports = {kinds, fields, defaults, options, create, coerce, clamp, num, own, ease, parts, iconToken, iconRef, thumbRadius, sliderParts};
