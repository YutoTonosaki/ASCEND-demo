import type { StorageAdapter } from "../../storage";
import { canonical, check, isRecord, isRef, MAX_BYTES, PAGE_SIZE, safe, sha256, utf8 } from "./codec";
import type { Entry, IndexRef, Page } from "./types";
/** One-operation cache. Only reachable staged objects are flushed. No deletion. */
export class Objects {
    private cache = new Map<string, unknown>();
    private staged = new Map<string, string>();
    constructor(private adapter: StorageAdapter<string>, private namespace: string) { }
    stage(value: unknown): string {
        const raw = canonical(value);
        check(utf8(raw).length <= MAX_BYTES, "XP v3 object exceeds byte bound");
        const ref = sha256(raw);
        this.cache.set(ref, value);
        this.staged.set(ref, raw);
        return ref;
    }
    async get(ref: string): Promise<unknown> {
        check(isRef(ref));
        if (this.cache.has(ref))
            return this.cache.get(ref);
        const raw = await this.adapter.read(`${this.namespace}/objects/${ref}`);
        check(raw !== null && utf8(raw).length <= MAX_BYTES && sha256(raw) === ref, "Missing or corrupt XP v3 revision");
        const value: unknown = JSON.parse(raw);
        check(canonical(value) === raw);
        this.cache.set(ref, value);
        return value;
    }
    async flush(root: unknown): Promise<void> {
        const visited = new Set<string>();
        const visit = async (value: unknown): Promise<void> => {
            if (!value || typeof value !== "object")
                return;
            for (const [key, child] of Object.entries(value)) {
                if (["ref", "activation", "receiptRef", "dayRef"].includes(key) && isRef(child)) {
                    if (visited.has(child))
                        continue;
                    visited.add(child);
                    const raw = this.staged.get(child);
                    if (!raw)
                        continue;
                    await visit(this.cache.get(child));
                    const storageKey = `${this.namespace}/objects/${child}`;
                    const existing = await this.adapter.read(storageKey);
                    check(existing === null || existing === raw, "Immutable XP revision conflict");
                    if (existing === null)
                        await this.adapter.write(storageKey, raw);
                    check(await this.adapter.read(storageKey) === raw, "XP revision readback failed");
                }
                else
                    await visit(child);
            }
        };
        await visit(root);
    }
}
export function validIndex(value: unknown): value is IndexRef {
    return isRecord(value) && Object.keys(value).sort().join() === "count,height,max,min,ref,sum" &&
        isRef(value.ref) && typeof value.min === "string" && typeof value.max === "string" &&
        value.min.length > 0 && value.max.length <= 200 && value.min <= value.max &&
        safe(value.count) && value.count > 0 && safe(value.sum) && safe(value.height) && value.height <= 16;
}
function descriptor(page: Page, ref: string): IndexRef {
    if (page.kind === "leaf")
        return { ref, min: page.entries[0].key, max: page.entries.at(-1)!.key,
            count: page.entries.length, sum: page.entries.reduce((n, e) => n + e.sum, 0), height: 0 };
    return { ref, min: page.children[0].min, max: page.children.at(-1)!.max,
        count: page.children.reduce((n, c) => n + c.count, 0), sum: page.children.reduce((n, c) => n + c.sum, 0), height: page.children[0].height + 1 };
}
function stage(objects: Objects, page: Page): IndexRef {
    const result = descriptor(page, objects.stage(page));
    check(validIndex(result));
    return result;
}
export async function pageAt(objects: Objects, index: IndexRef): Promise<Page> {
    check(validIndex(index));
    const value = await objects.get(index.ref);
    check(isRecord(value) && value.version === 1);
    if (value.kind === "leaf") {
        check(Object.keys(value).sort().join() === "entries,kind,version" && Array.isArray(value.entries) && value.entries.length > 0 && value.entries.length <= PAGE_SIZE);
        let previous = "";
        for (const entry of value.entries) {
            check(isRecord(entry) && Object.keys(entry).sort().join() === "key,sum,value" && typeof entry.key === "string" && entry.key > previous && entry.key.length <= 200 && safe(entry.sum));
            previous = entry.key;
        }
    }
    else {
        check(value.kind === "branch" && Object.keys(value).sort().join() === "children,kind,version" && Array.isArray(value.children) && value.children.length >= 2 && value.children.length <= PAGE_SIZE);
        let previous = "";
        let height: number | null = null;
        for (const child of value.children) {
            check(validIndex(child) && child.min > previous && (height === null || child.height === height));
            previous = child.max;
            height = child.height;
        }
    }
    const page = value as unknown as Page;
    check(canonical(descriptor(page, index.ref)) === canonical(index), "XP index summary mismatch");
    return page;
}
export async function lookup(objects: Objects, index: IndexRef | null, key: string): Promise<Entry | null> {
    if (!index || key < index.min || key > index.max)
        return null;
    const page = await pageAt(objects, index);
    if (page.kind === "leaf")
        return page.entries.find(e => e.key === key) ?? null;
    const child = page.children.find(c => key >= c.min && key <= c.max);
    return child ? lookup(objects, child, key) : null;
}
export async function insert(objects: Objects, index: IndexRef | null, entry: Entry): Promise<IndexRef> {
    const update = async (current: IndexRef): Promise<IndexRef[]> => {
        const page = await pageAt(objects, current);
        if (page.kind === "leaf") {
            const entries = page.entries.filter(e => e.key !== entry.key).concat(entry).sort((a, b) => a.key < b.key ? -1 : 1);
            if (entries.length <= PAGE_SIZE)
                return [stage(objects, { version: 1, kind: "leaf", entries })];
            const middle = Math.floor(entries.length / 2);
            return [entries.slice(0, middle), entries.slice(middle)].map(entries => stage(objects, { version: 1, kind: "leaf", entries }));
        }
        let position = page.children.findIndex(c => entry.key <= c.max);
        if (position < 0)
            position = page.children.length - 1;
        const children = [...page.children];
        children.splice(position, 1, ...await update(children[position]));
        if (children.length <= PAGE_SIZE)
            return [stage(objects, { version: 1, kind: "branch", children })];
        const middle = Math.floor(children.length / 2);
        return [children.slice(0, middle), children.slice(middle)].map(children => stage(objects, { version: 1, kind: "branch", children }));
    };
    if (!index)
        return stage(objects, { version: 1, kind: "leaf", entries: [entry] });
    const roots = await update(index);
    return roots.length === 1 ? roots[0] : stage(objects, { version: 1, kind: "branch", children: roots });
}
export async function* entries(objects: Objects, index: IndexRef | null): AsyncGenerator<Entry> {
    if (!index)
        return;
    const page = await pageAt(objects, index);
    if (page.kind === "leaf")
        yield* page.entries;
    else
        for (const child of page.children)
            yield* entries(objects, child);
}
