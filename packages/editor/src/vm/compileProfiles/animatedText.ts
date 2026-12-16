import {fnv, sourceOf} from './methodSource';

interface TextState {
    skinId: number | null;
    visible: boolean;
    text: string;
    font: string;
    size: number;
    color: string;
    maxWidth: number;
    align: string;
    strokeWidth: number;
    strokeColor: string;
    rainbow: boolean;
    gradient?: unknown;
    lineBreak?: string;
    userDefinedLineHeight?: number;
}

interface TextSkin {
    _size: number[];
    _rotationCenter: number[];
    _canvas: HTMLCanvasElement;
    _text: string;
    _lines: string[];
    _renderedScale: number;
    style: {ALIGN: string; STROKE_WIDTH: number; RAINBOW: boolean; GRADIENT?: unknown;
        COLOR: string; FONT_SIZE: number; VERTICAL_PADDING: number};
    _textureDirty: boolean;
    _textDirty: boolean;
    measurementProvider: {_cache: object; measureText(text: string): number};
    textWrapper: {_cache: object};
    _restyleCanvas(): void;
    _reflowLines(scale: number): void;
    _renderText(scale: number): void;
    getTexture(scale?: number[]): unknown;
    emit(event: string): void;
}

interface Target {
    drawableID: number;
}

interface Extension {
    runtime: {renderer: {
        _allSkins: TextSkin[];
        _nativeSize: number[];
        gl: WebGLRenderingContext;
        updateDrawableSkinId(drawable: number, skin: number): void;
    }};
    _renderText(target: Target): void;
    _getTextState(target: Target): TextState;
}

// 只比较 setTextAndStyle 真正读取的字段。动画进度、可见性和 Promise 仍由原积木处理。
const sameStyle = (a: TextState, b: TextState): boolean =>
    a.font === b.font && a.size === b.size && a.color === b.color &&
    a.maxWidth === b.maxWidth && a.align === b.align && a.strokeWidth === b.strokeWidth &&
    a.strokeColor === b.strokeColor && a.rainbow === b.rainbow && a.gradient === b.gradient &&
    a.lineBreak === b.lineBreak && a.userDefinedLineHeight === b.userDefinedLineHeight;

const resetMeasurements = (skin: TextSkin): void => {
    // 原缓存只按字符串、换行宽度区分。测量也要使用实际绘制的 sans-serif 回退字体。
    skin.measurementProvider._cache = Object.create(null);
    skin.textWrapper._cache = Object.create(null);
    skin._restyleCanvas();
};

const knownSkin = (skin: TextSkin): boolean =>
    fnv(sourceOf(skin, ['setTextAndStyle', '_renderText', '_reflowLines', 'getTexture',
        'calculateTextDimensions'])) === '87a64a61' &&
    fnv(sourceOf(skin.measurementProvider, ['setFontAndSize', 'measureText'])) === '80f4a650' &&
    fnv(sourceOf(skin.textWrapper, ['wrapText'])) === '57186a68';

// 分数、计时器常常只改一行字。画布像素尺寸不变时保留缓冲区，避免每帧重设宽高和字体。
const drawSingleLine = (skin: TextSkin, scale: number): boolean => {
    const style = skin.style;
    if (scale !== skin._renderedScale || style.STROKE_WIDTH !== 0 || style.RAINBOW || style.GRADIENT) return false;
    if (skin._textDirty) skin._reflowLines(scale);
    const canvas = skin._canvas;
    const [width, height] = skin._size;
    if (skin._lines.length !== 1 || !canvas.width || !canvas.height ||
        canvas.width !== Math.ceil(width * scale) || canvas.height !== Math.ceil(height * scale)) return false;

    const ctx = canvas.getContext('2d')!;
    const text = skin._lines[0];
    const right = style.ALIGN === 'abs_right';
    const spare = width - skin.measurementProvider.measureText(text);
    let x = 0;
    if (style.ALIGN === 'center') x = spare / 2;
    if (right || style.ALIGN === 'right') x = spare;
    const baseline = 0.9 * style.FONT_SIZE;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#000';
    ctx.fillStyle = style.COLOR;
    ctx.fillText(text, x, baseline + style.VERTICAL_PADDING);
    skin._rotationCenter = [style.ALIGN === 'abs_left' ? 0 : right ? width : width / 2, baseline];
    return true;
};

const onInstance = (ext: Extension): (() => void) | undefined => {
    const renderer = ext.runtime?.renderer;
    if (!renderer || fnv(sourceOf(ext, ['_renderText', '_getTextState', 'setFont'])) !== '6b203250' ||
        fnv(sourceOf(renderer, ['updateTextCostumeSkin'])) !== 'b36c96da') return;

    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    const entries = new WeakMap<TextSkin, {state: TextState; fontCount?: number; changes: number; restore(): void}>();
    const install = (skin: TextSkin, state: TextState): void => {
        if (!knownSkin(skin)) return;
        resetMeasurements(skin);
        const draw = skin._renderText;
        const drawText = function (this: TextSkin, scale: number): void {
            if (!drawSingleLine(this, scale)) draw.call(this, scale);
        };
        const getTexture = skin.getTexture;
        let stageScale = renderer.gl.canvas.width / renderer._nativeSize[0];
        const texture = function (this: TextSkin, scale?: number[]): unknown {
            const ratio = renderer.gl.canvas.width / renderer._nativeSize[0];
            if (ratio !== stageScale) {
                stageScale = ratio;
                this._textDirty = this._textureDirty = true;
            }
            // 查询边界或碰撞可能先用另一种分辨率排过版。取纹理时扩展会再改尺寸和锚点，
            // 要在本次绘制取变换矩阵前通知角色，否则新纹理会被铺到旧的矩形上。
            const [width, height] = this._size;
            const [x, y] = this._rotationCenter;
            const result = getTexture.call(this, scale);
            if (width !== this._size[0] || height !== this._size[1] ||
                x !== this._rotationCenter[0] || y !== this._rotationCenter[1]) {
                this.emit('WasAltered');
            }
            return result;
        };
        skin.getTexture = texture;
        skin._renderText = drawText;
        entries.set(skin, {state: {...state}, fontCount: fonts?.size, changes: 0, restore() {
            if (skin._renderText === drawText) Reflect.deleteProperty(skin, '_renderText');
            if (skin.getTexture === texture) Reflect.deleteProperty(skin, 'getTexture');
        }});
    };

    const render = ext._renderText;
    const show = function (this: Extension, target: Target): void {
        const state = this._getTextState(target);
        if (!state.visible) return;
        const skin = state.skinId === null ? undefined : renderer._allSkins[state.skinId];
        const entry = skin && entries.get(skin);
        // 扩展在 FontFace.load() 完成后才把字体加入文档，这种加载未必触发 loadingdone。
        const fontCount = fonts?.size;
        if (entry && skin && state.skinId !== null && entry.fontCount === fontCount && sameStyle(entry.state, state)) {
            if (entry.state.text !== state.text) {
                if (++entry.changes >= 256) {
                    resetMeasurements(skin);
                    entry.changes = 0;
                }
                entry.state.text = skin._text = state.text;
                skin._textDirty = skin._textureDirty = true;
                skin.emit('WasAltered');
            }
            // 切回角色再显示相同的字时，仍要重新穿上文字皮肤。
            renderer.updateDrawableSkinId(target.drawableID, state.skinId);
            return;
        }
        render.call(this, target);
        if (state.skinId === null) return;
        const current = renderer._allSkins[state.skinId];
        if (!current) return;
        if (!entry || current !== skin) {
            install(current, state);
            return;
        }
        if (entry.state.font !== state.font || entry.state.size !== state.size || entry.fontCount !== fontCount) {
            resetMeasurements(current);
            entry.fontCount = fontCount;
            entry.changes = 0;
        } else {
            current._restyleCanvas();
        }
        entry.state = {...state};
    };
    ext._renderText = show;

    const loaded = (event: FontFaceSetLoadEvent): void => {
        for (const skin of renderer._allSkins) {
            const entry = entries.get(skin);
            if (!entry || !event.fontfaces.some(face => face.family === entry.state.font)) continue;
            resetMeasurements(skin);
            skin._textDirty = skin._textureDirty = true;
            skin.emit('WasAltered');
        }
    };
    fonts?.addEventListener('loadingdone', loaded);
    return () => {
        fonts?.removeEventListener('loadingdone', loaded);
        if (ext._renderText === show) Reflect.deleteProperty(ext, '_renderText');
        for (const skin of renderer._allSkins) entries.get(skin)?.restore();
    };
};

export default {id: 'text', onInstance, blocks: {}};
