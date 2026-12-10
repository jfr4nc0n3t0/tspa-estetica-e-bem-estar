import { useRef, useState } from "react";
import { Image as ImageIcon, Loader2, Paperclip } from "lucide-react";
import { friendlyError } from "../lib/errors";
import { fmt } from "../lib/format";
import {
  INVOICE_FILE_ACCEPT,
  attachInvoiceFile,
  detachInvoiceFile,
  fileSize,
  openInvoiceFile,
  type InvoiceFileOwner,
} from "../lib/invoiceFiles";
import { readNfse, type NfseInfo } from "../lib/nfse";
import type { InvoiceFile } from "../lib/types";
import { useConfirm } from "./Confirm";
import { cx } from "./ui";
import { useToast } from "./Toast";

/**
 * Anexar, abrir, baixar, trocar ou tirar o arquivo da nota fiscal (salva na hora).
 * Com PDF, também lê a nota: `info` vem com os dados lidos, ou null se não deu para ler (foto: undefined).
 */
export function InvoiceFileField({
  owner,
  file,
  onChange,
}: {
  owner: InvoiceFileOwner;
  file: InvoiceFile | null;
  onChange: (file: InvoiceFile | null, info?: NfseInfo | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Arrastar e soltar (no computador): conta entradas/saídas porque os filhos também disparam os eventos
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  async function pick(chosen: File | undefined) {
    if (input.current) input.current.value = "";
    if (!chosen) return;
    setBusy(true);
    setError(null);
    // Lê o PDF enquanto envia (no próprio aparelho)
    const reading = chosen.type === "application/pdf" ? readNfse(chosen).catch(() => null) : Promise.resolve(undefined);
    try {
      const row = await attachInvoiceFile(owner, chosen, file);
      onChange(row, await reading);
      toast(file ? "Arquivo trocado." : "Arquivo anexado.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!file) return;
    const ok = await confirm({
      title: "Tirar o arquivo?",
      message: "O arquivo da nota é apagado do painel e os links enviados para a cliente param de abrir.",
      confirmLabel: "Tirar",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await detachInvoiceFile(owner, file);
      onChange(null);
      toast("Arquivo tirado.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function open(download: boolean) {
    if (!file) return;
    setError(null);
    openInvoiceFile(file, download).catch((err) => setError(friendlyError(err)));
  }

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const drop = {
    onDragEnter(e: React.DragEvent) {
      if (!hasFiles(e) || busy) return;
      e.preventDefault();
      depth.current += 1;
      setDragging(true);
    },
    onDragOver(e: React.DragEvent) {
      if (!hasFiles(e) || busy) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave(e: React.DragEvent) {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop(e: React.DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (busy) return;
      if (e.dataTransfer.files.length > 1) {
        setError("Solte um arquivo só: o PDF ou a foto da nota.");
        return;
      }
      pick(e.dataTransfer.files[0]);
    },
  };

  const isPdf = file?.mime === "application/pdf";
  const link = "text-sm font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50";

  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium text-foreground/80">Arquivo da nota</span>
      <input ref={input} type="file" accept={INVOICE_FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => pick(e.target.files?.[0])} />
      <div {...drop} className="relative">
      {file ? (
        <>
          <button
            type="button"
            onClick={() => open(false)}
            disabled={busy}
            className="flex w-full items-center gap-3 rounded-2xl border border-border/80 bg-card px-3 py-2.5 text-left hover:bg-muted/50"
          >
            <span className={cx("grid h-11 w-9 shrink-0 place-items-center rounded-md text-[10px] font-bold", isPdf ? "bg-danger/10 text-danger" : "bg-primary/10 text-primary")}>
              {isPdf ? "PDF" : <ImageIcon className="h-4 w-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{file.name}</span>
              <span className="block text-xs text-muted-foreground">
                {fileSize(file.size)} · anexado em {fmt(file.created_at, "dd/MM")}
              </span>
            </span>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          </button>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
            <button type="button" className={link} onClick={() => open(false)} disabled={busy}>
              Abrir
            </button>
            <button type="button" className={link} onClick={() => open(true)} disabled={busy}>
              Baixar
            </button>
            <button type="button" className={link} onClick={() => input.current?.click()} disabled={busy}>
              Trocar
            </button>
            <button type="button" className={cx(link, "text-muted-foreground")} onClick={remove} disabled={busy}>
              Tirar
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy}
          className="flex w-full flex-col items-center gap-0.5 rounded-2xl border-[1.5px] border-dashed border-input bg-card px-4 py-4 text-center hover:bg-muted/50 disabled:opacity-70"
        >
          <span className="inline-flex items-center gap-2 text-sm font-medium text-primary">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Paperclip className="h-4 w-4" />}
            {busy ? "Enviando…" : "Anexar PDF ou foto"}
          </span>
          <span className="text-xs text-muted-foreground">
            <span className="md:hidden">Toque para escolher</span>
            <span className="hidden md:inline">Clique ou arraste o arquivo para cá</span> · até 10 MB
          </span>
        </button>
      )}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl bg-card">
          <span className="flex h-full items-center justify-center gap-2 rounded-2xl border-[1.5px] border-dashed border-primary bg-primary/10 text-sm font-medium text-primary">
            <Paperclip className="h-4 w-4" />
            {file ? "Solte para trocar o arquivo" : "Solte o arquivo aqui"}
          </span>
        </div>
      )}
      </div>
      {error && <p className="mt-2 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{error}</p>}
    </div>
  );
}

