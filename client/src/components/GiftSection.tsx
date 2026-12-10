import { ArrowUpRight } from "lucide-react";
import { brl, giftCards } from "@/data/services";
import { whatsappUrl } from "@/lib/contact";
import { siteMessage } from "@/lib/messages";
import MobileRail from "./MobileRail";
import Reveal from "./Reveal";
import SectionTitle from "./SectionTitle";

const giftMessage = (price: number, item: string) =>
  siteMessage("site_vale_presente", { valor: brl(price), cuidado: item.split(" · ")[0] });

/** Vale-presente: qualquer cuidado vira presente; três sugestões prontas para quem não sabe o que escolher. */
export default function GiftSection() {
  return (
    <section id="vale-presente" className="scroll-mt-16 bg-nude py-24 md:py-28" data-testid="section-vale-presente">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <Reveal>
          <SectionTitle
            eyebrow="Vale-presente"
            title="Qualquer cuidado pode virar presente."
            description="Um serviço, um ritual, um pacote ou o valor que você quiser. Enviado em cartão digital com o nome de quem vai receber."
          />
        </Reveal>
        <Reveal className="mt-8 flex justify-center">
          <a
            href={whatsappUrl(siteMessage("site_vale_presente_livre"))}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-6 py-3 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
            data-testid="link-vale-livre"
          >
            Montar um presente
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </Reveal>
        <p className="mt-14 text-center text-[0.7rem] font-medium uppercase tracking-[0.22em] text-taupe">Sugestões para presentear</p>
        {/* No celular: cartões passando para o lado, o de destaque primeiro */}
        <MobileRail
          from="md"
          className="mx-auto mt-5 max-w-5xl"
          grid="md:grid-cols-3 md:gap-5"
          items={giftCards.map((gift, index) => {
            const featured = index === giftCards.length - 1;
            return {
              key: gift.id,
              first: featured,
              node: (
              <Reveal delay={index * 90} className="h-full">
                <a
                  href={whatsappUrl(giftMessage(gift.price, gift.item))}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`group flex h-full flex-col rounded-[1.25rem] border p-7 transition hover:-translate-y-1 ${
                    featured ? "border-forest bg-forest text-white" : "border-border bg-card hover:border-primary/40"
                  }`}
                  data-testid={`link-${gift.id}`}
                >
                  <span className={`text-[0.7rem] font-medium uppercase tracking-[0.22em] ${featured ? "text-sand" : "text-taupe"}`}>{gift.label}</span>
                  <span className={`mt-3 font-serif text-5xl ${featured ? "" : "text-primary"}`}>{brl(gift.price)}</span>
                  <span className={`mt-3 text-sm ${featured ? "text-white/70" : "text-muted-foreground"}`}>{gift.item}</span>
                  <span
                    className={`mt-auto inline-flex items-center gap-1.5 self-start border-b pb-1 pt-6 text-sm font-medium ${
                      featured ? "border-sand/40 text-sand" : "border-primary/30 text-primary"
                    }`}
                  >
                    Presentear
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </span>
                </a>
              </Reveal>
              ),
            };
          })}
        />
        <p className="mx-auto mt-8 max-w-xl text-center text-sm leading-relaxed text-muted-foreground">
          Pode ser usado por outra pessoa e vale por 30 dias a partir da data do presente (por exemplo, o dia do aniversário ou o Natal).
        </p>
      </div>
    </section>
  );
}
