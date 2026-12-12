const keyOpcodes = new Set([
    'event_whenkeypressed',
    'sensing_keyoptions',
    'GandiJoystick_whenJoystickMoved',
    'GandiJoystick_getJoystickDistance',
    'GandiJoystick_getJoystickDirection'
]);

// 预编译后感知积木和菜单影子块已不存在。旧发布包至少还保留按键帽子的字段。
module.exports = targets => {
    const keys = new Set();
    for (const target of targets) {
        if (!target.isOriginal) continue;
        const blocks = target.blocks;
        if (blocks._monitoredKeys) {
            for (const key of blocks._monitoredKeys) keys.add(key);
            continue;
        }
        for (const block of blocks._compiledScriptList || Object.values(blocks._blocks)) {
            if (!keyOpcodes.has(block.opcode)) continue;
            const field = block.fields.KEY_OPTION || block.fields.JOYSTICK;
            if (field && (typeof field.value === 'string' || Number.isFinite(field.value))) {
                keys.add(field.value);
            }
        }
    }
    return [...keys];
};
