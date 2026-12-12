/** Deterministic JSON and SHA-256, shared by native and Node without native packages. */
export function canonical(value: unknown): string {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object") {
        const object = value as Record<string, unknown>;
        return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
    }
    const result = JSON.stringify(value);
    if (result === undefined)
        throw Error("Non-JSON XP evidence");
    return result;
}
export function utf8(value: string): number[] {
    const bytes: number[] = [];
    for (const character of value) {
        const code = character.codePointAt(0)!;
        if (code < 128)
            bytes.push(code);
        else if (code < 2048)
            bytes.push(192 | code >> 6, 128 | code & 63);
        else if (code < 65536)
            bytes.push(224 | code >> 12, 128 | code >> 6 & 63, 128 | code & 63);
        else
            bytes.push(240 | code >> 18, 128 | code >> 12 & 63, 128 | code >> 6 & 63, 128 | code & 63);
    }
    return bytes;
}
const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotate = (v: number, n: number) => v >>> n | v << 32 - n;
export function sha256(value: string): string {
    const bytes = utf8(value);
    const length = bytes.length * 8;
    bytes.push(128);
    while (bytes.length % 64 !== 56)
        bytes.push(0);
    for (let i = 7; i >= 0; i--)
        bytes.push(Math.floor(length / 2 ** (i * 8)) & 255);
    const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    for (let offset = 0; offset < bytes.length; offset += 64) {
        const words = new Array<number>(64);
        for (let i = 0; i < 16; i++)
            words[i] = bytes[offset + i * 4] << 24 | bytes[offset + i * 4 + 1] << 16 | bytes[offset + i * 4 + 2] << 8 | bytes[offset + i * 4 + 3];
        for (let i = 16; i < 64; i++) {
            const x = words[i - 15], y = words[i - 2];
            words[i] = ((rotate(x, 7) ^ rotate(x, 18) ^ x >>> 3) + words[i - 16] + (rotate(y, 17) ^ rotate(y, 19) ^ y >>> 10) + words[i - 7]) | 0;
        }
        let [a, b, c, d, e, f, g, h] = hash;
        for (let i = 0; i < 64; i++) {
            const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + (e & f ^ ~e & g) + constants[i] + words[i]) | 0;
            const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + (a & b ^ a & c ^ b & c)) | 0;
            h = g;
            g = f;
            f = e;
            e = (d + t1) | 0;
            d = c;
            c = b;
            b = a;
            a = (t1 + t2) | 0;
        }
        for (const [i, v] of [a, b, c, d, e, f, g, h].entries())
            hash[i] = (hash[i] + v) | 0;
    }
    return hash.map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
export const MAX_BYTES = 65536;
export const PAGE_SIZE = 32;
export const isRef = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function check(condition: unknown, message = "Invalid XP v3 storage"): asserts condition {
    if (!condition)
        throw Error(message);
}
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const validId = (v: unknown): v is string => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 150;
export const validDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export const safe = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
