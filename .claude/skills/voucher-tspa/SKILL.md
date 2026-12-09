---
name: voucher-tspa
description: Gera o voucher presente (vale-presente) do TSpa para um serviço, na identidade da marca, em PNG para enviar no digital e PDF de impressão 15×10 cm com sangria. Use quando pedirem voucher, vale-presente ou cartão-presente de um serviço, ritual ou Head Spa do TSpa, ou para mudar foto, texto ou validade de um voucher.
---

# Voucher presente TSpa

Arte de 15×10 cm (1536×1024 px na tela): logo TSpa, "VOUCHER presente", faixa sálvia com o
serviço, texto de apoio, frase da marca em itálico, rodapé com validade, endereço e Instagram,
e à direita uma foto real do TSpa recortada em curva. Fundo areia suave (#C9C1B4).

## Arquivos

- `template.html`: a arte, com marcadores `{{...}}`. Cores e fontes vêm de `design/tokens.css`.
- `servicos.json`: padrões por serviço (nome, "PARA UM/UMA", foto, enquadramento, texto).
- `scripts/gerar_voucher.py`: preenche o template e renderiza com o Google Chrome headless.

## Como gerar

Na raiz do repositório:

```bash
python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py --listar
python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py head-spa-imersao
python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py --todos
```

Saída em `marketing/voucher/`:
- `voucher-<id>.png`: 3072×2048, para WhatsApp/Instagram.
- `voucher-<id>-impressao.pdf`: 15,6×10,6 cm (15×10 cm + 3 mm de sangria), uma página, texto em vetor.
- `voucher-<id>.html`: fonte editável.

Ajustes pontuais sem mexer no catálogo: `--foto`, `--enquadramento`, `--texto`, `--frase`,
`--nome`, `--para`, `--validade-dias` (padrão 30), `--saida`. Serviço novo que não está no
catálogo: passe `--nome`, `--foto` e `--texto` com um id novo.

## Passo a passo

1. Descubra o serviço. Se não estiver em `servicos.json`, confira nome e descrição em
   `client/src/data/services.ts` e adicione uma entrada (a fonte da verdade é esse arquivo).
2. Foto: sempre foto real do TSpa, de `attached_assets/services/<servico>/`. Prefira rosto
   relaxado e elementos marcantes (arco de água dourado, máscara de jade). Prefira fotos
   verticais (720×792): as de `massagem-relaxante/` são horizontais (1206×678) e ficam
   ampliadas e sem nitidez no recorte vertical. Para ver as opções,
   faça miniaturas com `sips -Z 400 <foto> --out <scratchpad>/x.jpg` e leia-as.
3. Rode o script. Depois **olhe o PNG** (reduza com `sips -Z 1536` e leia): o rosto ou o
   elemento principal precisa aparecer no recorte curvo. Se ficar cortado, troque
   `--enquadramento` (xMinYMid mostra a esquerda da foto, xMaxYMid a direita) ou a foto.
4. Se o ajuste for definitivo, grave-o em `servicos.json`.
5. Envie o PNG e o PDF à usuária/usuário com SendUserFile.

## Regras da marca

- Paleta e fontes só de `design/tokens.css`: sálvia #67664A, sálvia profundo #46452F, grafite
  #464543, taupe #604A2B, areia #C9C1B4, nude #E4DFD9. Sem dourado como cor de layout.
- Títulos em Cormorant Garamond (substituta da Golden), textos em Satoshi.
- Voz: acolhedora e calma ("Desacelere.", "Respire.", "Seu corpo também merece descanso.",
  "Um tempo para você.", "Da correria para a calma"). Texto do meio com no máximo ~3 linhas.
- Não invente regras comerciais (preço, condições de uso) no voucher sem a pessoa pedir.
- Dados fixos do rodapé: R. Mírian Barreto Rabelo, 135 · Jardim Oceania · João Pessoa - PB;
  Instagram @tspa.jp. Se mudarem, edite `template.html`.

## Impressão

- Tamanho final 15×10 cm, sangria de 3 mm; textos e logo ficam a mais de 6 mm do corte.
- O PDF sai em RGB; a gráfica converte para CMYK (pedir prova de cor do tom areia).
- As fotos de serviço têm 720 px de largura (~200 dpi nesse tamanho): bom em 15×10, fraco maior.
- Sugestão de papel: couché fosco ou supremo 300 g+, laminação fosca (soft touch).
