import {engine} from '@/vm/engine';
import {t} from '@/i18n';

// A design ID survives renames. Blockly caches its display label separately
// and setValue(sameID) intentionally does nothing.
export const refreshElementNames = (stage: any, targetId?: string) => {
    const vm = engine.vm as any;
    if (vm.runtime.getEditingStage() !== stage) return;
    const db = (window as any).Blockly?.Workspace?.WorkspaceDB_ ?? {};
    for (const ws of Object.values(db) as any[]) {
        if (!ws.rendered || ws.isFlyout || !ws.documentId) continue;
        if (targetId && ws.documentId !== targetId) continue;
        const owner = vm.runtime.getTargetById(ws.documentId);
        if (!owner || (owner.sceneId !== stage.sceneId && owner.sceneId !== '*')) continue;
        let labels: Map<string, string> | undefined;
        for (const block of ws.getAllBlocks(false)) {
            if (block.type !== 'gandiUI_element') continue;
            const field = block.getField('ELEMENT');
            if (!field?.getOptions) continue;
            labels ??= new Map<string, string>(field.getOptions().map(([text, id]: string[]) => [id, text]));
            const label = labels.get(field.getValue());
            if (label) field.setText(label);
        }
    }
};

// 交给快捷添加使用的同一套编译与插入逻辑，保留工作区的撤销、页面和协作事件。
export const addClick = async (stage: any, name: string, target: string, close: boolean,
    rows: {name: string; id: string}[], layer?: {costumeId: string; id: string; targetId: string}) => {
    const {insertDsl} = await import('@/quickadd/dslInsert');
    const vm = engine.vm as any;
    const db = (window as any).Blockly?.Workspace?.WorkspaceDB_ ?? {};
    const ws: any = Object.values(db).find((w: any) => w?.rendered && !w.isFlyout &&
        w.documentId === vm.editingTarget?.id && w.getInjectionDiv?.()?.closest('.blocks-host'));
    if (!ws || vm.runtime.getEditingStage() !== stage || (layer && ws.documentId !== layer.targetId)) {
        throw new Error(t('工作区不可用'));
    }
    const metrics = ws.getMetrics();
    const reference = (key: string) => {
        if (layer) {
            const id = '@layer:' + JSON.stringify([layer.costumeId, layer.id]);
            return `gandiUI.element(${JSON.stringify(id)})`;
        }
        const row = rows.find(r => r.name === key);
        return row?.id ? `gandiUI.element(${JSON.stringify('@design:' + row.id)})` : JSON.stringify(key);
    };
    const op = close ? `close(${reference(target)}, 0.15, "OK")` : `openItem(${reference(target)})`;
    const action = target ? `gandiUI.${op};` : '';
    const code = `gandiUI.when(${reference(name)}, "click", () => { ${action} });`;
    const [created] = await insertDsl(ws, code, (metrics.viewLeft + 65) / ws.scale,
        (metrics.viewTop + 65) / ws.scale, {avoidOverlap: true});
    if (created) ws.centerOnBlock?.(created.id);
};
