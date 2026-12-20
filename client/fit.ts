// Fit one line of text to the width of its box by choosing the font size.
// Adapted from grow-to-fit-font-size in Be Prepared (https://github.com/fidian/be-prepared),
// by the same author: grow in big steps until it overflows, then halve the step to home in.

/** Largest font size (up to maxPx) at which el's text fits on one line inside el's width. */
function fit(el: HTMLElement, maxPx: number, minPx: number) {
    const width = el.clientWidth;
    if (!width || !el.textContent) return;
    const fits = () => el.scrollWidth <= width;
    let fz = minPx;
    let step = 16;
    const set = () => (el.style.fontSize = `${fz}px`);
    set();
    while (fz + step <= maxPx) {
        fz += step;
        set();
        if (!fits()) {
            fz -= step;
            break;
        }
    }
    while (step >= 0.25) {
        step /= 2;
        if (fz + step > maxPx) continue;
        fz += step;
        set();
        if (!fits()) fz -= step;
    }
    set();
}

/**
 * Keep el's text on one line at the largest size that fits (never above maxPx), refitting
 * when its box is resized or its text changes. el should be a block whose width comes from
 * its container, not from its text.
 */
export function fitText(el: HTMLElement, maxPx: number, minPx = 8): void {
    el.style.whiteSpace = "nowrap";
    el.style.overflow = "hidden";
    let queued = false;
    const refit = () => {
        if (queued) return;
        queued = true;
        // A microtask, not an animation frame: runs even while the tab is in the background.
        queueMicrotask(() => {
            queued = false;
            fit(el, maxPx, minPx);
        });
    };
    let lastWidth = -1;
    new ResizeObserver(() => {
        // Changing the font size can change the height; only a new width needs a refit.
        if (el.clientWidth !== lastWidth) {
            lastWidth = el.clientWidth;
            refit();
        }
    }).observe(el);
    new MutationObserver(refit).observe(el, { childList: true, characterData: true, subtree: true });
    refit();
}
