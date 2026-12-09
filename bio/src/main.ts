import "./style.css";
import { AGENDAR, AGENDAR_MSG, GROUPS, INSTAGRAM, LINKS, MAPS, whatsapp, type Group } from "./links";

const icon = {
  whatsapp: '<path d="M3.5 20.5l1.3-4A8.5 8.5 0 1 1 8 19.6z"/><path d="M9 9.5c.3 2.2 2.3 4.4 5 5l1.2-1.2 2 .9-.4 1.6c-3.8.4-8.4-3.4-8.6-7.6l1.6-.5 1 2z"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  instagram: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="3.8"/><circle cx="17.2" cy="6.8" r=".6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
};
const svg = (paths: string) => `<svg viewBox="0 0 24 24" class="i" aria-hidden="true">${paths}</svg>`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// Botões e rodapé
const agendar = $<HTMLAnchorElement>("agendar");
agendar.href = AGENDAR;
agendar.insertAdjacentHTML("afterbegin", svg(icon.calendar));
const local = $<HTMLAnchorElement>("local");
local.href = MAPS;
local.insertAdjacentHTML("afterbegin", svg(icon.pin));
$<HTMLAnchorElement>("instagram").href = INSTAGRAM;
$("instagram").innerHTML = svg(icon.instagram);
$<HTMLAnchorElement>("whatsapp").href = whatsapp(AGENDAR_MSG);
$("whatsapp").innerHTML = svg(icon.whatsapp);

// Filtro + cartões
const rail = $("rail");
const chips = $("chips");
const dots = $("dots");
let filter: Group | "Todos" = "Todos";

function render() {
  const list = filter === "Todos" ? LINKS : LINKS.filter((l) => l.group === filter);
  chips.innerHTML = (["Todos", ...GROUPS] as const)
    .map((g) => `<button type="button" role="tab" class="chip${g === filter ? " on" : ""}" aria-selected="${g === filter}" data-g="${g}">${g}</button>`)
    .join("");
  rail.innerHTML = list
    .map(
      (l) => `<a class="card" href="${l.href}" target="_blank" rel="noopener">
        <span class="photo" style="background-image:url('/img/${l.image}');background-position:${l.focus ?? "50% 50%"}">
          <span class="tag">${l.tag}</span><span class="go">${svg(icon.arrow)}</span>
        </span>
        <span class="body"><b>${l.title}</b><span>${l.text}</span></span>
      </a>`,
    )
    .join("");
  dots.innerHTML = list.length > 1 ? list.map((_, i) => `<i${i === 0 ? ' class="on"' : ""}></i>`).join("") : "";
  rail.scrollLeft = 0;
}

chips.addEventListener("click", (e) => {
  const g = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-g]")?.dataset.g as typeof filter | undefined;
  if (!g || g === filter) return;
  filter = g;
  render();
});

// Pontinhos acompanham o cartão visível
rail.addEventListener(
  "scroll",
  () => {
    const cards = [...rail.children] as HTMLElement[];
    if (!cards.length) return;
    const step = cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : 1;
    const atEnd = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 4;
    const index = atEnd ? cards.length - 1 : Math.round(rail.scrollLeft / step);
    [...dots.children].forEach((d, i) => d.classList.toggle("on", i === index));
  },
  { passive: true },
);

render();
