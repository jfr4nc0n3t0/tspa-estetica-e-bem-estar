import { ArrowUpRight, Clock } from "lucide-react";
import { brl, experiences, type Experience } from "@/data/services";
import { agendarUrl } from "@/lib/contact";
import MobileRail from "./MobileRail";
import PhotoCarousel from "./PhotoCarousel";
import Reveal from "./Reveal";
import SectionTitle from "./SectionTitle";

export default function RitualsSection() {
  const [signature, ...others] = [...experiences].reverse();

  return (
    <section id="experiencias" className="scroll-mt-16 bg-forest py-24 text-white md:py-32" data-testid="section-experiencias">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <Reveal>
          <SectionTitle
            tone="dark"
            eyebrow="Experiências TSpa"
            title="Um tempo para você."
            description="Mais do que combinar serviços: momentos pensados para você aproveitar o cuidado por completo."
          />
        </Reveal>

        {/* Ritual de destaque, grande (no celular ele entra primeiro nos cartões abaixo) */}
        <Reveal className="mt-16 hidden sm:block">
          <article className="grid overflow-hidden rounded-[1.5rem] bg-white/[0.04] ring-1 ring-white/10 lg:grid-cols-2">
            <PhotoCarousel
              images={signature.images}
              label={signature.name}
              className="aspect-[4/3] lg:aspect-auto lg:min-h-[28rem]"
            >
              <DurationChip experience={signature} />
            </PhotoCarousel>
            <div className="flex flex-col justify-center p-8 md:p-12">
              <span className="self-start rounded-full border border-sand/50 px-3 py-1 text-[0.7rem] uppercase tracking-[0.22em] text-sand">
                Experiência mais completa
              </span>
              <h3 className="mt-5 font-serif text-4xl md:text-5xl">{signature.name}</h3>
              <p className="mt-3 text-sm uppercase tracking-[0.16em] text-white/60">{signature.combination}</p>
              <p className="mt-6 text-lg leading-relaxed text-white/80">{signature.phrase}</p>
              <p className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-serif text-4xl">{brl(signature.price)}</span>
                <Savings experience={signature} />
              </p>
              <a
                href={agendarUrl(signature.name)}
                className="mt-8 inline-flex items-center gap-2 self-start rounded-full bg-nude px-6 py-3 text-sm font-medium text-forest transition hover:bg-white"
              >
                Reservar o {signature.name}
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
          </article>
        </Reveal>

        <MobileRail
          className="mt-12 sm:mt-8"
          grid="sm:grid-cols-2 sm:gap-8 lg:grid-cols-4"
          dark
          items={[
            {
              key: signature.id,
              first: true,
              className: "sm:hidden",
              node: <ExperienceCard experience={signature} highlight />,
            },
            ...others.map((experience, index) => ({
              key: experience.id,
              node: (
                <Reveal delay={index * 100} className="h-full">
                  <ExperienceCard experience={experience} />
                </Reveal>
              ),
            })),
          ]}
        />
      </div>
    </section>
  );
}

/**
 * Cartão de experiência. No celular segue a bio: cartão em pé com foto alta e texto numa faixa;
 * a partir do tablet, cartão aberto em colunas.
 */
function ExperienceCard({ experience, highlight = false }: { experience: Experience; highlight?: boolean }) {
  return (
    <article
      className="flex h-full flex-col overflow-hidden rounded-[1.4rem] bg-white/[0.06] ring-1 ring-white/10 sm:overflow-visible sm:rounded-none sm:bg-transparent sm:ring-0"
      data-testid={`card-experience-${experience.id}`}
    >
      <PhotoCarousel images={experience.images} label={experience.name} className="aspect-[5/4.6] sm:aspect-[4/5] sm:rounded-[1.25rem]">
        <DurationChip experience={experience} />
      </PhotoCarousel>
      <div className="flex flex-1 flex-col px-4 pb-5 pt-4 sm:px-0 sm:pb-0 sm:pt-5">
        {highlight && (
          <span className="mb-2.5 self-start rounded-full border border-sand/50 px-2.5 py-0.5 text-[0.62rem] uppercase tracking-[0.2em] text-sand">
            Experiência mais completa
          </span>
        )}
        <h3 className="font-serif text-2xl">{experience.name}</h3>
        <p className="mt-1 text-xs uppercase tracking-[0.14em] text-sand/90">{experience.combination}</p>
        <Savings experience={experience} className="mt-2" />
        <p className="mt-3 text-sm leading-relaxed text-white/70">{experience.phrase}</p>
        <a
          href={agendarUrl(experience.name)}
          className="mt-auto inline-flex items-center gap-1.5 self-start border-b border-sand/40 pb-1 pt-5 text-sm font-medium text-sand transition hover:border-sand"
        >
          Reservar
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    </article>
  );
}

function DurationChip({ experience }: { experience: Experience }) {
  return (
    <span className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full bg-background/90 px-3 py-1 text-xs font-medium text-foreground backdrop-blur">
      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">Duração: </span>
      {experience.duration}
      <span aria-hidden="true">·</span>
      <strong className="font-semibold">{brl(experience.price)}</strong>
    </span>
  );
}

/** "De R$ 300 · economize R$ 30": só nos rituais que saem mais em conta do que os cuidados separados */
function Savings({ experience, className = "" }: { experience: Experience; className?: string }) {
  if (!experience.separatePrice) return null;
  return (
    <span className={`block text-sm text-sand ${className}`}>
      <s className="text-white/45">{brl(experience.separatePrice)}</s>
      <span className="sr-only"> separados</span> · economize {brl(experience.separatePrice - experience.price)}
    </span>
  );
}
