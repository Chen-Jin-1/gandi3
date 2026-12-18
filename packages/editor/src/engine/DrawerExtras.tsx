import React from 'react';
import {useDock} from '@/dock/DockContext';
import {panelsIn} from '@/dock/model';
import {navIcons, type NavIcon} from '@/ui/navIcons';
import * as reg from './registry';
import {openWithPlacement} from './context';
import {isPluginBarPanel} from '@/ui/barEntries';
import {t} from '@/i18n';

/**
 * 面板的图标：扩展给的一段 SVG、内置图标名，或者一两个字。
 *
 * SVG 跟扩展代码同源 —— 那段代码已经在页面里随便跑了，图标不是新的攻击面。
 */
export const PanelIcon: React.FC<{icon?: string; title: string}> = ({icon, title}) => {
    if (icon && icon.trim().startsWith('<')) {
        return <span className="pb-plugin-icon" dangerouslySetInnerHTML={{__html: icon}} />;
    }
    if (icon && icon in navIcons) {
        return <>{navIcons[icon as NavIcon]}</>;
    }
    return <span className="pb-plugin-text">{(icon || title).slice(0, 2)}</span>;
};

/**
 * 抽屉里「扩展」那一组：扩展注册的面板，装上就有格子，卸了就没。
 *
 * 这一组不进用户的置顶 / 收起名单。插件想和内置条目一样被置顶、排序、收起，注册时写
 * `barEntry: true`（见 ui/barPrefsModel）：那样它由顶栏那三个名单管，这里就不再画它。
 */
export const ExtensionDrawerItems: React.FC<{onPick: () => void}> = ({onPick}) => {
    reg.useEngine();
    const dock = useDock();
    const items = reg.listPanelExtras().filter(x => x.bar !== false && !isPluginBarPanel(x));
    if (items.length === 0) {
        return null;
    }
    const open = new Set(panelsIn(dock.layout));
    return (
        <>
            <div className="pb-group">
                {t('扩展')}
                <span className="pb-group-note">{t('安装扩展后在此显示')}</span>
            </div>
            <div className="pb-grid">
                {items.map(item => {
                    const on = open.has(item.panelId);
                    return (
                        <button
                            key={item.panelId}
                            type="button"
                            className={`pb-item${on ? ' is-on' : ''}`}
                            aria-label={item.title}
                            aria-pressed={on}
                            title={item.hint}
                            onClick={() => {
                                if (on) {
                                    dock.close(item.panelId);
                                } else {
                                    openWithPlacement(item.panelId, item.placement);
                                }
                                onPick();
                            }}
                        >
                            <PanelIcon icon={item.icon} title={item.title} />
                            <span className="pb-name">{item.title}</span>
                        </button>
                    );
                })}
            </div>
        </>
    );
};
