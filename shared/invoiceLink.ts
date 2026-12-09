// Link curto da nota fiscal para a cliente: tspa.com.br/nota/CODIGO (vale 30 dias).
// O painel guarda o código com um endereço assinado do arquivo (pasta privada "notas" do Supabase).
// Aqui o site busca esse endereço pela função invoice_link do banco (só com o código exato e dentro
// da validade) e entrega o arquivo com o endereço do TSpa, sem mostrar o do Supabase.
// Usado pela função da Cloudflare (functions/nota/[code].ts) e pelo servidor Express (server/routes.ts).

export type InvoiceLinkEnv = { SUPABASE_URL?: string; SUPABASE_PUBLIC_KEY?: string };

const WHATSAPP = "https://wa.me/5583988896935?text=" + encodeURIComponent("Olá! O link da minha nota fiscal não abriu. Pode me mandar de novo?");

/** Página simples (nas cores do TSpa) quando o link não abre */
function page(status: number, title: string, text: string) {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · TSpa</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#E4DFD9;color:#464543;font:16px/1.55 system-ui,-apple-system,sans-serif}
main{max-width:360px;padding:32px 24px;text-align:center}h1{font:400 28px/1.2 Georgia,serif;color:#46452F;margin:0 0 12px}p{margin:0 0 24px}
a{display:inline-block;background:#67664A;color:#fff;text-decoration:none;border-radius:999px;padding:12px 22px;font-weight:500}</style></head>
<body><main><h1>${title}</h1><p>${text}</p><a href="${WHATSAPP}">Pedir pelo WhatsApp</a></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

/** Nome do arquivo para o cabeçalho (com acentos pelo padrão filename*) */
function disposition(name: string) {
  const clean = name.replace(/[\r\n"\\/]/g, " ").trim().slice(0, 150) || "nota-fiscal";
  const ascii = clean.normalize("NFD").replace(/[^\x20-\x7e]/g, "");
  return `inline; filename="${ascii || "nota-fiscal"}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export async function handleInvoiceLink(code: string, env: InvoiceLinkEnv): Promise<Response> {
  if (!/^[A-Za-z0-9]{12}$/.test(code)) return page(404, "Link não encontrado", "Confira se o link chegou inteiro na mensagem.");
  const base = env.SUPABASE_URL?.trim().replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
  const key = env.SUPABASE_PUBLIC_KEY?.trim();
  if (!base || !key) return page(503, "Nota indisponível", "Não conseguimos abrir a nota agora. Tente de novo daqui a pouco.");

  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // chave "anon" antiga (JWT)
  try {
    const found = await fetch(`${base}/rest/v1/rpc/invoice_link`, { method: "POST", headers, body: JSON.stringify({ p_code: code }) });
    if (!found.ok) throw new Error(`invoice_link ${found.status}`);
    const rows = (await found.json()) as { url?: string; name?: string; mime?: string }[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row?.url) {
      return page(404, "Este link expirou", "O link da nota vale 30 dias. Peça um novo pelo WhatsApp que a gente manda rapidinho.");
    }
    // Só busca arquivos da pasta "notas" do próprio Supabase do TSpa
    if (!row.url.startsWith(`${base}/storage/v1/object/sign/notas/`)) throw new Error("endereço inesperado");

    const file = await fetch(row.url);
    if (!file.ok || !file.body) {
      return page(404, "Este link expirou", "A nota não está mais disponível neste link. Peça um novo pelo WhatsApp.");
    }
    return new Response(file.body, {
      status: 200,
      headers: {
        "Content-Type": row.mime || file.headers.get("Content-Type") || "application/octet-stream",
        "Content-Disposition": disposition(row.name ?? "nota-fiscal"),
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch (err) {
    console.error("[nota]", err instanceof Error ? err.message : err);
    return page(502, "Nota indisponível", "Não conseguimos abrir a nota agora. Tente de novo daqui a pouco ou peça pelo WhatsApp.");
  }
}
