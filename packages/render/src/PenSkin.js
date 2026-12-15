const twgl = require('twgl.js');

const RenderConstants = require('./RenderConstants');
const Skin = require('./Skin');
const CollisionMask = require('./CollisionMask');

const ShaderManager = require('./ShaderManager');

/**
 * Attributes to use when drawing with the pen
 * @typedef {object} PenSkin#PenAttributes
 * @property {number} [diameter] - The size (diameter) of the pen.
 * @property {Array<number>} [color4f] - The pen color as an array of [r,g,b,a], each component in the range [0,1].
 */

/**
 * The pen attributes to use when unspecified.
 * @type {PenSkin#PenAttributes}
 * @memberof PenSkin
 * @private
 * @const
 */
const DefaultPenAttributes = {
    color4f: [0, 0, 1, 1],
    diameter: 1
};

// 一个记录是预乘颜色、粗细和长度、起点和方向，共十个浮点数。旧 WebGL 每条线写六份。
const LINE_FLOATS = 10;
const LINE_CAPACITY = 16380;

/**
 * 脏块占画布超过这个比例就不按块读了，整张读一次（一次大读比一次小读加拷贝便宜）。
 * @type {number}
 */
const REGION_MAX_FRACTION = 0.5;


class PenSkin extends Skin {
    /**
     * Create a Skin which implements a Scratch pen layer.
     * @param {int} id - The unique ID for this Skin.
     * @param {RenderWebGL} renderer - The renderer which will use this Skin.
     * @extends Skin
     * @listens RenderWebGL#event:NativeSizeChanged
     */
    constructor (id, renderer) {
        super(id);

        /**
         * @private
         * @type {RenderWebGL}
         */
        this._renderer = renderer;

        /** @type {Array<number>} */
        this._size = null;

        /** @type {WebGLFramebuffer} */
        this._framebuffer = null;

        /*
         * 剪影该怎么跟上画布（脏矩形，见 updateSilhouette）：
         * - _dirtyFull：整张都可能变了（换了画布、上下文回来、或者外面有人直接写了 _silhouetteDirty）；
         * - _dirtyRect：只有这一块变了，[x0, y0, x1, y1]，帧缓冲像素坐标（和 readPixels 的行列一样），含两端；
         * - _pendingZero：画布清空过，剪影整张先置零（不用读回），再读脏块。
         * _silhouetteDirty 是它们的取值器（下面），外面照旧读写它。
         */
        /** @type {boolean} */
        this._dirtyFull = false;
        /** @type {?Array<number>} */
        this._dirtyRect = null;
        /** @type {boolean} */
        this._pendingZero = false;
        /** 按块读回用的暂存，只增不减。 @type {?Uint8Array} */
        this._regionPixels = null;
        this._silhouetteDirty = false;

        /** @type {Uint8Array} */
        this._silhouettePixels = null;

        /** @type {ImageData} */
        this._silhouetteImageData = null;

        /** @type {object} */
        this._lineOnBufferDrawRegionId = {
            enter: () => this._enterDrawLineOnBuffer(),
            exit: () => this._exitDrawLineOnBuffer()
        };

        /** @type {object} */
        this._usePenBufferDrawRegionId = {
            enter: () => this._enterUsePenBuffer(),
            exit: () => this._exitUsePenBuffer()
        };

        // tw: renderQuality attribute
        this.renderQuality = 1;

        // tw: keep track of native size
        this._nativeSize = renderer.getNativeSize();

        // 舞台外绘制（#363）：默认画布与原舞台完全一致，仅在笔迹/图章落到舞台外时按需扩展并记录世界原点偏移
        this._canvasNativeSize = [this._nativeSize[0], this._nativeSize[1]];
        this._originOffset = [0, 0];
        /**
         * 画布中心在「纹素格」上的位置：_originOffset × renderQuality。跟着镜头挪画布时只取整数（见 setView），
         * 旧内容整格平移过去，不重采样。
         * @type {Array<number>}
         */
        this._originTexel = [0, 0];
        this._maxTextureSize = Math.min(renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE) || 4096, 4096);

        this._lineData = new Float32Array(LINE_CAPACITY * LINE_FLOATS);
        this._createGLObjects();
        /** @type {object} */
        this._drawTextureRegionId = {
            enter: () => this._enterDrawTexture(),
            exit: () => this._exitDrawTexture()
        };

        this.onNativeSizeChanged = this.onNativeSizeChanged.bind(this);
        this._renderer.on(RenderConstants.Events.NativeSizeChanged, this.onNativeSizeChanged);

        // 渲染器每帧只对登记过的画笔层对镜头（RenderWebGL.syncPenViews）
        if (renderer._penSkins) renderer._penSkins.add(this);

        /**
         * 上一张画布留下来的纹理和帧缓冲，尺寸和现在这张一样。镜头平移时画布每帧换一次位置、尺寸不变，
         * 两张来回用，不用每帧建一张新纹理、丢一张旧的。
         * @type {?{texture: WebGLTexture, framebuffer: object, width: number, height: number}}
         */
        this._spare = null;

        this._setCanvasSize(renderer.getNativeSize());
    }

    /**
     * The line buffers and the two programs this skin draws with. Made in the constructor, and again
     * when the context comes back.
     * @private
     */
    _createGLObjects () {
        const gl = this._renderer.gl;
        this._lineCount = 0;
        this._instancedLines = typeof gl.drawArraysInstanced === 'function' &&
            typeof gl.vertexAttribDivisor === 'function' && PenSkin.INSTANCED_LINES;
        const quad = [1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 1];
        const positions = new Float32Array(this._instancedLines ? quad.length : LINE_CAPACITY * 2);
        for (let i = 0; i < positions.length; i += quad.length) positions.set(quad, i);
        this._lineBufferInfo = twgl.createBufferInfoFromArrays(gl, {
            a_position: {numComponents: 2, data: positions}
        });
        // 三个属性共用一个交错缓冲，每批只传一次，只传实际写过的记录。
        this._lineBuffer = gl.createBuffer();
        const attrib = (numComponents, offset) => ({
            buffer: this._lineBuffer,
            numComponents,
            type: gl.FLOAT,
            stride: LINE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
            offset: offset * Float32Array.BYTES_PER_ELEMENT,
            divisor: this._instancedLines ? 1 : 0
        });
        const attribs = this._lineBufferInfo.attribs;
        attribs.a_lineColor = attrib(4, 0);
        attribs.a_lineThicknessAndLength = attrib(2, 4);
        attribs.a_penPoints = attrib(4, 6);

        const NO_EFFECTS = 0;
        this._lineShader = this._renderer._shaderManager.getShader(ShaderManager.DRAW_MODE.line, NO_EFFECTS);
        this._lineVao = gl.createVertexArray && this._lineShader ?
            twgl.createVAOFromBufferInfo(gl, this._lineShader, this._lineBufferInfo) : null;

        // tw: draw region used to preserve texture when resizing
        this._drawTextureShader = this._renderer._shaderManager.getShader(ShaderManager.DRAW_MODE.default, NO_EFFECTS);
    }

    /**
     * The context came back: make the buffers, programs, texture and framebuffer again, and put back
     * what was drawn as of the last time the silhouette was read back (touching tests read it back
     * whenever the pen layer changed), which is the most recent picture there is.
     */
    restoreContext () {
        super.restoreContext();
        const gl = this._renderer.gl;
        this._createGLObjects();
        const size = this._size;
        const silhouette = this._silhouette;
        const pixels = silhouette._colorData;
        this._size = null;
        this._framebuffer = null;
        this._spare = null;
        this._setCanvasSize(size);
        if (pixels && silhouette._width === size[0] && silhouette._height === size[1]) {
            gl.bindTexture(gl.TEXTURE_2D, this._texture);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            // Read back from the framebuffer: already premultiplied, rows in texture order.
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size[0], size[1], gl.RGBA, gl.UNSIGNED_BYTE,
                new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
        }
        this._silhouetteDirty = true;
    }

    /**
     * 剪影要不要重读。外面（渲染器、扩展）照旧读写这个字段：写 true 当成「整张都可能变了」，
     * 写 false 当成「已经对上了」。画笔自己画线、图章只记脏块（_markDirty）。
     * @type {boolean}
     */
    get _silhouetteDirty () {
        return this._dirtyFull || this._dirtyRect !== null || this._pendingZero;
    }

    set _silhouetteDirty (value) {
        if (value) {
            this._dirtyFull = true;
        } else {
            this._dirtyFull = false;
            this._dirtyRect = null;
            this._pendingZero = false;
        }
    }

    /**
     * 记一块脏了，帧缓冲像素坐标（行 0 是 readPixels 的第 0 行），含两端；会被夹进画布。
     * @param {number} x0 左。
     * @param {number} y0 下（行号小的一边）。
     * @param {number} x1 右。
     * @param {number} y1 上。
     */
    _markDirty (x0, y0, x1, y1) {
        if (this._dirtyFull) return;
        const size = this._size;
        if (!size) {
            this._dirtyFull = true;
            return;
        }
        // NaN / Infinity（坐标给了个怪数）：不赌，整张。
        if (!(x0 <= x1) || !(y0 <= y1) || !isFinite(x0) || !isFinite(x1) || !isFinite(y0) || !isFinite(y1)) {
            if (x0 > x1 || y0 > y1) return;
            this._dirtyFull = true;
            return;
        }
        x0 = Math.max(0, Math.floor(x0));
        y0 = Math.max(0, Math.floor(y0));
        x1 = Math.min(size[0] - 1, Math.ceil(x1));
        y1 = Math.min(size[1] - 1, Math.ceil(y1));
        if (x0 > x1 || y0 > y1) return;
        const r = this._dirtyRect;
        if (r === null) {
            this._dirtyRect = [x0, y0, x1, y1];
        } else {
            if (x0 < r[0]) r[0] = x0;
            if (y0 < r[1]) r[1] = y0;
            if (x1 > r[2]) r[2] = x1;
            if (y1 > r[3]) r[3] = y1;
        }
    }

    /**
     * Dispose of this object. Do not use it after calling this method.
     */
    dispose () {
        this._finishDrawing();
        const gl = this._renderer.gl;
        if (this._lineVao) gl.deleteVertexArray(this._lineVao);
        gl.deleteBuffer(this._lineBuffer);
        gl.deleteBuffer(this._lineBufferInfo.attribs.a_position.buffer);
        this._renderer.removeListener(RenderConstants.Events.NativeSizeChanged, this.onNativeSizeChanged);
        if (this._renderer._penSkins) this._renderer._penSkins.delete(this);
        this._deleteCanvas(this._texture, this._framebuffer);
        this._dropSpare();
        this._texture = null;
        this._framebuffer = null;
        super.dispose();
    }

    /**
     * @return {Array<number>} the "native" size, in texels, of this skin. [width, height]
     */
    get size () {
        // 扩展到舞台外时返回实际画布逻辑尺寸；未扩展时与 _nativeSize 完全一致（#363）
        return this._canvasNativeSize;
    }

    /** 画笔层就是一块画布。它没有 2D canvas 可交，所以直接说明身份。 */
    get isDrawingSurface () {
        return true;
    }

    /**
     * 画笔层自己知道开了几倍（高清画笔），不用去量画布 —— 它根本没有 2D 画布。
     * @return {number} 纹素 : 原始单位
     */
    get texelScale () {
        return this.renderQuality;
    }

    /**
     * @param {Array<number>} scale The X and Y scaling factors to be used, as percentages of this skin's "native" size.
     * @return {WebGLTexture} The GL texture representation of this skin when drawing at the given size.
     */
    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        this._finishDrawing();
        return this._texture;
    }

    // 扩展也可以直接取画笔纹理，不能等到下一次舞台绘制才提交。
    _finishDrawing () {
        const renderer = this._renderer;
        if (renderer._regionId === this._lineOnBufferDrawRegionId ||
            (renderer._stampBatch && renderer._stampBatch.pen === this)) renderer._doExitDrawRegion();
    }

    /**
     * Clear the pen layer.
     */
    clear () {
        /*
         * 只擦内容，画布的大小和位置不动（它跟着镜头，见 setView）。以前这里会把按笔迹扩大的画布缩回去，
         * 每帧「清空 → 重画到舞台外」的作品于是每帧缩一次、扩一次：画面闪，全屏时显存撑爆丢上下文。
         */
        this._renderer.enterDrawRegion(this._usePenBufferDrawRegionId);

        /* Reset framebuffer to transparent black */
        const gl = this._renderer.gl;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        // 整张都是 0 了：剪影不用读回，直接置零（之前记的脏块一并作废）。开着剪裁（扩展留下的）时
        // 清掉的只是一部分，那就照原来整张读。
        if (gl.isEnabled(gl.SCISSOR_TEST)) {
            this._silhouetteDirty = true;
        } else {
            this._dirtyFull = false;
            this._dirtyRect = null;
            this._pendingZero = true;
        }
    }

    /**
     * 画笔层对着镜头看着的那一块（#363）：中心 (cx, cy)、逻辑宽高 (w, h)，都是舞台坐标。
     *
     * 画笔层只有「屏幕内」那么大，不跟着笔迹往外扩：G 相机这类扩展挪了镜头，就把这张画布挪到
     * 镜头下面，旧内容跟着平移过去（还在视野里的都留着），挪出去的那部分丢掉。镜头没动时它就是
     * 原来那张和舞台一样大的画布，位置分毫不差。渲染器每帧画之前调一次（RenderWebGL.syncPenViews）。
     * @param {number} cx 中心 x。
     * @param {number} cy 中心 y。
     * @param {number} w 宽。
     * @param {number} h 高。
     */
    setView (cx, cy, w, h) {
        const q = this.renderQuality || 1;
        const geometry = this._viewGeometry(cx, cy, w, h, q);
        const size = this._size;
        if (size && size[0] === geometry.size[0] && size[1] === geometry.size[1] &&
            this._originTexel[0] === geometry.texel[0] && this._originTexel[1] === geometry.texel[1]) return;
        const old = this._geometry();
        this._applyGeometry(geometry, q);
        this._setCanvasSize(geometry.size, true, old);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * 镜头看着 (cx, cy, w, h) 这一块时画布该多大、放在哪，全按纹素取整。
     *
     * 跟着镜头挪画布时旧内容要搬进新画布。以前中心按舞台单位取整、尺寸按舞台单位取偶数，开了高清画笔
     * （renderQuality 是 3.4 这种小数）以后新旧画布的纹素格对不齐，每挪一次就用最近邻重采样一次：
     * 有的列被复制、有的被丢掉，镜头动得越久笔迹越走样，粗细忽大忽小、整条线抖成波浪。现在中心落在
     * 整纹素上，宽高的奇偶和「镜头没动时那张画布」一样，所有画布共用同一张纹素格，搬过去是逐像素拷贝。
     * @param {number} cx 中心 x。
     * @param {number} cy 中心 y。
     * @param {number} w 宽。
     * @param {number} h 高。
     * @param {number} q renderQuality。
     * @returns {{size: Array<number>, texel: Array<number>, native: Array<number>, offset: Array<number>}} 画布几何。
     * @private
     */
    _viewGeometry (cx, cy, w, h, q) {
        const nw = this._nativeSize[0];
        const nh = this._nativeSize[1];
        const homeW = Math.round(nw * q);
        const homeH = Math.round(nh * q);
        // 镜头在原位：就是原来那张和舞台一样大的画布，一分不差
        if (Math.abs(cx) < 1e-6 && Math.abs(cy) < 1e-6 && Math.abs(w - nw) < 1e-6 && Math.abs(h - nh) < 1e-6) {
            return {size: [homeW, homeH], texel: [0, 0], native: [nw, nh], offset: [0, 0]};
        }
        const max = this._maxTextureSize;
        const fit = (length, parity) => {
            let n = Math.max(1, Math.ceil((length * q) - 1e-6));
            if ((n % 2) !== parity) n++;
            if (n > max) n = (max % 2) === parity ? max : max - 1;
            return n;
        };
        const pw = fit(w, homeW % 2);
        const ph = fit(h, homeH % 2);
        const tx = Math.round(cx * q);
        const ty = Math.round(cy * q);
        return {size: [pw, ph], texel: [tx, ty], native: [pw / q, ph / q], offset: [tx / q, ty / q]};
    }

    /**
     * @returns {{size: ?Array<number>, texel: Array<number>, offset: Array<number>, q: number}} 现在这张画布的几何。
     * @private
     */
    _geometry () {
        return {
            size: this._size,
            texel: this._originTexel.slice(),
            offset: this._originOffset.slice(),
            q: this.renderQuality || 1
        };
    }

    /**
     * @param {object} geometry _viewGeometry 的结果。
     * @param {number} q renderQuality。
     * @private
     */
    _applyGeometry (geometry, q) {
        this._canvasNativeSize = geometry.native;
        this._originOffset = geometry.offset;
        this._originTexel = geometry.texel;
        this.renderQuality = q;
    }

    /**
     * Draw a point on the pen layer.
     * @param {PenAttributes} penAttributes - how the point should be drawn.
     * @param {number} x - the X coordinate of the point to draw.
     * @param {number} y - the Y coordinate of the point to draw.
     */
    drawPoint (penAttributes, x, y) {
        this.drawLine(penAttributes, x, y, x, y);
    }

    /**
     * Draw a line on the pen layer.
     * @param {PenAttributes} penAttributes - how the line should be drawn.
     * @param {number} x0 - the X coordinate of the beginning of the line.
     * @param {number} y0 - the Y coordinate of the beginning of the line.
     * @param {number} x1 - the X coordinate of the end of the line.
     * @param {number} y1 - the Y coordinate of the end of the line.
     */
    drawLine (penAttributes, x0, y0, x1, y1) {
        // For compatibility with Scratch 2.0, offset pen lines of width 1 and 3 so they're pixel-aligned.
        // See https://github.com/LLK/scratch-render/pull/314
        const diameter = penAttributes.diameter || DefaultPenAttributes.diameter;
        const offset = (diameter === 1 || diameter === 3) ? 0.5 : 0;

        this._drawLineOnBuffer(
            penAttributes,
            x0 + offset, y0 + offset,
            x1 + offset, y1 + offset
        );
        // 脏块在 _drawLineOnBuffer 里按纹素坐标记了，这里不再整张标脏。
    }

    /**
     * Prepare to draw lines in the _lineOnBufferDrawRegionId region.
     */
    _enterDrawLineOnBuffer () {
        const gl = this._renderer.gl;
        twgl.bindFramebufferInfo(gl, this._framebuffer);
        const currentShader = this._lineShader;
        gl.useProgram(currentShader.program);
        if (!this._lineVao) twgl.setBuffersAndAttributes(gl, currentShader, this._lineBufferInfo);

        const uniforms = {
            u_skin: this._texture,
            u_stageSize: this._size
        };

        twgl.setUniforms(currentShader, uniforms);
    }

    /**
     * Return to a base state from _lineOnBufferDrawRegionId.
     */
    _exitDrawLineOnBuffer () {
        if (this._lineCount) this._flushLines();
        const gl = this._renderer.gl;
        // 没有 VAO 时 divisor 留在默认顶点数组，退出画线区时要放回 0。
        if (!this._lineVao && this._instancedLines) {
            const setters = this._lineShader.attribSetters;
            for (const name of ['a_lineColor', 'a_lineThicknessAndLength', 'a_penPoints']) {
                if (setters[name]) gl.vertexAttribDivisor(setters[name].location, 0);
            }
        }

        twgl.bindFramebufferInfo(gl, null);
    }

    /**
     * Prepare to do things with this PenSkin's framebuffer
     */
    _enterUsePenBuffer () {
        twgl.bindFramebufferInfo(this._renderer.gl, this._framebuffer);
    }

    /**
     * Return to a base state
     */
    _exitUsePenBuffer () {
        twgl.bindFramebufferInfo(this._renderer.gl, null);
    }

    // tw: draw region used to preserve texture when resizing
    _enterDrawTexture () {
        this._enterUsePenBuffer();
        const gl = this._renderer.gl;
        gl.viewport(0, 0, this._size[0], this._size[1]);
        gl.useProgram(this._drawTextureShader.program);
        twgl.setBuffersAndAttributes(gl, this._drawTextureShader, this._renderer._bufferInfo);
    }
    _exitDrawTexture () {
        this._exitUsePenBuffer();
    }
    _drawPenTexture (texture, old) {
        this._renderer.enterDrawRegion(this._drawTextureRegionId);
        const gl = this._renderer.gl;
        const width = this._size[0];
        const height = this._size[1];

        let modelMatrix;
        if (old && old.size) {
            const q = this.renderQuality || 1;
            let tx;
            let ty;
            let oldW = old.size[0];
            let oldH = old.size[1];
            if (old.q === q) {
                // 同一张纹素格：整格平移，逐像素拷贝
                tx = this._originTexel[0] - old.texel[0];
                ty = this._originTexel[1] - old.texel[1];
            } else {
                tx = (this._originOffset[0] - old.offset[0]) * q;
                ty = (this._originOffset[1] - old.offset[1]) * q;
                oldW *= q / old.q;
                oldH *= q / old.q;
            }
            modelMatrix = twgl.m4.scale(
                twgl.m4.translation(twgl.v3.create(tx, ty, 0)),
                twgl.v3.create(oldW, oldH, 1)
            );
        } else {
            modelMatrix = twgl.m4.scaling(twgl.v3.create(
                width,
                height,
                0
            ), twgl.m4.identity());
        }

        const uniforms = {
            u_skin: texture,
            u_projectionMatrix: twgl.m4.ortho(
                width / 2,
                width / -2,
                height / -2,
                height / 2,
                -1,
                1,
                twgl.m4.identity()
            ),
            u_modelMatrix: modelMatrix
        };

        // Always use NEAREST because this most closely matches Scratch behavior.
        // Through the renderer so its record of each texture's filtering stays right; see
        // RenderWebGL._setTextureMinMag.
        this._renderer._setTextureMinMag(texture, gl.NEAREST);
        twgl.setUniforms(this._drawTextureShader, uniforms);
        twgl.drawBufferInfo(gl, this._renderer._bufferInfo, gl.TRIANGLES);
    }

    /**
     * Draw a line on the framebuffer.
     * Note that the point coordinates are in the following coordinate space:
     * +y is down, (0, 0) is the center, and the coords range from (-width / 2, -height / 2) to (height / 2, width / 2).
     * @param {PenAttributes} penAttributes - how the line should be drawn.
     * @param {number} x0 - the X coordinate of the beginning of the line.
     * @param {number} y0 - the Y coordinate of the beginning of the line.
     * @param {number} x1 - the X coordinate of the end of the line.
     * @param {number} y1 - the Y coordinate of the end of the line.
     */
    _drawLineOnBuffer (penAttributes, x0, y0, x1, y1) {
        this._renderer.enterDrawRegion(this._lineOnBufferDrawRegionId);

        const copies = this._instancedLines ? 1 : 6;
        if (this._lineCount + copies > LINE_CAPACITY) this._flushLines();
        const penColor = penAttributes.color4f || DefaultPenAttributes.color4f;

        // 转为相对当前画布中心的坐标，再乘以 renderQuality（#363）
        x0 = (x0 - this._originOffset[0]) * this.renderQuality;
        y0 = (y0 - this._originOffset[1]) * this.renderQuality;
        x1 = (x1 - this._originOffset[0]) * this.renderQuality;
        y1 = (y1 - this._originOffset[1]) * this.renderQuality;

        // Fun fact: Doing this calculation in the shader has the potential to overflow the floating-point range.
        // 'mediump' precision is only required to have a range up to 2^14 (16384), so any lines longer than 2^7 (128)
        // can overflow that, because you're squaring the operands, and they could end up as "infinity".
        // Even GLSL's `length` function won't save us here:
        // https://asawicki.info/news_1596_watch_out_for_reduced_precision_normalizelength_in_opengl_es
        const lineDiffX = x1 - x0;
        const lineDiffY = y1 - y0;
        const lineLength = Math.sqrt((lineDiffX * lineDiffX) + (lineDiffY * lineDiffY));

        // tw: apply renderQuality
        const lineThickness = (penAttributes.diameter || DefaultPenAttributes.diameter) * this.renderQuality;

        // 脏块：a_penPoints 存的是 (x, -y)，裁剪空间 = 它 × 2 / 画布尺寸，所以列 = W/2 + x，行 = H/2 - y
        // （帧缓冲第 0 行是舞台顶边，和图章的 viewport 一致）。四边形绕线段往外撑 r = 粗细/2 + √2，
        // 转了角度以后四个角离端点最远 r·√2，再加 2 格余量。
        if (!this._dirtyFull) {
            const halfW = this._size[0] / 2;
            const halfH = this._size[1] / 2;
            const reach = (((lineThickness * 0.5) + Math.SQRT2) * Math.SQRT2) + 2;
            this._markDirty(
                halfW + Math.min(x0, x1) - reach, halfH - Math.max(y0, y1) - reach,
                halfW + Math.max(x0, x1) + reach, halfH - Math.min(y0, y1) + reach
            );
        }
        const data = this._lineData;
        const base = this._lineCount * LINE_FLOATS;
        const alpha = penColor[3];
        data[base] = penColor[0] * alpha;
        data[base + 1] = penColor[1] * alpha;
        data[base + 2] = penColor[2] * alpha;
        data[base + 3] = alpha;
        data[base + 4] = lineThickness;
        data[base + 5] = lineLength;
        data[base + 6] = x0;
        data[base + 7] = -y0;
        data[base + 8] = lineDiffX;
        data[base + 9] = -lineDiffY;
        for (let i = 1; i < copies; i++) {
            data.copyWithin(base + (i * LINE_FLOATS), base, base + LINE_FLOATS);
        }
        this._lineCount += copies;
    }

    _flushLines () {
        const gl = this._renderer.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this._lineBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this._lineData.subarray(0, this._lineCount * LINE_FLOATS), gl.STREAM_DRAW);
        if (this._lineVao) gl.bindVertexArray(this._lineVao);
        try {
            if (this._instancedLines) {
                gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this._lineCount);
            } else {
                gl.drawArrays(gl.TRIANGLES, 0, this._lineCount);
            }
        } finally {
            if (this._lineVao) gl.bindVertexArray(null);
        }
        this._lineCount = 0;
    }

    /**
     * React to a change in the renderer's native size.
     * @param {object} event - The change event.
     */
    onNativeSizeChanged (event) {
        // tw: keep track of native size
        this._nativeSize = event.newSize;
        this._canvasNativeSize = [event.newSize[0], event.newSize[1]];
        this._originOffset = [0, 0];
        this._originTexel = [0, 0];
        this._setCanvasSize([
            Math.round(event.newSize[0] * this.renderQuality),
            Math.round(event.newSize[1] * this.renderQuality)
        ]);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * Set the size of the pen canvas.
     * @param {Array<int>} canvasSize - the new width and height for the canvas.
     * @param {boolean} [preserve=true] - whether to copy the old texture into the new canvas.
     * @param {?object} [old] - 旧画布的几何（_geometry），给了就按位置搬过去；不给就把旧内容拉伸铺满新画布。
     * @private
     */
    _setCanvasSize (canvasSize, preserve = true, old = null) {
        this._penProjection = null;
        const width = canvasSize[0];
        const height = canvasSize[1];

        // tw: do not resize if new size === old size and no origin shift
        if (this._size && this._size[0] === width && this._size[1] === height && !old) {
            return;
        }

        // 建新画布也会切换帧缓冲，先把旧画布或其他画笔层的线条和图章交完。
        this._renderer._doExitDrawRegion();

        const oldSize = this._size;
        this._size = canvasSize;
        // 旋转中心按当前画布逻辑尺寸与世界原点偏移计算（皮肤 Y 向下，世界 Y 向上，#363）
        this._rotationCenter[0] = (this._canvasNativeSize[0] / 2) - this._originOffset[0];
        this._rotationCenter[1] = (this._canvasNativeSize[1] / 2) + this._originOffset[1];

        const gl = this._renderer.gl;

        // tw: store current texture to redraw it later
        const oldTexture = this._texture;
        const oldFramebuffer = this._framebuffer;

        /*
         * 镜头平移时每帧都换一次画布、尺寸不变：上一张留作备用，两张来回用。以前每帧新建一张纹理和帧缓冲，
         * 帧缓冲从来不删，镜头一直动就一直漏。
         */
        const spare = this._spare;
        this._spare = null;
        if (spare && spare.width === width && spare.height === height) {
            this._texture = spare.texture;
            this._framebuffer = spare.framebuffer;
            twgl.bindFramebufferInfo(gl, this._framebuffer);
        } else {
            if (spare) this._deleteCanvas(spare.texture, spare.framebuffer);
            this._texture = twgl.createTexture(
                gl,
                {
                    mag: gl.NEAREST,
                    min: gl.NEAREST,
                    wrap: gl.CLAMP_TO_EDGE,
                    width,
                    height
                }
            );
            // tw: resize framebuffer info doesn't work here, so always make a new framebuffer
            this._framebuffer = twgl.createFramebufferInfo(gl, [{format: gl.RGBA, attachment: this._texture}],
                width, height);
        }

        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        // tw: preserve old texture when resizing
        if (oldTexture && preserve) {
            this._drawPenTexture(oldTexture, old);
        }
        if (oldTexture) {
            if (oldSize && oldSize[0] === width && oldSize[1] === height) {
                this._spare = {texture: oldTexture, framebuffer: oldFramebuffer, width, height};
            } else {
                this._deleteCanvas(oldTexture, oldFramebuffer);
            }
        }

        // 尺寸没变就接着用：全屏高清时一份好几 MB，镜头动着时每帧重新分配就是每帧好几 MB 的垃圾
        if (!this._silhouetteImageData || this._silhouetteImageData.width !== width ||
            this._silhouetteImageData.height !== height) {
            // 剪影直接读进 ImageData（见 _readFull），原来那块等大的 _silhouettePixels 不再要了
            this._silhouetteImageData = new ImageData(width, height);
        }

        this._silhouetteDirty = true;
    }

    /**
     * @param {?WebGLTexture} texture 纹理。
     * @param {?object} framebuffer twgl 的 FramebufferInfo。
     * @private
     */
    _deleteCanvas (texture, framebuffer) {
        const gl = this._renderer.gl;
        if (texture) gl.deleteTexture(texture);
        if (framebuffer && framebuffer.framebuffer) gl.deleteFramebuffer(framebuffer.framebuffer);
    }

    /** @private */
    _dropSpare () {
        if (this._spare) this._deleteCanvas(this._spare.texture, this._spare.framebuffer);
        this._spare = null;
    }

    // tw: sets the "quality" of the pen skin
    setRenderQuality (quality) {
        /*
         * 镜头拉远时画布（跟着镜头，见 setView）比舞台大，再乘全屏的高清倍数可能超出显卡的纹理上限。
         * 倍数压到画布最长边刚好放得下为止，大不了这一层没那么清晰。
         */
        const longest = Math.max(this._canvasNativeSize[0], this._canvasNativeSize[1]);
        if (longest > 0) {
            quality = Math.max(1, Math.min(quality, this._maxTextureSize / longest));
        }
        if (this.renderQuality === quality) {
            return;
        }
        // 换倍数时纹素格也换了：按新倍数重新对齐位置，旧内容按比例缩放过去（这一次的重采样免不了）
        const old = this._geometry();
        const geometry = this._viewGeometry(this._originOffset[0], this._originOffset[1],
            this._canvasNativeSize[0], this._canvasNativeSize[1], quality);
        this._applyGeometry(geometry, quality);
        this._dropSpare();
        this._setCanvasSize(geometry.size, true, old);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * If there have been pen operations that have dirtied the canvas, update
     * now before someone wants to use our silhouette.
     */
    updateSilhouette () {
        if (!this._silhouetteDirty) return;
        // 先进画笔缓冲这个绘制区：还缓冲着没画的线段会在退出画线区时刷进去
        this._renderer.enterDrawRegion(this._usePenBufferDrawRegionId);
        const gl = this._renderer.gl;
        const silhouette = this._silhouette;
        const imageData = this._silhouetteImageData;
        const data = imageData.data;
        const width = this._size[0];
        const height = this._size[1];

        /*
         * 局部更新的前提：剪影现在装的就是我们这份 ImageData（没被扩展置空、换掉、改尺寸），
         * update / updateRegion 都还是 CollisionMask 装上的那两个（扩展换过就整张 update，让它的包装照样被调到）。
         * 不满足就和原来一样整张读回、整张 update。
         */
        const partial = !this._dirtyFull && silhouette._colorData === data &&
            silhouette._width === width && silhouette._height === height &&
            CollisionMask.regionUpdatable(silhouette);
        const rect = this._dirtyRect;
        const area = rect === null ? 0 : (rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1);
        if (!partial || area > width * height * REGION_MAX_FRACTION) {
            this._readFull(gl, data);
            silhouette.update(imageData, true /* isPremultiplied */);
        } else {
            if (this._pendingZero) {
                // 清空过：整张置零，不读
                data.fill(0);
                if (rect === null) silhouette.updateRegion(0, 0, width, height);
            }
            if (rect !== null) {
                const w = rect[2] - rect[0] + 1;
                const h = rect[3] - rect[1] + 1;
                this._readRegion(gl, data, rect[0], rect[1], w, h, width);
                if (this._pendingZero) {
                    silhouette.updateRegion(0, 0, width, height);
                } else {
                    silhouette.updateRegion(rect[0], rect[1], w, h);
                }
            }
        }
        this._silhouetteDirty = false;
    }

    /**
     * 整张读回，直接读进 ImageData 的缓冲（原来先读进一块 Uint8Array 再整块拷一遍）。
     * @param {WebGLRenderingContext} gl 上下文。
     * @param {Uint8ClampedArray} data ImageData 的像素。
     * @private
     */
    _readFull (gl, data) {
        gl.readPixels(0, 0, this._size[0], this._size[1], gl.RGBA, gl.UNSIGNED_BYTE, this._bytesOf(data));
    }

    /**
     * 只读一块，写进 ImageData 里对应的行列。WebGL 2 用 PACK_ROW_LENGTH 直接读到位；WebGL 1 读进暂存再逐行拷。
     * @param {WebGLRenderingContext} gl 上下文。
     * @param {Uint8ClampedArray} data ImageData 的像素。
     * @param {number} x 左（列）。
     * @param {number} y 行（帧缓冲第 0 行就是数组第 0 行）。
     * @param {number} w 宽。
     * @param {number} h 高。
     * @param {number} stride 画布宽（像素）。
     * @private
     */
    _readRegion (gl, data, x, y, w, h, stride) {
        const bytes = this._bytesOf(data);
        if (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext &&
            gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) === null) {
            gl.pixelStorei(gl.PACK_ROW_LENGTH, stride);
            gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes, ((y * stride) + x) * 4);
            gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
            return;
        }
        const need = w * h * 4;
        if (!this._regionPixels || this._regionPixels.length < need) this._regionPixels = new Uint8Array(need);
        const tmp = this._regionPixels.length === need ? this._regionPixels : this._regionPixels.subarray(0, need);
        gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
        const rowBytes = w * 4;
        for (let row = 0; row < h; row++) {
            bytes.set(tmp.subarray(row * rowBytes, (row + 1) * rowBytes), (((y + row) * stride) + x) * 4);
        }
    }

    /**
     * ImageData 的像素是 Uint8ClampedArray，readPixels 在 WebGL 1 只收 Uint8Array：在同一块内存上套一个视图。
     * @param {Uint8ClampedArray} data 像素。
     * @returns {Uint8Array} 同一块内存。
     * @private
     */
    _bytesOf (data) {
        let view = this._silhouetteBytes;
        if (!view || view.buffer !== data.buffer || view.byteOffset !== data.byteOffset || view.length !== data.length) {
            view = this._silhouetteBytes = new Uint8Array(data.buffer, data.byteOffset, data.length);
        }
        return view;
    }
}

/**
 * 画线走实例化（一条线一个实例）。只在新建画笔层 / 上下文回来时读一次；关掉就回到每条线 6 个顶点的老路。
 * @type {boolean}
 */
PenSkin.INSTANCED_LINES = true;

module.exports = PenSkin;
