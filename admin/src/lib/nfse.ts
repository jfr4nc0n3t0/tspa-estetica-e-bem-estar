// Lê o PDF da nota fiscal (modelo nacional da NFS-e, "DANFSe") no próprio aparelho:
// número, data de emissão, quem é o tomador (CPF/CNPJ e nome) e o valor. Nada sai do aparelho.

export type NfseInfo = {
  number: string | null;
  issuedAt: string | null; // "2026-12-09"
  takerDoc: string | null; // só números (CPF ou CNPJ)
  takerName: string | null;
  amount: number | null;
};

const DOC = /\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/;

/** Procura o rótulo e devolve o primeiro valor que combina, na mesma linha ou nas próximas */
function after(lines: string[], label: RegExp, value: RegExp, ahead = 4, from = 0): RegExpMatchArray | null {
  for (let i = from; i < lines.length; i++) {
    const m = lines[i].match(label);
    if (!m) continue;
    const rest = lines[i].slice((m.index ?? 0) + m[0].length);
    const own = rest.match(value);
    if (own) return own;
    for (let j = i + 1; j <= i + ahead && j < lines.length; j++) {
      const v = lines[j].match(value);
      if (v) return v;
    }
  }
  return null;
}

/** Texto do PDF (uma linha por trecho) → dados da nota; null se não parecer uma NFS-e */
export function parseNfseText(raw: string[]): NfseInfo | null {
  const lines = raw.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!lines.some((l) => /NFS-?e/i.test(l))) return null;

  // Número: o campo "NÚMERO DA NFS-e" (não o da DPS); se faltar, sai da chave de acesso (posições 24 a 36)
  const byLabel = after(lines, /N[ÚU]MERO DA NFS-?e/i, /^\s*(\d{1,15})\s*$/);
  const key = after(lines, /CHAVE DE ACESSO/i, /\b(\d{40})[0-9A-Z]{0,10}\b/, 3);
  const fromKey = key ? key[1].slice(23, 36) : null;
  const rawNumber = byLabel?.[1] ?? fromKey;
  const number = rawNumber ? String(Number(rawNumber)) : null;

  const date = after(lines, /DATA E HORA DA EMISS[ÃA]O DA NFS-?e/i, /(\d{2})\/(\d{2})\/(\d{4})/);
  const issuedAt = date ? `${date[3]}-${date[2]}-${date[1]}` : null;

  // Tomador: o primeiro CPF/CNPJ depois de "TOMADOR" e o nome logo abaixo de "Nome / Nome Empresarial"
  const takerAt = lines.findIndex((l) => /TOMADOR/i.test(l));
  let takerDoc: string | null = null;
  let takerName: string | null = null;
  if (takerAt >= 0) {
    const doc = after(lines, /TOMADOR/i, DOC, 4, takerAt);
    takerDoc = doc ? doc[0].replace(/\D/g, "") : null;
    const nameAt = lines.findIndex((l, i) => i > takerAt && /^Nome \/ Nome Empresarial$/i.test(l));
    if (nameAt > 0 && nameAt + 1 < lines.length && !/[:/]$/.test(lines[nameAt + 1])) takerName = lines[nameAt + 1];
  }

  const value = after(lines, /VALOR DA OPERA[ÇC][ÃA]O/i, /R\$\s*([\d.]+,\d{2})/) ?? after(lines, /VALOR L[ÍI]QUIDO DA NFS-?e/i, /R\$\s*([\d.]+,\d{2})/);
  const amount = value ? Number(value[1].replace(/\./g, "").replace(",", ".")) : null;

  if (!number && !issuedAt && !takerDoc && amount === null) return null;
  return { number, issuedAt, takerDoc, takerName, amount };
}

/** Abre o PDF com o pdf.js (carregado só agora) e lê as 3 primeiras páginas */
export async function readNfse(file: File): Promise<NfseInfo | null> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const lines: string[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      for (const item of content.items) if ("str" in item && item.str.trim()) lines.push(item.str);
    }
    return parseNfseText(lines);
  } finally {
    void task.destroy();
  }
}
