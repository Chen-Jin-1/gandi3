import React, {useEffect, useRef, useState} from 'react';
import type {TargetSummary} from '@/vm/useTargets';
import {t} from '@/i18n';
import Inspector from './Inspector';

const KEY = 'gandi3.spriteInspectorHidden';

/**
 * 角色属性栏加一条能收起它的细条（#577：小屏上属性栏占掉列表的一截，找角色碍事）。
 * 新旧两版角色栏共用；状态记在本机，默认展开。
 */
const CollapsibleInspector: React.FC<{target: TargetSummary | undefined}> = ({target}) => {
    const [hidden, setHidden] = useState(() => {
        try {
            return window.localStorage.getItem(KEY) === '1';
        } catch {
            return false;
        }
    });
    const bodyRef = useRef<HTMLDivElement>(null);
    /*
     * 收起、展开的过渡期间：属性区的高度一帧一帧在变，它自己的滚动条会冒出来闪一下（#820）。
     * 这段时间挂 is-moving，样式表里关掉滚动；过渡结束（或兜底的计时到了）再还原。
     */
    const [moving, setMoving] = useState(false);
    const settleTimer = useRef(0);

    useEffect(() => {
        // 收起时阻止键盘焦点落入不可见的输入框，同时保留 DOM 以支持平滑展开/收起过渡。
        bodyRef.current?.toggleAttribute('inert', hidden);
    }, [hidden]);

    useEffect(() => () => window.clearTimeout(settleTimer.current), []);

    const settle = (): void => {
        window.clearTimeout(settleTimer.current);
        setMoving(false);
    };

    const toggle = (): void => {
        setMoving(true);
        window.clearTimeout(settleTimer.current);
        // 过渡 220ms 乘动效倍数；transitionend 没来（动效关了、元素没在画）也会收尾
        settleTimer.current = window.setTimeout(settle, 600);
        setHidden(prev => {
            try {
                window.localStorage.setItem(KEY, prev ? '0' : '1');
            } catch { /* 存不上就只在这次有效 */ }
            return !prev;
        });
    };
    return (
        <>
            <button
                type="button"
                className="sx-inspector-toggle"
                aria-expanded={!hidden}
                title={hidden ? t('展开角色属性') : t('收起角色属性')}
                onClick={toggle}
            >
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                    <path
                        d="M3 5l4 4 4-4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            </button>
            <div
                ref={bodyRef}
                className={`sx-inspector-body${hidden ? ' is-collapsed' : ''}${moving ? ' is-moving' : ''}`}
                aria-hidden={hidden}
                onTransitionEnd={e => {
                    if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows') settle();
                }}
            >
                <div className="sx-inspector-inner">
                    <Inspector target={target} />
                </div>
            </div>
        </>
    );
};

export default CollapsibleInspector;
