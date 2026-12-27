/**
 * In-memory stand-in for an R2 bucket (the subset services/backup.ts uses: put, get, head, list
 * with prefix/delimiter/cursor/limit, delete). Tests only.
 */
interface StoredObject {
  key: string;
  body: Uint8Array;
  uploaded: Date;
  customMetadata: Record<string, string>;
}

export class FakeR2 {
  readonly objects = new Map<string, StoredObject>();
  /** Set to make put() throw for matching keys (failure tests). */
  failPut: ((key: string) => boolean) | null = null;
  puts = 0;

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView,
    opts?: { customMetadata?: Record<string, string> },
  ) {
    if (this.failPut?.(key)) throw new Error(`R2 put failed for ${key}`);
    this.puts++;
    const body =
      typeof value === 'string'
        ? new TextEncoder().encode(value)
        : value instanceof ArrayBuffer
          ? new Uint8Array(value.slice(0))
          : new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    this.objects.set(key, { key, body, uploaded: new Date(), customMetadata: opts?.customMetadata ?? {} });
    return { key, size: body.byteLength };
  }

  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      key,
      size: o.body.byteLength,
      customMetadata: o.customMetadata,
      text: async () => new TextDecoder().decode(o.body),
      arrayBuffer: async () => o.body.slice().buffer,
    };
  }

  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { key, size: o.body.byteLength, uploaded: o.uploaded, customMetadata: o.customMetadata } : null;
  }

  async list(opts: { prefix?: string; delimiter?: string; cursor?: string; limit?: number } = {}) {
    const prefix = opts.prefix ?? '';
    const limit = opts.limit ?? 1000;
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const entries: Array<{ kind: 'object'; key: string } | { kind: 'prefix'; key: string }> = [];
    const seen = new Set<string>();
    for (const k of keys) {
      const rest = k.slice(prefix.length);
      const cut = opts.delimiter ? rest.indexOf(opts.delimiter) : -1;
      if (cut >= 0) {
        const p = prefix + rest.slice(0, cut + opts.delimiter!.length);
        if (!seen.has(p)) {
          seen.add(p);
          entries.push({ kind: 'prefix', key: p });
        }
      } else {
        entries.push({ kind: 'object', key: k });
      }
    }
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const page = entries.slice(start, start + limit);
    const truncated = start + limit < entries.length;
    return {
      objects: page
        .filter((e) => e.kind === 'object')
        .map((e) => ({
          key: e.key,
          size: this.objects.get(e.key)!.body.byteLength,
          uploaded: this.objects.get(e.key)!.uploaded,
        })),
      delimitedPrefixes: page.filter((e) => e.kind === 'prefix').map((e) => e.key),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
    };
  }

  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }

  /** Object keys under a prefix, sorted. */
  keys(prefix = ''): string[] {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  asBucket(): R2Bucket {
    return this as unknown as R2Bucket;
  }
}
