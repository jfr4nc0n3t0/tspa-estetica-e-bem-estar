import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { getYear } from "date-fns";
import { feeAmount, missingFee, netAmount, paymentLabel } from "./fees";
import { brl, cap, fmt } from "./format";
import type { Transaction } from "./types";

/** Relatório do Financeiro em PDF: o mês ou o ano que está na tela, com os mesmos números dela. */

type ReportData = {
  view: "mes" | "ano";
  period: Date;
  transactions: Transaction[];
  /** Ainda a receber dos atendimentos do período */
  due: number;
  /** Despesas fixas de um mês futuro, ainda não lançadas */
  projected: number;
};

const INK = rgb(0.22, 0.22, 0.21);
const SOFT = rgb(0.45, 0.42, 0.37);
const SAGE = rgb(0.4, 0.4, 0.29);
const LINE = rgb(0.86, 0.83, 0.79);
const FILL = rgb(0.96, 0.945, 0.925);
const RED = rgb(0.61, 0.31, 0.23);

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 44;
const WIDTH = A4[0] - MARGIN * 2;

type Column = { title: string; width: number; right?: boolean };
type Row = { cells: string[]; bold?: boolean; tone?: RGB };

const sum = (rows: Transaction[], value: (t: Transaction) => number) => rows.reduce((s, t) => s + value(t), 0);

class Doc {
  page!: PDFPage;
  y = 0;
  constructor(readonly pdf: PDFDocument, readonly regular: PDFFont, readonly bold: PDFFont) {
    this.addPage();
  }

  addPage() {
    this.page = this.pdf.addPage(A4);
    this.y = A4[1] - MARGIN;
  }

  room(height: number) {
    if (this.y - height < MARGIN + 18) this.addPage();
  }

  /** A fonte padrão do PDF só tem letras latinas: troca o que ela não desenha (ex.: emoji no nome) */
  clean(text: string) {
    return [...text.replace(/[\u00a0\u202f]/g, " ").replace(/\u2212/g, "-").replace(/\s+/g, " ")]
      .filter((c) => {
        try {
          this.regular.encodeText(c);
          return true;
        } catch {
          return false;
        }
      })
      .join("");
  }

  fit(text: string, font: PDFFont, size: number, width: number) {
    let t = this.clean(text);
    if (font.widthOfTextAtSize(t, size) <= width) return t;
    while (t && font.widthOfTextAtSize(`${t}…`, size) > width) t = t.slice(0, -1);
    return `${t.trimEnd()}…`;
  }

  text(text: string, x: number, { size = 10, bold = false, color = INK, right = false, width = WIDTH }: { size?: number; bold?: boolean; color?: RGB; right?: boolean; width?: number } = {}) {
    const font = bold ? this.bold : this.regular;
    const t = this.fit(text, font, size, width);
    this.page.drawText(t, { x: right ? x + width - font.widthOfTextAtSize(t, size) : x, y: this.y, size, font, color });
  }

  title(text: string) {
    // Não deixa um título sozinho no fim da página
    this.room(80);
    this.y -= 26;
    this.text(text, MARGIN, { size: 12, bold: true, color: SAGE });
    this.y -= 10;
  }

  table(columns: Column[], rows: Row[]) {
    const header = () => {
      this.page.drawRectangle({ x: MARGIN, y: this.y - 16, width: WIDTH, height: 18, color: FILL });
      this.y -= 10.5;
      this.line(columns, columns.map((c) => c.title), { size: 8, color: SOFT });
      this.y -= 7;
    };
    header();
    for (const row of rows) {
      if (this.y - 17 < MARGIN + 18) {
        this.addPage();
        header();
      }
      this.y -= 11.5;
      this.line(columns, row.cells, { size: 9, bold: row.bold, color: row.tone });
      this.y -= 5;
      this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: MARGIN + WIDTH, y: this.y }, thickness: 0.5, color: LINE });
    }
  }

  private line(columns: Column[], cells: string[], style: { size: number; bold?: boolean; color?: RGB }) {
    let x = MARGIN;
    columns.forEach((c, i) => {
      this.text(cells[i] ?? "", x + 6, { ...style, right: c.right, width: c.width - 12 });
      x += c.width;
    });
  }
}

function groupBy(rows: Transaction[], key: (t: Transaction) => string) {
  const map = new Map<string, Transaction[]>();
  for (const t of rows) map.set(key(t), [...(map.get(key(t)) ?? []), t]);
  return [...map.entries()].sort((a, b) => sum(b[1], netAmount) - sum(a[1], netAmount));
}

/** Juntas as vendas de mesma forma, sem separar por bandeira e parcelas */
function methodOf(t: Transaction) {
  if (!t.payment_method) return "Sem forma informada";
  if (t.payment_method === "credito") return t.payment_detail?.via === "link" ? "Link de pagamento" : "Crédito";
  if (t.payment_method === "debito") return "Débito";
  if (t.payment_method === "pix" && !t.payment_detail?.via) return "Pix direto";
  return paymentLabel(t.payment_method, t.payment_detail);
}

const minus = (value: number) => (value > 0 ? brl(-value) : brl(0));

export async function buildReport({ view, period, transactions, due, projected }: ReportData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const doc = new Doc(pdf, await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold));
  const now = new Date();
  const name = view === "mes" ? cap(fmt(period, "MMMM 'de' yyyy")) : String(getYear(period));
  pdf.setTitle(`TSpa - Relatório financeiro - ${name}`);

  const income = transactions.filter((t) => t.kind === "entrada");
  const expenses = transactions.filter((t) => t.kind === "despesa");
  const gross = sum(income, (t) => Number(t.amount));
  const fees = sum(income, feeAmount);
  const spent = sum(expenses, (t) => Number(t.amount));
  const unpaid = sum(expenses.filter((t) => !t.paid), (t) => Number(t.amount));
  const missing = income.filter(missingFee);

  // Cabeçalho
  let logo: PDFImage | null = null;
  try {
    logo = await pdf.embedPng(await (await fetch("/logo.png")).arrayBuffer());
  } catch {
    // Sem o logo o relatório sai igual
  }
  if (logo) {
    const height = 40;
    const width = (logo.width / logo.height) * height;
    doc.page.drawImage(logo, { x: MARGIN + WIDTH - width, y: doc.y - height + 8, width, height });
  }
  doc.y -= 14;
  doc.text("Relatório financeiro", MARGIN, { size: 20, bold: true, width: WIDTH - 110 });
  doc.y -= 17;
  doc.text(name, MARGIN, { size: 12, color: SAGE });
  doc.y -= 14;
  doc.text(`Gerado em ${fmt(now, "dd/MM/yyyy 'às' HH:mm")}. Mostra o que estava lançado nesse momento.`, MARGIN, { size: 9, color: SOFT });

  doc.title("Resumo");
  const result = gross - fees - spent;
  const two: Column[] = [{ title: "", width: WIDTH - 140 }, { title: "Valor", width: 140, right: true }];
  doc.table(two, [
    { cells: ["Pagamentos recebidos", brl(gross)] },
    { cells: ["Taxas do cartão (maquininha e link)", minus(fees)] },
    { cells: ["Recebido, sem as taxas", brl(gross - fees)], bold: true },
    { cells: [`Despesas${unpaid > 0 ? ` (${brl(unpaid)} ainda a pagar)` : ""}`, minus(spent)] },
    { cells: ["Resultado", brl(result)], bold: true, tone: result >= 0 ? SAGE : RED },
    ...(due > 0 ? [{ cells: ["A receber dos atendimentos (fora do resultado)", brl(due)] }] : []),
    ...(projected > 0 ? [{ cells: ["Despesas fixas previstas, ainda não lançadas (fora do resultado)", brl(projected)] }] : []),
  ]);
  if (missing.length) {
    doc.y -= 14;
    doc.text(
      `${missing.length === 1 ? "1 pagamento no cartão está" : `${missing.length} pagamentos no cartão estão`} sem a taxa descontada (${brl(sum(missing, (t) => Number(t.amount)))}): falta a bandeira ou as parcelas.`,
      MARGIN,
      { size: 9, color: RED },
    );
  }

  if (view === "ano") {
    doc.title("Mês a mês");
    const w = (WIDTH - 90) / 4;
    doc.table(
      [{ title: "Mês", width: 90 }, ...["Recebido", "Taxas", "Despesas", "Resultado"].map((title) => ({ title, width: w, right: true }))],
      // Só os meses com algum lançamento
      Array.from({ length: 12 }, (_, i) => i).flatMap((i) => {
        const prefix = `${getYear(period)}-${String(i + 1).padStart(2, "0")}`;
        const rows = transactions.filter((t) => t.date.startsWith(prefix));
        if (!rows.length) return [];
        const entrou = rows.filter((t) => t.kind === "entrada");
        const saiu = sum(rows.filter((t) => t.kind === "despesa"), (t) => Number(t.amount));
        const left = sum(entrou, netAmount) - saiu;
        return [{
          cells: [cap(fmt(new Date(getYear(period), i, 1), "MMMM")), brl(sum(entrou, (t) => Number(t.amount))), minus(sum(entrou, feeAmount)), minus(saiu), brl(left)],
          tone: left < 0 ? RED : undefined,
        }];
      }),
    );
  }

  const w = (WIDTH - 190) / 3;
  if (income.length) {
    doc.title("Entradas por forma de pagamento");
    doc.table(
      [{ title: "Forma", width: 190 }, ...["Recebido", "Taxas", "Sem as taxas"].map((title) => ({ title, width: w, right: true }))],
      groupBy(income, methodOf).map(([label, rows]) => ({
        cells: [`${label} (${rows.length})`, brl(sum(rows, (t) => Number(t.amount))), minus(sum(rows, feeAmount)), brl(sum(rows, netAmount))],
      })),
    );
  }
  if (expenses.length) {
    doc.title("Despesas por categoria");
    doc.table(two.map((c, i) => (i ? c : { ...c, title: "Categoria" })), groupBy(expenses, (t) => t.category).map(([label, rows]) => ({ cells: [label, brl(sum(rows, (t) => Number(t.amount)))] })));
  }

  // Lançamento por lançamento só no mês: no ano seriam páginas demais
  if (view === "mes") {
    const byDate = (a: Transaction, b: Transaction) => a.date.localeCompare(b.date);
    if (income.length) {
      doc.title("Entradas");
      doc.table(
        [
          { title: "Dia", width: 38 },
          { title: "Descrição", width: WIDTH - 38 - 106 - 3 * 62 },
          { title: "Forma", width: 106 },
          { title: "Recebido", width: 62, right: true },
          { title: "Taxa", width: 62, right: true },
          { title: "Sem a taxa", width: 62, right: true },
        ],
        [...income].sort(byDate).map((t) => ({
          cells: [
            fmt(t.date, "dd/MM"),
            t.description || t.category,
            t.payment_method ? paymentLabel(t.payment_method, t.payment_detail) : "-",
            brl(t.amount),
            missingFee(t) ? "falta" : feeAmount(t) > 0 ? minus(feeAmount(t)) : "-",
            brl(netAmount(t)),
          ],
        })),
      );
    }
    if (expenses.length) {
      doc.title("Despesas");
      doc.table(
        [
          { title: "Dia", width: 38 },
          { title: "Descrição", width: WIDTH - 38 - 120 - 80 - 80 },
          { title: "Categoria", width: 120 },
          { title: "Situação", width: 80 },
          { title: "Valor", width: 80, right: true },
        ],
        [...expenses].sort(byDate).map((t) => ({ cells: [fmt(t.date, "dd/MM"), t.description || t.category, t.category, t.paid ? "Paga" : "A pagar", brl(t.amount)] })),
      );
    }
  }

  const pages = pdf.getPages();
  pages.forEach((page, i) => {
    const text = doc.clean(`TSpa · ${name} · página ${i + 1} de ${pages.length}`);
    page.drawText(text, { x: MARGIN, y: 26, size: 8, font: doc.regular, color: SOFT });
  });
  return pdf.save();
}

/** No celular abre o menu de compartilhar (WhatsApp, Arquivos…); no computador baixa */
export async function shareReport(data: ReportData) {
  const bytes = await buildReport(data);
  const filename = `tspa-financeiro-${fmt(data.period, data.view === "mes" ? "yyyy-MM" : "yyyy")}.pdf`;
  const file = new File([bytes as BlobPart], filename, { type: "application/pdf" });
  if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return;
    } catch (err) {
      // Fechou o menu: não é erro. Se o celular recusou o menu, baixa
      if ((err as DOMException).name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
