// Telefone brasileiro: máscara "(83) 99999-0000" e validação (usado no site e no servidor).

/** Só os números: tira o +55 do país e o 0 da frente (máximo 11 números: DDD + celular) */
export function brPhoneDigits(value: string) {
  let d = value.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2).replace(/^0+/, "");
  return d.slice(0, 11);
}

/** Máscara enquanto digita: "(83) 99999-0000" */
export function formatBrPhone(value: string) {
  const d = brPhoneDigits(value);
  if (!d) return "";
  if (d.length <= 2) return `(${d}`;
  const ddd = d.slice(0, 2);
  const rest = d.slice(2);
  if (rest.length <= 5) return `(${ddd}) ${rest}`;
  return `(${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`;
}

/**
 * Para o onChange do campo: aplica a máscara e, se a pessoa apagou só um
 * símbolo da máscara (parêntese, espaço, traço), apaga o número antes dele.
 */
export function maskBrPhoneInput(next: string, prev: string) {
  let d = brPhoneDigits(next);
  if (next.length < prev.length && d === brPhoneDigits(prev)) d = d.slice(0, -1);
  return formatBrPhone(d);
}

/** Celular brasileiro (é pelo WhatsApp): DDD (11 a 99) + 9 + 8 números */
export function isValidBrPhone(value: string) {
  const d = brPhoneDigits(value);
  return /^[1-9][1-9]9\d{8}$/.test(d);
}
