import React from 'react';
import {partText, type Filled, type Part, type Shape} from './catalog';

/**
 * 参考 Gandi-IDE/gandi-plugins 的 fast-input（Tacodiva / Scratch Addons）
 * https://github.com/Gandi-IDE/gandi-plugins/tree/1d3b7ea/src/plugins/fast-input
 * 直接从解析树排版单行 SVG，分支槽横放，避免创建临时 Blockly 工作区。
 */
interface Piece {
    width: number;
    node: React.ReactNode;
}

const font = '12px Arial, sans-serif';
let measure: CanvasRenderingContext2D | null = null;
const textWidth = (label: string): number => {
    if (!measure) {
        measure = document.createElement('canvas').getContext('2d');
        if (!measure) return label.length * 12;
        measure.font = font;
    }
    return Math.ceil(measure.measureText(label).width);
};

const outline = (shape: Shape, w: number): React.ReactNode => {
    if (shape === 'reporter') return <rect y={-14} width={w} height={28} rx={14} />;
    if (shape === 'boolean') {
        return <path d={`M0 0L14 -14H${w - 14}L${w} 0l-14 14H14Z`} />;
    }
    const top = shape === 'hat' ? '' : 'H9q1 0 2 1l3 3q1 1 2 1h9q1 0 2-1l3-3q1-1 2-1';
    const bottom = shape === 'cap' ? '' : 'H32q-1 0-2 1l-3 3q-1 1-2 1h-9q-1 0-2-1l-3-3q-1-1-2-1';
    return <path d={`M3 -16${top}H${w - 3}q3 0 3 3v26q0 3-3 3${bottom}H3q-3 0-3-3v-26q0-3 3-3Z`} />;
};

const field = (block: Filled, part: Part, i: number): Piece => {
    if ('stmt' in part) {
        // 分支槽沿用积木的斜角接口，上下对齐外框。
        return {
            width: 48,
            node: <path
                fill="#0003"
                d="M5-16H48v4q0 2-1 3l-3 3q-1 1-1 3v6q0 2 1 3l3 3q1 1 1 3v4H5v-4q0-2-1-3L1 6Q0 5 0 3v-6q0-2 1-3l3-3q1-1 1-3Z"
            />
        };
    }
    const child = block.blocks.get(i);
    if (child) return layout(child, true);
    // 长文本只省略候选里的显示，悬浮提示和插入值仍保留原文。
    const raw = partText(part, i, block.values, block.blocks);
    const label = 'slot' in part && textWidth(raw) > 180 ? Array.from(raw).slice(0, 14).join('') + '…' : raw;
    const size = textWidth(label);
    if ('lit' in part) return {width: size, node: <text y={4}>{label}</text>};
    const {kind, input} = part.slot;
    if (kind === 'boolean') {
        return {width: 32, node: <path fill="#0003" d="M0 0L10-10H22L32 0L22 10H10Z" />};
    }
    const menu = kind === 'menu' || kind === 'variable';
    const width = Math.max(26, size + 14);
    const fill = menu ? (input ? '#0002' : 'transparent') : 'white';
    return {
        width,
        node: <>
            <rect y={-11} width={width} height={22} rx={menu && !input ? 3 : 11} fill={fill} stroke="#0003" />
            <text x={width / 2} y={4} textAnchor="middle" fill={menu ? 'white' : '#495166'}>{label}</text>
        </>
    };
};

function layout (block: Filled, nested = false): Piece {
    const {shape, colour, parts} = block.template;
    const padding = shape === 'boolean' ? 16 : shape === 'reporter' ? 8 : 6;
    let x = padding;
    const fields = parts.map((part, i) => {
        const piece = field(block, part, i);
        const start = x;
        x += piece.width + 5;
        return <g key={i} transform={`translate(${start} 0)`}>{piece.node}</g>;
    });
    const width = Math.max(shape === 'reporter' ? 28 : 48, x - 5 + padding);
    const scale = nested ? 0.85 : 1;
    return {
        width: width * scale,
        node: <g transform={`scale(${scale})`}>
            <g fill={colour} stroke="#0003" strokeLinejoin="round">{outline(shape, width)}</g>
            <g fill="white">{fields}</g>
        </g>
    };
}

export const CandidateBlock = React.memo(({block}: {block: Filled}) => {
    const {width, node} = layout(block);
    const w = Math.ceil(width) + 2;
    return (
        <svg aria-hidden preserveAspectRatio="xMinYMid meet" width={w} height={40} viewBox={`-1 -18 ${w} 40`} style={{font}}>
            {node}
        </svg>
    );
});
