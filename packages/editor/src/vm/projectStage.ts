// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const inferStageSize = (rt: any): {width: number; height: number} | undefined => {
    if (rt.stageSizeFromProject) {
        return;
    }
    const stage = rt.getTargetForStage();
    if (!stage) {
        return;
    }
    const aspects: number[] = [];
    for (const c of (stage.sprite && stage.sprite.costumes) || []) {
        const [w, h] = c.size || [0, 0];
        // 空白背景是 2×2，缩略小图也不算
        if (w >= 200 && h >= 100) {
            aspects.push(w / h);
        }
    }
    aspects.sort((a, b) => a - b);
    const median = aspects.length ? aspects[Math.floor(aspects.length / 2)] : null;
    let wide: boolean | null = null;
    if (median !== null) {
        // 4:3 = 1.33，16:9 = 1.78；中间那段（比如 3:2 的图）拿不准，不动
        wide = median >= 1.55 ? true : median <= 1.42 ? false : null;
    }
    if (wide === null) {
        const far = rt.targets.filter((t: {isOriginal: boolean; isStage: boolean; x: number}) => t.isOriginal && !t.isStage && Math.abs(t.x) > 250 && Math.abs(t.x) <= 340).length;
        if (far >= 2) {
            wide = true;
        } else if (aspects.length === 0) {
            // 一点线索都没有（空白背景、角色都在中间）：按 Scratch 的 4:3 来
            wide = false;
        }
    }
    if (wide === null) {
        // 背景比例在 4:3 和 16:9 之间（比如 3:2 的图）：拿不准，不动
        return;
    }
    return wide ? {width: 640, height: 360} : {width: 480, height: 360};
};
