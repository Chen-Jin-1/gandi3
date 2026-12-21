// 图标是一个不可拆分的字素。按字素断行后再合并连续文本，保留连写、字距和字体本身的字偶距。
module.exports = (n, limit, measure, split) => {
    const {p, display, icons} = n;
    const side = p.iconSize || p.fontSize;
    const glyphs = [];
    let start = 0;
    const append = text => {
        for (const ch of split(text)) glyphs.push({text: ch, width: measure(ch)});
    };
    for (const icon of icons) {
        append(display.slice(start, icon.at));
        glyphs.push({icon, width: side});
        start = icon.at + icon.token.length;
    }
    append(display.slice(start));
    if (p.reveal >= 0) glyphs.length = Math.min(glyphs.length, Math.floor(p.reveal));
    const lines = [];
    const lineHeight = Math.max(1, Math.max(p.fontSize, side) + p.leading);
    const constrain = p.overflow !== 'clip' && p.fit !== 'width' && p.kind !== 'input';
    let natural = 0;
    let full = 0;
    let used = 0;
    let row = [];
    let truncated = false;
    const flush = () => {
        let text = '';
        let width = 0;
        const runs = [];
        const finishText = () => {
            if (!text) return;
            runs.push({text, x: width});
            width += measure(text);
            text = '';
        };
        for (const glyph of row) {
            if (glyph.icon) {
                finishText();
                runs.push({image: glyph.icon.image, x: width, size: side});
                width += side;
            } else text += glyph.text;
        }
        finishText();
        lines.push({runs, width});
        used = 0;
        row = [];
        truncated = false;
    };
    for (const glyph of glyphs) {
        if (glyph.text === '\n') {
            natural = Math.max(natural, full);
            full = 0;
            flush();
            continue;
        }
        full += glyph.width;
        if (truncated) continue;
        if (constrain && used + glyph.width > limit) {
            if (p.overflow === 'ellipsis' && p.fit !== 'content') {
                const dots = measure('…');
                while (row.length && used + dots > limit) used -= row.pop().width;
                row.push({text: '…'});
                truncated = true;
                continue;
            }
            if (row.length) flush();
        }
        row.push(glyph);
        used += glyph.width;
    }
    flush();
    return {lines, lineHeight, width: Math.max(natural, full), height: lines.length * lineHeight, rich: true};
};
