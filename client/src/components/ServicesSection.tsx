import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Clock } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  brl,
  facialServices,
  feetRitual,
  firstVisitPhoto,
  headSpaServices,
  massageServices,
  type Session,
} from "@/data/services";
import { agendarUrl } from "@/lib/contact";
import PhotoCarousel from "./PhotoCarousel";
import Reveal from "./Reveal";
import SectionTitle from "./SectionTitle";

const categories = [
  {
    id: "head-spa",
    label: "Head Spa",
    intro: "Nossa assinatura. Cuidados no couro cabeludo e movimentos lentos — escolha o ritmo da sua pausa.",
    sessions: headSpaServices,
  },
  {
    id: "massagens",
    label: "Massagens",
    intro: "Técnicas manuais para aliviar tensões e devolver leveza ao corpo.",
    sessions: massageServices,
  },
  {
    id: "faciais",
    label: "Faciais",
    intro: "Pele cuidada, tempo desacelerado.",
    sessions: facialServices,
  },
  {
    id: "ritual-dos-pes",
    label: "Ritual dos Pés",
    intro: "O descanso também pode começar pelos pés.",
    sessions: feetRitual,
  },
];

/**
 * Cartão do serviço. No celular segue a bio (bio.tspa.com.br): cartão em pé, foto alta e
 * nome/frase numa faixa escura. A partir do tablet volta ao cartão aberto, em colunas.
 */
function SessionCard({ session }: { session: Session }) {
  return (
    <article
      className="flex h-full flex-col overflow-hidden rounded-[1.4rem] bg-forest text-white shadow-[0_10px_28px_-12px_rgba(60,50,30,0.45)] sm:overflow-visible sm:rounded-none sm:bg-transparent sm:text-foreground sm:shadow-none"
      data-testid={`card-service-${session.id}`}
    >
      <PhotoCarousel
        images={session.images}
        label={session.name}
        className="aspect-[5/4.6] sm:aspect-[4/4.4] sm:rounded-[1.25rem]"
      >
        <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-lg bg-background/95 px-2.5 py-1 text-xs font-medium text-foreground backdrop-blur sm:left-4 sm:top-4 sm:rounded-full sm:px-3">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {session.duration}
          <span aria-hidden="true">·</span>
          <strong className="font-semibold">{brl(session.price)}</strong>
        </span>
        {session.isNew ? (
          <span className="absolute right-3 top-3 rounded-full bg-primary px-3 py-1 text-[0.65rem] font-medium uppercase tracking-[0.16em] text-primary-foreground sm:right-4 sm:top-4">
            Novidade
          </span>
        ) : (
          <a
            href={agendarUrl(session.name)}
            aria-label={`Agendar ${session.name}`}
            className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-[10px] bg-background/95 text-forest sm:hidden"
          >
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        )}
      </PhotoCarousel>

      <div className="flex flex-1 flex-col px-4 pb-5 pt-4 sm:px-0 sm:pb-0 sm:pt-6">
        <p className="text-[0.65rem] font-medium uppercase tracking-[0.22em] text-sand sm:text-[0.7rem] sm:text-taupe">{session.characteristic}</p>
        <h3 className="mt-1.5 font-serif text-[1.6rem] leading-tight sm:mt-2 sm:text-[1.75rem] sm:text-foreground">{session.name}</h3>
        <p className="mt-2 text-[0.9rem] leading-relaxed text-sand sm:mt-3 sm:text-[0.95rem] sm:text-muted-foreground">{session.phrase}</p>
        {session.addOnPrice && (
          <p className="mt-3 text-sm font-medium text-white sm:text-primary">+ {brl(session.addOnPrice)} junto de outro cuidado</p>
        )}
        <a
          href={agendarUrl(session.name)}
          className="mt-auto inline-flex items-center gap-1.5 self-start border-b border-white/35 pb-1 pt-4 text-sm font-medium text-white transition hover:border-white sm:border-primary/30 sm:pt-5 sm:text-primary sm:hover:border-primary"
        >
          Agendar este cuidado
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    </article>
  );
}

/**
 * Serviços de uma aba. No celular: cartões lado a lado, passando com o dedo, e pontinhos
 * mostrando em qual está. A partir do tablet: grade em colunas.
 */
function SessionRail({ sessions }: { sessions: Session[] }) {
  const rail = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const many = sessions.length > 1;

  useEffect(() => {
    const el = rail.current;
    if (!el || !many) return;
    const onScroll = () => {
      const cards = Array.from(el.children) as HTMLElement[];
      const step = cards[1].offsetLeft - cards[0].offsetLeft || 1;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
      setActive(atEnd ? cards.length - 1 : Math.round(el.scrollLeft / step));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [many]);

  const grid =
    sessions.length === 1
      ? "sm:mx-auto sm:max-w-sm"
      : sessions.length === 2
        ? "sm:mx-auto sm:max-w-4xl sm:grid-cols-2"
        : "sm:grid-cols-2 lg:grid-cols-3";

  return (
    <div className="mt-10 sm:mt-12">
      <div
        ref={rail}
        className={`no-scrollbar -mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-5 px-5 pb-2 sm:mx-0 sm:grid sm:gap-x-8 sm:gap-y-14 sm:overflow-visible sm:px-0 sm:pb-0 ${grid}`}
      >
        {sessions.map((session) => (
          <div key={session.id} className={`shrink-0 snap-start sm:shrink ${many ? "basis-[82%]" : "basis-full"}`}>
            <SessionCard session={session} />
          </div>
        ))}
      </div>
      {many && (
        <div className="mt-4 flex justify-center gap-1.5 sm:hidden" aria-hidden="true">
          {sessions.map((session, index) => (
            <i
              key={session.id}
              className={`h-1.5 rounded-full transition-all ${index === active ? "w-5 bg-primary" : "w-1.5 bg-sand"}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function ServicesSection() {
  return (
    <section id="servicos" className="scroll-mt-16 bg-nude py-24 md:py-32" data-testid="section-servicos">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <Reveal>
          <SectionTitle
            eyebrow="Menu de cuidados"
            title="Seu tempo, vivido com presença."
            description="Escolha um cuidado para desacelerar e transformar alguns minutos do dia em uma experiência de bem-estar."
          />
        </Reveal>

        <Reveal className="mt-10">
          <FirstVisitInvite />
        </Reveal>

        <Tabs defaultValue="head-spa" className="mt-12">
          <div className="no-scrollbar -mx-5 overflow-x-auto px-5 md:mx-0 md:px-0">
            <TabsList className="mx-auto flex h-auto w-max gap-1 rounded-full border border-border bg-background/70 p-1.5 backdrop-blur">
              {categories.map((category) => (
                <TabsTrigger
                  key={category.id}
                  value={category.id}
                  className="rounded-full px-5 py-2.5 text-sm font-medium text-muted-foreground data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none"
                  data-testid={`tab-${category.id}`}
                >
                  {category.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {categories.map((category) => (
            <TabsContent
              key={category.id}
              value={category.id}
              // Keep every tab in the HTML so search engines index all services; inactive tabs are just hidden.
              forceMount
              className="mt-10 data-[state=inactive]:hidden data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=active]:duration-500"
            >
              <p className="mx-auto max-w-xl text-center font-serif text-xl italic text-foreground/80 md:text-2xl">
                {category.intro}
              </p>
              <SessionRail sessions={category.sessions} />
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </section>
  );
}

/** Convite para quem nunca veio: uma escolha clara para a primeira visita */
function FirstVisitInvite() {
  const essencial = headSpaServices[0];
  return (
    <a
      href={agendarUrl(essencial.name)}
      id="convite-primeira-visita"
      className="group mx-auto flex max-w-3xl flex-col items-center gap-4 rounded-[1.5rem] border border-border bg-card px-6 py-5 text-center transition hover:border-primary/40 sm:flex-row sm:text-left"
      data-testid="link-primeira-visita"
    >
      <img
        src={firstVisitPhoto}
        alt=""
        loading="lazy"
        className="h-20 w-20 shrink-0 rounded-2xl object-cover"
      />
      <span className="flex-1">
        <span className="block text-[0.7rem] font-medium uppercase tracking-[0.22em] text-taupe">Primeira vez no TSpa?</span>
        <span className="mt-1 block font-serif text-2xl leading-tight text-foreground md:text-[1.75rem]">Comece pelo {essencial.name}</span>
        <span className="mt-1 block text-sm text-muted-foreground">
          {essencial.duration.replace(" min", " minutos")}, por <strong className="font-semibold text-foreground">{brl(essencial.price)}</strong>, para conhecer o ritual que mais encanta quem chega.
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition group-hover:bg-primary/90">
        Quero conhecer
        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </span>
    </a>
  );
}
