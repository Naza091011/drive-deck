/** 設定と試験で使う Node.js の機能だけの型。@types/node を入れると、画面側の setTimeout などの型まで変わってしまう。 */
declare module 'node:fs' {
  export function existsSync(path: string | URL): boolean;
  export function readFileSync(path: string | URL): Uint8Array<ArrayBuffer>;
  export function readFileSync(path: string | URL, encoding: 'utf8'): string;
}
declare module 'node:crypto' {
  export function createHash(kind: 'sha256'): { update(text: string): { digest(form: 'hex'): string } };
}
declare module 'node:zlib' {
  export function crc32(data: Uint8Array): number;
  export function deflateRawSync(data: Uint8Array): Uint8Array<ArrayBuffer>;
}
