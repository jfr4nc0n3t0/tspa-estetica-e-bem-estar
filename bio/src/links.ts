/**
 * Conteúdo da bio. Para trocar a ordem, incluir ou tirar um link, mexa só aqui.
 * - tag: etiqueta no canto da foto
 * - group: em qual filtro aparece (além de "Todos")
 * - image: arquivo em public/img
 * - href: para onde vai (links do site levam a seção certa)
 */
export const WHATSAPP = "5583988896935";
export const INSTAGRAM = "https://instagram.com/tspa.jp";
export const MAPS = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("TSpa, R. Mírian Barreto Rabelo, 135, Jardim Oceania, João Pessoa - PB");

/** Origem nos links do site (para saber quem veio pelo Instagram) */
const site = (hash: string) => `https://tspa.com.br/?utm_source=instagram&utm_medium=bio#${hash}`;
export const whatsapp = (text: string) => `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(text)}`;
/** Formulário de agendamento do site; a origem "instagram" fica registrada no pedido (lead) */
export const AGENDAR = "https://tspa.com.br/agendar?origem=instagram";
export const AGENDAR_MSG = "Olá! Vim pelo Instagram do TSpa e gostaria de agendar um momento.";

export type Group = "Cuidados" | "Presentes" | "Sobre";
export const GROUPS: Group[] = ["Cuidados", "Presentes", "Sobre"];

export type BioLink = { tag: string; title: string; text: string; group: Group; image: string; focus?: string; href: string };

export const LINKS: BioLink[] = [
  { tag: "Head Spa", title: "Head Spa", text: "Cuidado da cabeça ao pescoço, para simplesmente desligar.", group: "Cuidados", image: "head-spa.jpg", href: site("servicos") },
  { tag: "Corpo", title: "Massagens", text: "Relaxante, drenagem e liberação miofascial.", group: "Cuidados", image: "massagens.jpg", focus: "72% 50%", href: site("servicos") },
  { tag: "Pele", title: "Cuidados faciais", text: "Limpeza e hidratação para uma pele com viço.", group: "Cuidados", image: "facial.jpg", href: site("servicos") },
  { tag: "Rituais", title: "Rituais TSpa", text: "Experiências combinadas, da cabeça aos pés.", group: "Cuidados", image: "rituais.jpg", href: site("experiencias") },
  { tag: "Presente", title: "Vale-presente", text: "Um tempo de descanso para quem você ama.", group: "Presentes", image: "vale-presente.jpg", href: site("vale-presente") },
  { tag: "Pacotes", title: "Pacotes", text: "Cuidado contínuo, com valor especial.", group: "Presentes", image: "pacotes.jpg", focus: "50% 35%", href: site("pacotes") },
  { tag: "O TSpa", title: "Conheça o TSpa", text: "O espaço, os cuidados e quem cuida de você.", group: "Sobre", image: "espaco.jpg", href: site("sobre") },
];
