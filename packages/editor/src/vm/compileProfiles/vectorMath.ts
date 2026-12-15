// 只匹配直接构造、随即消费的向量。存到变量或跨维度使用时，扩展仍负责包装、补零等行为。
interface Input {
    kind: string;
    opcode?: string;
    compile?: {fuse?: unknown};
    inputs?: Record<string, Input>;
    fields?: Record<string, unknown>;
}

interface Reporter extends Input {
    opcode: string;
    inputs: Record<string, Input>;
    fields: Record<string, unknown>;
}

const hasSlots = (node: Input, names: string[]): node is Reporter =>
    node.kind === 'compat' && !!node.inputs && !!node.fields && !Object.keys(node.fields).length &&
    Object.keys(node.inputs).join(',') === names.join(',');

export const fuseVector = (node: Reporter) => {
    const match = /^DilemmaGX\.3dm_(magnitude|distance|dotProductOf)V([23])$/.exec(node.opcode);
    if (!match) return;
    const [, operation, dimension] = match;
    const vectors = operation === 'magnitude' ? ['a'] : ['a', 'b'];
    const axes = dimension === '2' ? ['x', 'y'] : ['x', 'y', 'z'];
    if (!hasSlots(node, vectors)) return;

    const inputs: Record<string, Input> = {};
    const args: Record<string, string> = {};
    for (const name of vectors) {
        const vector = node.inputs[name];
        if (vector.opcode !== 'DilemmaGX.3dm_newV' + dimension || vector.compile?.fuse !== fuseVector ||
            !hasSlots(vector, axes)) return;
        for (const axis of axes) {
            inputs[name + axis] = vector.inputs[axis];
            args[name + axis] = 'unknown';
        }
    }

    // 和扩展一样，每个向量先按顺序计算全部输入，再按轴转数字，最后才开始下一个向量。
    const js = (_inputs: unknown, helper: {local(): string}) => {
        const locals: Record<string, string> = {};
        const steps: string[] = [];
        for (const name of vectors) {
            for (const axis of axes) {
                const key = name + axis;
                locals[key] = helper.local();
                steps.push(`${locals[key]} = $${key}`);
            }
            for (const axis of axes) {
                const local = locals[name + axis];
                steps.push(`${local} = Number(${local}) || 0`);
            }
        }
        const sum = axes.map(axis => {
            const a = locals['a' + axis];
            const b = locals['b' + axis];
            if (operation === 'dotProductOf') return `${a} * ${b}`;
            if (operation === 'distance') return `(${a} - ${b}) ** 2`;
            return `${a} ** 2`;
        }).join(' + ');
        steps.push(operation === 'dotProductOf' ? sum : `Math.sqrt(${sum})`);
        return '(' + steps.join(', ') + ')';
    };
    return {...node, inputs, compile: {sync: true, raw: true, returns: 'number', args, js}};
};
