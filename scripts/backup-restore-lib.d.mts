// Types for scripts/backup-restore-lib.mjs (used by the TypeScript round-trip test).
export interface RestoreTable {
  name: string;
  columns: string[];
  foreignKeys: Array<{ from: string; table: string; to: string | null }>;
  rows: number;
  files: Array<{ name: string; rows: number; bytes: number; sha256: string }>;
  data: unknown[][];
}

export const SUPPORTED_FORMAT: string;
export const SUPPORTED_FORMAT_VERSION: number;
export const RESTORE_RULES: Record<
  string,
  { insertOverrides: Record<string, unknown>; restoreAfter: string[]; key: string }
>;
export const DISABLED_TRIGGERS: string[];
export const REPLACE_TABLES: string[];
export const SKIP_ROWS: Record<string, { column: string; values: unknown[] }>;

export function sha256Hex(bytes: Uint8Array): Promise<string>;
export function importBackupKey(base64: string): Promise<{ key: CryptoKey; fingerprint: string }>;
export function checkManifest(manifest: unknown): void;
export function readBackup(
  manifest: unknown,
  readFile: (name: string) => Promise<Uint8Array | ArrayBuffer>,
  opts?: { keyBase64?: string },
): Promise<RestoreTable[]>;
export function sqlLiteral(v: unknown): string;
export function generateRestoreSql(manifest: unknown, tables: RestoreTable[], opts?: { force?: boolean }): string;
