/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MODE?: 'local' | 'gas' | 'd1';
  readonly VITE_GAS_WEB_APP_URL?: string;
  readonly VITE_API_URL?: string;
  readonly VITE_APP_ENV?: 'development' | 'staging' | 'production';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.gs?raw' {
  const content: string;
  export default content;
}
