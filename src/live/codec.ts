// One call or answer per line; bytes in JSON as Base64.
export const encode = (v: unknown): string => JSON.stringify(v, (_, x) => (x instanceof Uint8Array ? { $bytes: Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('base64') } : x));
export const decode = (text: string): any => JSON.parse(text, (_, x) => (typeof x?.$bytes === 'string' ? new Uint8Array(Buffer.from(x.$bytes, 'base64')) : x));
