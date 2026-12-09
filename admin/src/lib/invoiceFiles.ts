// Arquivo da nota fiscal (PDF ou foto) na pasta privada "notas" do Supabase.
import { run, supabase } from "./supabase";
import type { InvoiceFile } from "./types";

const BUCKET = "notas";
export const INVOICE_FILE_MAX = 10 * 1024 * 1024;
export const INVOICE_FILE_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic";
const ALLOWED = INVOICE_FILE_ACCEPT.split(",");
/** Endereço do site, onde fica o link curto da nota (tspa.com.br/nota/CODIGO) */
const SITE_URL = (import.meta.env.VITE_SITE_URL ?? "https://tspa.com.br").replace(/\/$/, "");
const LINK_DAYS = 30;

export const INVOICE_FILE_COLS = "id, path, name, size, mime, created_at";

/** Dono do arquivo: atendimento, sinal, venda de vale ou pacote, ou nota do mês */
export type InvoiceFileOwner =
  | { table: "appointments" | "appointment_deposits" | "gift_cards" | "client_packages"; id: string }
  | { table: "invoice_months"; month: string };

const FOLDER = { appointments: "atendimento", appointment_deposits: "sinal", gift_cards: "vale", client_packages: "pacote" } as const;

function ownerQuery(owner: InvoiceFileOwner, fileId: string | null) {
  const q = supabase.from(owner.table).update({ invoice_file_id: fileId });
  return owner.table === "invoice_months" ? q.eq("month", owner.month) : q.eq("id", owner.id);
}

/** "96 KB", "1,2 MB" */
export function fileSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

/** Confere tipo e tamanho antes de enviar (mensagem para a tela, ou null se estiver ok) */
export function checkInvoiceFile(file: File) {
  if (!ALLOWED.includes(file.type)) return "Escolha um PDF ou uma foto (JPG, PNG ou HEIC).";
  if (file.size > INVOICE_FILE_MAX) return "O arquivo passa de 10 MB. Peça ao contador o PDF, que é bem menor.";
  if (file.size === 0) return "O arquivo está vazio.";
  return null;
}

function extension(file: File) {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (/^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  return file.type === "application/pdf" ? "pdf" : file.type.split("/")[1] ?? "bin";
}

/** Envia o arquivo, registra e liga à nota. Se já havia um, troca (e apaga o antigo). */
export async function attachInvoiceFile(owner: InvoiceFileOwner, file: File, previous: InvoiceFile | null) {
  const problem = checkInvoiceFile(file);
  if (problem) throw new Error(problem);
  const folder = owner.table === "invoice_months" ? `mes/${owner.month.slice(0, 7)}` : `${FOLDER[owner.table]}/${owner.id}`;
  const path = `${folder}/${Date.now()}.${extension(file)}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  try {
    const row = (await run(
      supabase.from("invoice_files").insert({ path, name: file.name.slice(0, 200) || `nota.${extension(file)}`, size: file.size, mime: file.type }).select(INVOICE_FILE_COLS).single(),
    )) as InvoiceFile;
    await run(ownerQuery(owner, row.id));
    if (previous) await deleteInvoiceFile(previous).catch(() => undefined);
    return row;
  } catch (err) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw err;
  }
}

/** Apaga o arquivo e o registro (a nota fica sem arquivo; os links da cliente param de abrir) */
export async function deleteInvoiceFile(file: InvoiceFile) {
  const { error } = await supabase.storage.from(BUCKET).remove([file.path]);
  if (error) throw error;
  await run(supabase.from("invoice_files").delete().eq("id", file.id));
}

/** Tira o arquivo da nota */
export async function detachInvoiceFile(owner: InvoiceFileOwner, file: InvoiceFile) {
  await run(ownerQuery(owner, null));
  await deleteInvoiceFile(file);
}

/**
 * Abre (ou baixa) o arquivo numa aba nova. A aba abre na hora do toque e o
 * endereço chega depois: assim o iPhone não bloqueia a janela.
 */
export async function openInvoiceFile(file: InvoiceFile, download = false) {
  const tab = window.open("", "_blank");
  try {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(file.path, 600, download ? { download: file.name } : undefined);
    if (error || !data) throw error ?? new Error("Não consegui abrir o arquivo.");
    if (tab) tab.location.href = data.signedUrl;
    else window.location.href = data.signedUrl;
  } catch (err) {
    tab?.close();
    throw err;
  }
}

function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

/** Link curto para a cliente (tspa.com.br/nota/CODIGO), válido por 30 dias. Reaproveita um que ainda vale 7 dias ou mais. */
export async function invoiceShareLink(file: InvoiceFile) {
  const minExpiry = new Date(Date.now() + 7 * 864e5).toISOString();
  const existing = (await run(
    supabase.from("invoice_links").select("code").eq("file_id", file.id).gt("expires_at", minExpiry).order("expires_at", { ascending: false }).limit(1),
  )) as { code: string }[];
  if (existing[0]) return `${SITE_URL}/nota/${existing[0].code}`;

  const seconds = LINK_DAYS * 86400;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(file.path, seconds);
  if (error || !data) throw error ?? new Error("Não consegui criar o link da nota.");
  const code = randomCode();
  await run(
    supabase.from("invoice_links").insert({ code, file_id: file.id, url: data.signedUrl, expires_at: new Date(Date.now() + (seconds - 3600) * 1000).toISOString() }),
  );
  return `${SITE_URL}/nota/${code}`;
}
