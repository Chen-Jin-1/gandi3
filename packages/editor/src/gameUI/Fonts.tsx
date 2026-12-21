import {useLayoutEffect, useRef, useState} from 'react';
import {BUILT_IN_FONTS, fontBytes, fontNameFromFile} from '@/paint2/model/fonts';
import {t} from '@/i18n';

type Font = {family: string; face: FontFace; label: string; asset: unknown};
export const useProjectFonts = (host: any, saved?: Map<string, Font>) => {
    const manager = host.runtime.fontManager;
    const pending = useRef(saved ?? new Map<string, Font>());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useLayoutEffect(() => {
        const fonts = pending.current;
        for (const {face} of fonts.values()) document.fonts.add(face);
        return () => {
            for (const {face} of fonts.values()) document.fonts.delete(face);
        };
    }, []);
    const install = () => {
        for (const font of pending.current.values()) manager.installUI(font);
        pending.current.clear();
    };
    return {manager, pending: pending.current, busy, setBusy, error, setError, install};
};

export const Fonts = ({fonts, value, choose}: {
    fonts: ReturnType<typeof useProjectFonts>; value: string; choose: (v: string) => void;
}) => {
    const {busy, setBusy, manager, pending, error, setError} = fonts;
    const file = useRef<HTMLInputElement>(null);
    const live = useRef(true);
    const onReady = useRef(choose);
    onReady.current = choose;
    useLayoutEffect(() => {
        live.current = true;
        return () => { live.current = false; };
    }, []);
    const load = async (source: string | File) => {
        setBusy(true);
        setError('');
        try {
            const bytes = typeof source === 'string' ? await fontBytes(source) : await source.arrayBuffer();
            if (!bytes) throw new Error();
            const label = typeof source === 'string' ? source : fontNameFromFile(source.name);
            const header = String.fromCharCode(...new Uint8Array(bytes, 0, 4));
            const format = header === 'wOFF' ? 'woff' : header === 'wOF2' ? 'woff2' : header === 'OTTO' ? 'otf' : 'ttf';
            const f: Font = await manager.prepareUI(new Uint8Array(bytes), format, label);
            if (!live.current) return;
            if (!manager.hasFont(f.family) && !pending.has(f.family)) {
                document.fonts.add(f.face);
                pending.set(f.family, f);
            }
            onReady.current(f.family);
        } catch {
            setError(t('字体加载失败，请检查文件或网络'));
        } finally {
            setBusy(false);
        }
    };
    const project = manager.fonts.filter((f: any) => f.uiLabel)
        .map((f: any) => ({family: f.family, label: f.uiLabel})).concat([...pending.values()]);
    return <>
        <label>{t('字体')}<select value={value} disabled={busy} style={{fontFamily: value}}
            onChange={e => {
                const id = e.target.value;
                if (id.startsWith('preset:')) void load(id.slice(7));
                else choose(id);
            }}>
            <option value="sans-serif">{t('系统默认')}</option>
            <option value="serif">{t('衬线体')}</option>
            <option value="monospace">{t('等宽字体')}</option>
            {project.map((f: Font) => <option key={f.family} value={f.family}
                style={{fontFamily: f.family}}>{f.label}</option>)}
            <optgroup label={t('预设字体')}>
                {BUILT_IN_FONTS.map(f => <option key={f.name} value={'preset:' + f.name}>
                    {f.label}{f.remote ? ' ↓' : ''}
                </option>)}
            </optgroup>
        </select></label>
        <input hidden type="file" ref={file} accept=".ttf,.otf,.woff,.woff2" onChange={e => {
            const font = e.target.files?.[0];
            if (font) void load(font);
            e.target.value = '';
        }} />
        <button className="gui-wide" disabled={busy} onClick={() => file.current?.click()}>
            {busy ? t('加载中…') : t('导入字体文件')}
        </button>
        <p>{error || t('字体会随作品保存，请确认有权分发。↓ 需要联网。')}</p>
    </>;
};
