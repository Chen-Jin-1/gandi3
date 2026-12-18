// 混合方式、颜色掩码、清屏色读一次要等 GPU 进程（实测一次 150 微秒，别的状态 2 微秒），每帧读几十次就是好几毫秒。
// 第一次问的时候读一遍，之后看着写入的方法记下来。上下文丢了状态就没了，下次重新读。
//
// 记在上下文上（Symbol.for），不在模块里：fx-core 打进了三个包，而且编辑器每打开一次作品就把引擎扩展的脚本重新求值一遍，
// 每一份模块都会再来包一层。一层包装的闭包攥着上一层，也就攥着上一份模块 —— 整个扩展包的源码和编译产物，
// 每开一次作品多留十来 MB，混合方式的每次调用也多穿一层。现在一个上下文只包一次，所有副本读同一份记录。
const SHADOW=Symbol.for('gandi.fx.glShadow.v1');
export function glShadow(gl){
    let entry=gl[SHADOW];
    if(!entry){
        entry={state:null};Object.defineProperty(gl,SHADOW,{value:entry});
        const hook=(name,note)=>{
            const original=gl[name];
            if(typeof original!=='function')return;
            gl[name]=function(...args){if(entry.state)note(entry.state,...args);return original.apply(this,args);};
        };
        hook('blendFunc',(s,src,dst)=>Object.assign(s,{srcRGB:src,dstRGB:dst,srcAlpha:src,dstAlpha:dst}));
        hook('blendFuncSeparate',(s,srcRGB,dstRGB,srcAlpha,dstAlpha)=>Object.assign(s,{srcRGB,dstRGB,srcAlpha,dstAlpha}));
        hook('blendEquation',(s,eq)=>Object.assign(s,{eqRGB:eq,eqAlpha:eq}));
        hook('blendEquationSeparate',(s,eqRGB,eqAlpha)=>Object.assign(s,{eqRGB,eqAlpha}));
        hook('colorMask',(s,r,g,b,a)=>{s.mask=[r,g,b,a];});
        hook('clearColor',(s,r,g,b,a)=>{s.clear=[r,g,b,a];});
        // 上下文丢了状态就没了：下次问时重新读，包装不动
        gl.canvas?.addEventListener?.('webglcontextlost',()=>{entry.state=null;});
    }
    if(!entry.state){
        const get=p=>gl.getParameter(p);
        entry.state={srcRGB:get(gl.BLEND_SRC_RGB),dstRGB:get(gl.BLEND_DST_RGB),srcAlpha:get(gl.BLEND_SRC_ALPHA),dstAlpha:get(gl.BLEND_DST_ALPHA),
            eqRGB:get(gl.BLEND_EQUATION_RGB),eqAlpha:get(gl.BLEND_EQUATION_ALPHA),mask:get(gl.COLOR_WRITEMASK),clear:get(gl.COLOR_CLEAR_VALUE)};
    }
    return entry.state;
}

/*
 * 当前绘制帧缓冲的颜色附件是不是浮点（光照的场景目标是 RGBA16F）。getFramebufferAttachmentParameter 是同步查询，
 * 要等 GPU 进程，实测一次 0.5～4 毫秒：液体、水面每帧问一次，120 帧时就吃掉一大截。按帧缓冲对象记住答案；
 * 任何人改附件（framebufferTexture2D / framebufferRenderbuffer / 删帧缓冲），或者重新分配纹理 / 渲染缓冲的存储
 * （已经挂上去的纹理换格式，帧缓冲那边一个调用都没有）就整张作废，所以和每次都问一样准。没人动的帧里一次都不问。
 */
// 挂在上下文上（不是模块里的 WeakMap）：fx-core 打进了三个包，各包一份的话同一个上下文会被包三层
const FLOAT_CACHE=Symbol.for('gandi.fx.framebufferFloat.v1');
export function drawFramebufferIsFloat(gl,framebuffer=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)){
    if(!framebuffer)return false;
    let entry=gl[FLOAT_CACHE];
    if(!entry){
        entry={map:new WeakMap()};Object.defineProperty(gl,FLOAT_CACHE,{value:entry});
        const hook=name=>{const original=gl[name];if(typeof original!=='function')return;gl[name]=function(...args){entry.map=new WeakMap();return original.apply(this,args);};};
        for(const name of ['framebufferTexture2D','framebufferRenderbuffer','framebufferTextureLayer','deleteFramebuffer','deleteTexture','deleteRenderbuffer',
            'texImage2D','texStorage2D','texImage3D','texStorage3D','renderbufferStorage','renderbufferStorageMultisample','copyTexImage2D'])hook(name);
        gl.canvas?.addEventListener?.('webglcontextlost',()=>{entry.map=new WeakMap();});
    }
    let value=entry.map.get(framebuffer);
    if(value===undefined){
        // 调用方给的必须是当前绑在 DRAW_FRAMEBUFFER 上的那个（两处调用都是刚读出来的）
        value=gl.getFramebufferAttachmentParameter(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE)===gl.FLOAT;
        entry.map.set(framebuffer,value);
    }
    return value;
}

// Guard only the state the FX renderer can modify. Use a private VAO so host
// vertex attribute pointers/divisors never need per-attribute readback.
export function withGLState(gl,callback,scope){
    // A synchronous caller may already own a snapshot. Every child restores
    // that same boundary state, so no intervening draw can invalidate it.
    if(scope?.gl===gl&&scope.active&&typeof scope.restore==='function'){
        try{return callback(scope);}finally{scope.restore();}
    }
    const get=p=>gl.getParameter(p),active=get(gl.ACTIVE_TEXTURE),textures=[],samplers=[],shadow=glShadow(gl);
    for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);textures.push(get(gl.TEXTURE_BINDING_2D));samplers.push(gl.bindSampler?get(gl.SAMPLER_BINDING):null);}
    gl.activeTexture(active);
    const state={program:get(gl.CURRENT_PROGRAM),vao:gl.bindVertexArray?get(gl.VERTEX_ARRAY_BINDING):null,buffer:get(gl.ARRAY_BUFFER_BINDING),
        unpackPremultiply:get(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),unpackFlip:get(gl.UNPACK_FLIP_Y_WEBGL),
        srcRGB:shadow.srcRGB,dstRGB:shadow.dstRGB,srcAlpha:shadow.srcAlpha,dstAlpha:shadow.dstAlpha,
        eqRGB:shadow.eqRGB,eqAlpha:shadow.eqAlpha,mask:shadow.mask,
        flags:[gl.BLEND,gl.DEPTH_TEST,gl.CULL_FACE,gl.STENCIL_TEST].map(p=>[p,gl.isEnabled(p)])};
    const restore=()=>{
        gl.useProgram(state.program);gl.bindVertexArray?.(state.vao);gl.bindBuffer(gl.ARRAY_BUFFER,state.buffer);
        gl.blendFuncSeparate(state.srcRGB,state.dstRGB,state.srcAlpha,state.dstAlpha);gl.blendEquationSeparate(state.eqRGB,state.eqAlpha);
        gl.colorMask(...state.mask);for(const [flag,enabled]of state.flags)gl[enabled?'enable':'disable'](flag);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,state.unpackPremultiply);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,state.unpackFlip);
        for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,textures[i]);gl.bindSampler?.(i,samplers[i]);}gl.activeTexture(active);
    };
    const owned={gl,active:true,restore};
    try{return callback(owned);}finally{owned.active=false;restore();}
}

// Only for offscreen passes whose outer owner captures/restores all host state.
// Establish a known Scratch-compatible draw state; keep framebuffer, viewport
// and scissor under the caller's control. Never use this at an unknown boundary.
export function withOwnedDrawState(gl,callback){
    const restore=()=>{
        gl.useProgram(null);gl.bindVertexArray(null);gl.bindBuffer(gl.ARRAY_BUFFER,null);
        gl.enable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.STENCIL_TEST);
        gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.colorMask(true,true,true,true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
        for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,null);gl.bindSampler(i,null);}gl.activeTexture(gl.TEXTURE0);
    };
    const scope={gl,active:true,restore};restore();
    try{return callback(scope);}finally{scope.active=false;restore();}
}

export function createProgram(gl,vertex,fragment){
    const shaders=[];let program;
    try{
        for(const [kind,source]of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
            const shader=gl.createShader(kind);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
            if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
        }
        program=gl.createProgram();for(const shader of shaders)gl.attachShader(program,shader);gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
        return program;
    }catch(error){if(program)gl.deleteProgram(program);throw error;}finally{for(const shader of shaders)gl.deleteShader(shader);}
}
