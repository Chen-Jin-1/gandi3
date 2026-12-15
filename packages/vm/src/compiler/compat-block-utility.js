const BlockUtility = require('../engine/block-utility');

class CompatibilityLayerBlockUtility extends BlockUtility {
    constructor () {
        super();
        this._startedBranch = null;
    }

    get stackFrame () {
        // Created on first use. Most extension blocks never touch it, and the compiler's synchronous
        // fast path calls init() with null so that those blocks do not pay for an allocation.
        const thread = this.thread;
        return thread.compatibilityStackFrame || (thread.compatibilityStackFrame = {});
    }

    startBranch (branchNumber, isLoop, params) {
        this._startedBranch = [branchNumber, isLoop, params];
    }

    startProcedure () {
        throw new Error('startProcedure is not supported by this BlockUtility');
    }

    // Parameters are not used by compiled scripts.
    initParams () {
        throw new Error('initParams is not supported by this BlockUtility');
    }
    pushParam () {
        throw new Error('pushParam is not supported by this BlockUtility');
    }
    getParam () {
        throw new Error('getParam is not supported by this BlockUtility');
    }

    init (thread, fakeBlockId, stackFrame, sequencer = thread.target.runtime.sequencer) {
        // 连续调用通常只有积木 id 在变。共享的工具可能被嵌套线程借走，
        // 上一块也可能创建了栈帧或开了分支，所以按实际状态判断，不能只比较线程。
        if (this.thread === thread && this.sequencer === sequencer &&
            this._startedBranch === null && thread.compatibilityStackFrame === stackFrame) {
            if (thread.stack[0] !== fakeBlockId) thread.stack[0] = fakeBlockId;
            return;
        }
        this.thread = thread;
        this.sequencer = sequencer;
        this._startedBranch = null;
        thread.stack[0] = fakeBlockId;
        thread.compatibilityStackFrame = stackFrame;
    }
}

// Export a single instance to be reused.
module.exports = new CompatibilityLayerBlockUtility();
