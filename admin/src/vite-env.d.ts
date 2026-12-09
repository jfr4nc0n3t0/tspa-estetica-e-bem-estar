/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLIC_KEY?: string;
  readonly VITE_VAPID_PUBLIC_KEY?: string;
  /** Endereço do site (link curto da nota fiscal); padrão https://tspa.com.br */
  readonly VITE_SITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
