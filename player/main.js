import { Buffer } from 'buffer';
if (typeof globalThis.Buffer === 'undefined') {
  globalThis.Buffer = Buffer;
}
import VM from '../packages/vm/src/index.js';
import RenderWebGL from '../packages/render/src/index.js';
export { VM, RenderWebGL };
