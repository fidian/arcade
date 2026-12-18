// A do-nothing CanvasRenderingContext2D for running render() in tests.
export function stubCtx(): CanvasRenderingContext2D {
    const calls = { count: 0 };
    const handler: ProxyHandler<object> = {
        get(target: any, prop) {
            if (prop in target) return target[prop];
            if (prop === "measureText") return () => ({ width: 10 });
            if (prop === "createLinearGradient" || prop === "createRadialGradient" || prop === "createPattern") {
                return () => ({ addColorStop() {} });
            }
            if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
            return () => {
                calls.count++;
            };
        },
        set(target: any, prop, value) {
            target[prop] = value;
            return true;
        },
    };
    return new Proxy({ calls }, handler) as unknown as CanvasRenderingContext2D;
}
