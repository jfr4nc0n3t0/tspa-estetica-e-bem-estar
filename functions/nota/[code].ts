// Cloudflare Pages Function: GET /nota/CODIGO (nota fiscal enviada para a cliente pelo painel).
// Usa as mesmas variáveis do formulário: SUPABASE_URL e SUPABASE_PUBLIC_KEY.
import { handleInvoiceLink, type InvoiceLinkEnv } from "../../shared/invoiceLink";

export function onRequestGet({ params, env }: { params: { code?: string | string[] }; env: InvoiceLinkEnv }) {
  const code = Array.isArray(params.code) ? params.code[0] : params.code;
  return handleInvoiceLink(code ?? "", env);
}
