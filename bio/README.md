# bio.tspa.com.br

Página de links da bio do Instagram (estilo Linktree): frase da marca, **Agendar** (formulário do site, `/agendar?origem=instagram`),
**Localização** (Google Maps) e cartões com foto que levam para a parte certa do site.

- Conteúdo (links, textos, fotos, ordem): `src/links.ts`. Fotos em `public/img` (720 px de largura).
- Cores, fontes e formas: design system em `../design/tokens.css` (o mesmo para site, bio e painel).
- O pedido feito pelo Agendar chega no painel como lead com origem Instagram; o WhatsApp do rodapé diz que a pessoa veio pelo Instagram; links do site levam `utm_source=instagram`.

## Rodar localmente

```bash
npm install --prefix bio
npm run dev --prefix bio   # http://localhost:5175
```

## Publicar no Cloudflare Pages (uma vez)

1. Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → repositório do TSpa.
2. Nome do projeto: `tspa-bio`. Branch: `main`.
3. Build: **Framework preset** `None` · **Build command** `npm run build` · **Build output directory** `dist` ·
   **Root directory** `bio`.
4. Depois do primeiro deploy: projeto `tspa-bio` → **Custom domains** → **Set up a custom domain** →
   `bio.tspa.com.br`. Como o DNS do `tspa.com.br` já está no Cloudflare, ele cria o registro sozinho.
5. No Instagram, troque o link da bio para `https://bio.tspa.com.br`.

A cada push na `main`, o Cloudflare publica de novo.
