import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';

export interface Costume {
    sprite: string;
    image: string;
    asset: any;
}

export const costumeList = (host: any, stage: any): Costume[] =>
    host.runtime.scenes.peerTargets(stage).flatMap((target: any) =>
        (target.sprite?.costumes ?? []).filter((c: any) => c.asset).map((c: any) => ({
            sprite: target.isStage ? '@stage' : target.getName(), image: c.name, asset: c.asset
        })));

export const CostumePicker = ({items, title, pick, close}: {
    items: Costume[];
    title: string;
    pick: (value: Costume) => void;
    close: () => void;
}) => {
    const ref = useRef<HTMLDialogElement>(null);
    const [filter, setFilter] = useState('');
    const [actor, select] = useState('');
    const actors = useMemo(() => Array.from(new Set(items.map(c => c.sprite))), [items]);
    useLayoutEffect(() => {
        ref.current?.showModal();
        return () => ref.current?.close();
    }, []);
    const matches = items.filter(c => (!actor || c.sprite === actor) &&
        (c.sprite + ' ' + c.image).toLowerCase().includes(filter.trim().toLowerCase()));
    return <dialog className="gui-picker gui-controls" ref={ref} onCancel={e => {
        e.preventDefault();
        e.stopPropagation();
        close();
    }} onKeyDown={e => e.stopPropagation()}>
        <div className="gui-picker-head">
            <strong>{title}</strong>
            <button onClick={close}>{t('取消')}</button>
        </div>
        <div className="gui-picker-head">
            <select value={actor} onChange={e => select(e.target.value)}>
                <option value="">{t('全部角色')}</option>
                {actors.map(name => <option key={name} value={name}>
                    {name === '@stage' ? t('舞台') : name}
                </option>)}
            </select>
            <input autoFocus placeholder={t('搜索角色或造型')} value={filter} onChange={e => setFilter(e.target.value)} />
        </div>
        <div className="gui-thumbs">
            {matches.map(c => <button key={JSON.stringify([c.sprite, c.image])}
                title={c.image} onClick={() => pick(c)}>
                <div><AssetThumb asset={c.asset} size={192} /></div>
                <span>{c.image}</span>
                <small>{c.sprite === '@stage' ? t('舞台') : c.sprite}</small>
            </button>)}
        </div>
        {!matches.length && <p>{t('没有找到造型')}</p>}
    </dialog>;
};

export const SkinField = ({label, choice, open, clear}: {
    label: string; choice?: Costume; open: () => void; clear: () => void;
}) => <div className="gui-skin">
    <span>{label}</span>
    <button onClick={open} title={choice?.image}>
        {choice && <AssetThumb asset={choice.asset} size={64} />}
        <span>{choice ? choice.image : t('选择造型')}</span>
    </button>
    {choice && <button onClick={clear} title={t('清除造型')}>×</button>}
</div>;
