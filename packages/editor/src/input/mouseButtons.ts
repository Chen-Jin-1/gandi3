// Chromium 在侧键松开时才导航。录键在按下时已经结束，所以单独等这次松开。
export const guardMouseNavigation = (event: MouseEvent): void => {
    if (event.button !== 3 && event.button !== 4) return;
    const win = event.view ?? window;
    const controller = new AbortController();
    const options = {capture: true, signal: controller.signal};
    const finish = (): void => controller.abort();
    const release = (e: MouseEvent): void => {
        if (e.button !== event.button) return;
        e.preventDefault();
        finish();
    };
    win.addEventListener('pointerup', release, options);
    win.addEventListener('mouseup', release, options);
    win.addEventListener('pointercancel', finish, options);
    win.addEventListener('blur', finish, options);
};
