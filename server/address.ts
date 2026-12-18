import { networkInterfaces } from "node:os";
import QRCode from "qrcode";

export interface Candidate {
    iface: string;
    address: string;
}

type IfaceMap = Record<string, { address: string; family: string | number; internal: boolean }[] | undefined>;

const SKIP_IFACE = /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|tailscale|zt|tun|tap)/i;

/** IPv4 addresses that phones on the travel router could plausibly reach, best first. */
export function candidates(ifaces: IfaceMap = networkInterfaces() as IfaceMap): Candidate[] {
    const list: Candidate[] = [];
    for (const [iface, addrs] of Object.entries(ifaces)) {
        if (!addrs || SKIP_IFACE.test(iface)) continue;
        for (const a of addrs) {
            const v4 = a.family === "IPv4" || a.family === 4;
            if (!v4 || a.internal) continue;
            if (a.address.startsWith("169.254.")) continue;
            list.push({ iface, address: a.address });
        }
    }
    return list.sort((a, b) => rank(a.address) - rank(b.address));
}

function rank(ip: string): number {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    const m = /^172\.(\d+)\./.exec(ip);
    // 172.16-31 is private, but on this laptop 172.17+ are Docker bridges.
    if (m) return Number(m[1]) >= 16 && Number(m[1]) <= 31 ? 3 : 2;
    return 2;
}

export function pickAddress(override?: string, ifaces?: IfaceMap): string {
    if (override) return override;
    return candidates(ifaces)[0]?.address ?? "localhost";
}

export function joinUrl(host: string, port: number): string {
    return port === 80 ? `http://${host}/` : `http://${host}:${port}/`;
}

export async function qrSvg(text: string): Promise<string> {
    return QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
}

export async function qrTerminal(text: string): Promise<string> {
    return QRCode.toString(text, { type: "terminal", small: true });
}
