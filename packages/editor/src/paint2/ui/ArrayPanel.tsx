import React, {useState} from 'react';
import type {Editor} from './useEditor';
import type {ArrayCopy} from '../model/commands';
import {Field, NumberField, Segmented} from './bits';
import {Switch} from './kit';
import {compass, icons} from './icons';
import Popover from './Popover';
import {InSlot} from './ContextBar';
import {t, tm} from '@/i18n';

/**
 * 阵列复制的对话框：排成一列，或者绕圆心排一圈。
 *
 * 开在两处：操作条（选择工具下选了东西时工具条底下那张）上的「阵列」，和画布右键菜单里的
 * 「阵列复制…」。填的数这次打开编辑器期间都记着（挂在模块上）：做齿轮、加载圈往往要试几次，
 * 每次重填一遍很烦。
 *
 * 不做实时预览：预览要么改文档（会被自动保存写进作品、推到舞台），要么像「变形」那样另画一张
 * 画布，对一个点「确定」之后一步就能撤回的操作不值得。
 */

type Mode = 'line' | 'circle';
type Pivot = 'below' | 'centre';

const remembered = {
    mode: 'line' as Mode,
    lineCount: 5,
    gap: 10,
    angle: 0,
    circleCount: 8,
    radius: 100,
    sweep: 360,
    rotate: true,
    pivot: 'below' as Pivot
};

/** 四个常用方向；别的角度直接在「角度」里填。 */
const DIRECTIONS: {angle: number; key: 'e' | 's' | 'w' | 'n'; title: string}[] = [
    {angle: 0, key: 'e', title: tm('向右')},
    {angle: 90, key: 's', title: tm('向下')},
    {angle: 180, key: 'w', title: tm('向左')},
    {angle: 270, key: 'n', title: tm('向上')}
];

const ArrayPanel: React.FC<{
    editor: Editor;
    /** 开着的话弹层在哪（屏幕坐标）；由画板管，右键菜单也要能打开它。 */
    at: {x: number; y: number} | null;
    onOpen: (at: {x: number; y: number}) => void;
    onClose: () => void;
}> = ({editor, at, onOpen, onClose}) => {
    const [, bump] = useState(0);
    const set = (patch: Partial<typeof remembered>): void => {
        Object.assign(remembered, patch);
        bump(n => n + 1);
    };
    const r = remembered;
    const some = editor.selection.length > 0;

    const apply = (): void => {
        const spec: ArrayCopy = r.mode === 'line'
            ? {kind: 'line', count: r.lineCount, gap: r.gap, angle: r.angle}
            : {
                kind: 'circle', count: r.circleCount, radius: r.radius, sweep: r.sweep, rotate: r.rotate,
                centre: r.pivot === 'centre' ? editor.doc.rotationCentre : undefined
            };
        editor.arraySelection(spec);
        onClose();
    };

    return <>
        <InSlot slot="ops">
            <button type="button" className="p2-ctx-button" style={{order: 3}} disabled={!some}
                title={t('按数量排成一列或一圈，并自动编组')}
                onClick={e => {
                    if (at) {
                        onClose();
                        return;
                    }
                    const box = e.currentTarget.getBoundingClientRect();
                    onOpen({x: box.left, y: box.bottom});
                }}>{icons.array}{t('阵列')}</button>
        </InSlot>
        {at && some ? <Popover at={at} title={t('阵列复制')} onClose={onClose} className="p2-array-pop">
            <div className="p2-ctx-pop"
                onKeyDown={e => {
                    // 数字框里回车只是落下这个数；在别处（开关、方向键）回车直接确定。
                    if (e.key === 'Enter' && !(e.target as Element).closest('input')) {
                        e.preventDefault();
                        apply();
                    }
                }}>
                <Segmented<Mode>
                    value={r.mode}
                    options={[
                        {value: 'line', label: t('一列')},
                        {value: 'circle', label: t('一圈', {_: '阵列'})}
                    ]}
                    onChange={mode => set({mode})}
                />
                {r.mode === 'line' ? <>
                    <Field label={t('数量')} title={t('含原来的那个')}>
                        <NumberField value={r.lineCount} min={2} max={200}
                            onChange={n => set({lineCount: Math.round(n)})} />
                    </Field>
                    <Field label={t('间距')} title={t('相邻两个之间的空隙')}>
                        <NumberField value={r.gap} onChange={n => set({gap: n})} />
                    </Field>
                    <Field label={t('方向', {_: '阵列'})}>
                        <div className="p2-array-dirs">
                            {DIRECTIONS.map(d => (
                                <button type="button" key={d.key}
                                    className={`p2-icon-button${r.angle === d.angle ? ' is-on' : ''}`}
                                    title={t(d.title)} aria-label={t(d.title)} aria-pressed={r.angle === d.angle}
                                    onClick={() => set({angle: d.angle})}>{compass[d.key]}</button>
                            ))}
                        </div>
                        <NumberField value={r.angle} suffix="°" title={t('0° 朝右，顺时针为正')}
                            onChange={n => set({angle: ((n % 360) + 360) % 360})} />
                    </Field>
                </> : <>
                    <Field label={t('数量')} title={t('含原来的那个')}>
                        <NumberField value={r.circleCount} min={2} max={360}
                            onChange={n => set({circleCount: Math.round(n)})} />
                    </Field>
                    <Field label={t('圆心')}>
                        <Segmented<Pivot>
                            value={r.pivot}
                            options={[
                                {value: 'below', label: t('图形下方'), title: t('圆心在所选图形正下方，按半径排')},
                                {value: 'centre', label: t('旋转中心'), title: t('绕造型的旋转中心排')}
                            ]}
                            onChange={pivot => set({pivot})}
                        />
                    </Field>
                    {r.pivot === 'below' ? (
                        <Field label={t('半径')} title={t('圆心到所选图形中心的距离')}>
                            <NumberField value={r.radius} min={0} onChange={n => set({radius: Math.max(0, n)})} />
                        </Field>
                    ) : null}
                    <Field label={t('总角度')} title={t('360° 是均匀排满一整圈')}>
                        <NumberField value={r.sweep} min={-360} max={360} suffix="°"
                            onChange={n => set({sweep: Math.max(-360, Math.min(360, n))})} />
                    </Field>
                    <Field label={t('跟着旋转')} title={t('每个副本朝向圆心转过相应的角度')}>
                        <Switch on={r.rotate} onChange={rotate => set({rotate})} title={t('跟着旋转')} />
                    </Field>
                </>}
                <button type="button" className="p2-text-button is-on" onClick={apply}>{t('确定')}</button>
            </div>
        </Popover> : null}
    </>;
};

export default ArrayPanel;
