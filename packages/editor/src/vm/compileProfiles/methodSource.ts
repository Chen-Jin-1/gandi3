export const fnv = (s: string): string => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16);
};

export const sourceOf = (o: unknown, names: string[]): string => names.map(n => {
    const f = o && (o as Record<string, unknown>)[n];
    return typeof f === 'function' ? Function.prototype.toString.call(f).replace(/\r\n/g, '\n') : `<missing ${n}>`;
}).join('\n');
