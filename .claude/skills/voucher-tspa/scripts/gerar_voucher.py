#!/usr/bin/env python3
"""Gera o voucher presente do TSpa para um serviço: HTML, PNG (digital) e PDF de impressão.

Uso:
  python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py <servico-id> [opções]
  python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py --listar
  python3 .claude/skills/voucher-tspa/scripts/gerar_voucher.py --todos

Opções (todas sobrescrevem o padrão de servicos.json):
  --nome "Head Spa Imersão"      nome do serviço na faixa
  --para "PARA UM"               linha acima da faixa (PARA UM / PARA UMA)
  --foto head-spa-ritual/01-....jpg   caminho relativo a attached_assets/services, ou absoluto
  --enquadramento xMidYMid       xMinYMid | xMidYMid | xMaxYMid
  --texto "..."                  texto do meio
  --frase "..."                  frase em itálico (padrão: Seu corpo também merece descanso.)
  --validade-dias 30
  --saida marketing/voucher       pasta de saída (relativa à raiz do repositório)
  --sem-pdf / --sem-png
"""
import argparse
import html
import json
import os
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
ROOT = SKILL.parent.parent.parent  # raiz do repositório
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FRASE_PADRAO = "Seu corpo também merece descanso."


def carregar_catalogo():
    dados = json.loads((SKILL / "servicos.json").read_text(encoding="utf-8"))
    dados.pop("_sobre", None)
    return dados


def chrome(*args):
    if not Path(CHROME).exists():
        sys.exit("Google Chrome não encontrado em " + CHROME)
    subprocess.run(
        [CHROME, "--headless=new", "--disable-gpu", "--allow-file-access-from-files",
         "--virtual-time-budget=10000", *args],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def gerar(servico_id, cfg, saida: Path, png=True, pdf=True):
    saida.mkdir(parents=True, exist_ok=True)
    rel_root = os.path.relpath(ROOT, saida)

    foto = Path(cfg["foto"])
    if not foto.is_absolute():
        foto = ROOT / "attached_assets" / "services" / foto
    if not foto.exists():
        sys.exit(f"Foto não encontrada: {foto}")

    dias = int(cfg.get("validade_dias", 30))
    valores = {
        "ROOT": rel_root,
        "FOTO": os.path.relpath(foto, saida),
        "ENQUADRAMENTO": cfg.get("enquadramento", "xMidYMid"),
        "PARA": html.escape(cfg.get("para", "PARA UMA").upper()),
        "SERVICO": html.escape(cfg["nome"]),
        "SERVICO_CAIXA": html.escape(cfg["nome"].upper()),
        "TEXTO": html.escape(cfg["texto"]),
        "FRASE": html.escape(cfg.get("frase") or FRASE_PADRAO),
        "VALIDADE": f"{dias} dias",
    }
    doc = (SKILL / "template.html").read_text(encoding="utf-8")
    for chave, valor in valores.items():
        doc = doc.replace("{{" + chave + "}}", valor)
    if "{{" in doc:
        sys.exit("Template com marcador sem valor")

    base = saida / f"voucher-{servico_id}"
    arq_html = base.with_suffix(".html")
    arq_html.write_text(doc, encoding="utf-8")
    url = arq_html.resolve().as_uri()

    feitos = [arq_html]
    if png:
        arq_png = base.with_suffix(".png")
        chrome("--hide-scrollbars", "--window-size=1536,1024", "--force-device-scale-factor=2",
               f"--screenshot={arq_png}", url)
        feitos.append(arq_png)
    if pdf:
        arq_pdf = Path(f"{base}-impressao.pdf")
        chrome("--no-pdf-header-footer", f"--print-to-pdf={arq_pdf}", url)
        feitos.append(arq_pdf)
    return feitos


def main():
    p = argparse.ArgumentParser(description="Gera vouchers presente do TSpa")
    p.add_argument("servico", nargs="?")
    p.add_argument("--listar", action="store_true")
    p.add_argument("--todos", action="store_true")
    p.add_argument("--nome")
    p.add_argument("--para")
    p.add_argument("--foto")
    p.add_argument("--enquadramento", choices=["xMinYMid", "xMidYMid", "xMaxYMid"])
    p.add_argument("--texto")
    p.add_argument("--frase")
    p.add_argument("--validade-dias", type=int)
    p.add_argument("--saida", default="marketing/voucher")
    p.add_argument("--sem-pdf", action="store_true")
    p.add_argument("--sem-png", action="store_true")
    a = p.parse_args()

    catalogo = carregar_catalogo()
    if a.listar:
        for sid, c in catalogo.items():
            print(f"{sid:24} {c['nome']}")
        return

    ids = list(catalogo) if a.todos else [a.servico]
    if not ids or ids == [None]:
        p.error("informe o id do serviço, --todos ou --listar")

    for sid in ids:
        cfg = dict(catalogo.get(sid, {}))
        if not cfg and not (a.nome and a.foto and a.texto):
            sys.exit(f"Serviço '{sid}' não está em servicos.json. Para um novo, passe --nome, --foto e --texto.")
        for campo, valor in [("nome", a.nome), ("para", a.para), ("foto", a.foto),
                             ("enquadramento", a.enquadramento), ("texto", a.texto),
                             ("frase", a.frase), ("validade_dias", a.validade_dias)]:
            if valor is not None:
                cfg[campo] = valor
        for arq in gerar(sid, cfg, ROOT / a.saida, png=not a.sem_png, pdf=not a.sem_pdf):
            print(arq.relative_to(ROOT) if arq.is_relative_to(ROOT) else arq)


if __name__ == "__main__":
    main()
