/**
 * Talões das pulseiras (impressora térmica de 58 mm do terminal): desenhados num canvas de 384
 * pontos a preto e branco e enviados à app Android (`window.RestoGestPrinter.printImage`), que os
 * imprime sem o ecrã de "Imprimir". No browser abre a impressão normal com a imagem.
 */
import { formatMoney } from '../../lib/format';

const W = 384; // 58 mm a 203 ppp
const PAD = 6;
const FONT = 'sans-serif';
/**
 * Fim do talão: a impressora do terminal recolhe o papel EM BRANCO que sai no fim (avançar com
 * linhas em branco fazia o talão entrar ainda mais). Por isso o espaço até ao corte vai dentro da
 * imagem e o talão acaba numa linha tracejada impressa: não sobra branco para recolher.
 * ponytail: 200 pontos (25 mm) calibrados no MIRAY; passar a definição por terminal se houver outros modelos.
 */
const TAIL_DOTS = 120;
const FEED_DOTS = 0;

type Line =
  { text: string; right?: string; size?: number; bold?: boolean; center?: boolean } | { sep: true };

type Printer = { printImage(base64Png: string, feedDots: number): string };
const bridge = () => (window as unknown as { RestoGestPrinter?: Printer }).RestoGestPrinter;
/** Há impressora do terminal (app Android): os talões saem sozinhos. */
export const canAutoPrint = () => !!bridge();

function loadImage(url: string) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Floyd–Steinberg: o logotipo (cores, cinzentos) fica legível a preto e branco. */
function dither(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const img = ctx.getImageData(x, y, w, h);
  const d = img.data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4 + 3]! / 255; // transparente = branco
    const lum = 0.299 * d[i * 4]! + 0.587 * d[i * 4 + 1]! + 0.114 * d[i * 4 + 2]!;
    g[i] = lum * a + 255 * (1 - a);
  }
  for (let py = 0; py < h; py++)
    for (let px = 0; px < w; px++) {
      const i = py * w + px;
      const v = g[i]! < 128 ? 0 : 255;
      const err = g[i]! - v;
      g[i] = v;
      if (px + 1 < w) g[i + 1]! += (err * 7) / 16;
      if (py + 1 < h) {
        if (px > 0) g[i + w - 1]! += (err * 3) / 16;
        g[i + w]! += (err * 5) / 16;
        if (px + 1 < w) g[i + w + 1]! += err / 16;
      }
    }
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g[i]!;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, x, y);
}

/** Parte o texto em linhas que cabem em `max` pontos. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number) {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && ctx.measureText(next).width > max) {
      out.push(cur);
      cur = word;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

async function render(lines: Line[], logoUrl: string | null) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = 3000;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, canvas.height);
  let y = PAD;

  const logo = logoUrl ? await loadImage(logoUrl) : null;
  if (logo) {
    const scale = Math.min(280 / logo.width, 110 / logo.height, 1);
    const w = Math.round(logo.width * scale);
    const h = Math.round(logo.height * scale);
    const x = Math.round((W - w) / 2);
    ctx.drawImage(logo, x, y, w, h);
    dither(ctx, x, y, w, h);
    y += h + 10;
  }

  ctx.fillStyle = '#000';
  ctx.textBaseline = 'top';
  for (const l of lines) {
    if ('sep' in l) {
      ctx.fillRect(PAD, y + 6, W - 2 * PAD, 2);
      y += 16;
      continue;
    }
    const size = l.size ?? 22;
    ctx.font = `${l.bold ? 'bold ' : ''}${size}px ${FONT}`;
    const rightW = l.right ? ctx.measureText(l.right).width + 12 : 0;
    const rows = wrap(ctx, l.text, W - 2 * PAD - rightW);
    rows.forEach((row, i) => {
      const x = l.center ? (W - ctx.measureText(row).width) / 2 : PAD;
      ctx.fillText(row, x, y);
      if (i === 0 && l.right) ctx.fillText(l.right, W - PAD - ctx.measureText(l.right).width, y);
      y += Math.round(size * 1.3);
    });
  }
  // espaço até à barra de corte + linha tracejada (marca onde rasgar)
  y += TAIL_DOTS;
  for (let x = PAD; x < W - PAD; x += 16) ctx.fillRect(x, y, 8, 3);
  y += 3;

  // recorta à altura usada e fixa o texto a preto puro (a térmica não tem cinzentos)
  const out = document.createElement('canvas');
  out.width = W;
  out.height = y;
  const octx = out.getContext('2d', { willReadFrequently: true })!;
  octx.drawImage(canvas, 0, 0);
  const img = octx.getImageData(0, 0, W, y);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = img.data[i]! < 160 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
  }
  octx.putImageData(img, 0, 0);
  return out;
}

async function print(lines: Line[], logoUrl: string | null) {
  const png = (await render(lines, logoUrl)).toDataURL('image/png');
  const b = bridge();
  if (b) {
    const r = b.printImage(png.split(',')[1]!, FEED_DOTS);
    if (r !== 'ok') throw new Error(r);
    return;
  }
  const w = window.open('', '_blank');
  if (!w) throw new Error('O browser bloqueou a janela de impressão');
  w.document.body.innerHTML = `<img src="${png}" style="width:58mm">`;
  w.document.querySelector('img')!.onload = () => w.print();
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('pt-AO', { dateStyle: 'short', timeStyle: 'short' });

type Common = {
  tenant: string;
  logoUrl: string | null;
  unit: string;
  operator: string;
  at: string;
};
type Band = { code: string; holderName: string | null };
type Item = { name: string; qty: number; price: number };

/** Talão do cliente: o que consumiu e o saldo que fica. */
export const printCharge = (
  c: Common & { band: Band; items: Item[]; total: number; balance: number },
) =>
  print(
    [
      { text: c.tenant, bold: true, center: true, size: 24 },
      { text: c.unit, center: true },
      { sep: true },
      { text: 'CONSUMO', bold: true, center: true, size: 26 },
      { text: when(c.at), center: true },
      { text: `Pulseira ${c.band.code}`, center: true },
      ...(c.band.holderName ? [{ text: c.band.holderName, center: true }] : []),
      { sep: true },
      ...c.items.map((i) => ({ text: `${i.qty}x ${i.name}`, right: formatMoney(i.price * i.qty) })),
      { sep: true },
      { text: 'TOTAL', right: formatMoney(c.total), bold: true, size: 26 },
      { text: 'Saldo', right: formatMoney(c.balance) },
      { sep: true },
      { text: `Atendido por ${c.operator}`, center: true, size: 18 },
      { text: 'Obrigado!', center: true },
    ],
    c.logoUrl,
  );

/** Pedido para entregar no bar: letra grande, sem preços. */
export const printOrder = (
  c: Omit<Common, 'tenant' | 'logoUrl'> & {
    orderNo: number;
    holderName: string | null;
    items: Omit<Item, 'price'>[];
  },
) =>
  print(
    [
      { text: `PEDIDO ${c.orderNo}`, bold: true, center: true, size: 44 },
      { text: `${c.unit} · ${when(c.at)}`, center: true, size: 20 },
      ...(c.holderName ? [{ text: c.holderName, bold: true, center: true, size: 26 }] : []),
      { sep: true },
      ...c.items.map((i) => ({ text: `${i.qty}x ${i.name}`, bold: true, size: 30 })),
      { sep: true },
      { text: c.operator, center: true, size: 20 },
    ],
    null,
  );

/** Talão do carregamento (dinheiro entregue na caixa). */
export const printTopup = (
  c: Common & { band: Band; amount: number; method: string; balance: number },
) =>
  print(
    [
      { text: c.tenant, bold: true, center: true, size: 24 },
      { text: c.unit, center: true },
      { sep: true },
      { text: 'CARREGAMENTO', bold: true, center: true, size: 26 },
      { text: when(c.at), center: true },
      { text: `Pulseira ${c.band.code}`, center: true },
      ...(c.band.holderName ? [{ text: c.band.holderName, center: true }] : []),
      { sep: true },
      { text: 'Valor', right: formatMoney(c.amount), bold: true, size: 26 },
      { text: 'Pagamento', right: c.method },
      { text: 'Saldo', right: formatMoney(c.balance), bold: true },
      { sep: true },
      { text: `Atendido por ${c.operator}`, center: true, size: 18 },
    ],
    c.logoUrl,
  );

type ShiftLine = { name: string; amount: number; count: number };

/** Fecho do turno: o que entrou por meio de pagamento (a entregar), consumos e libertações. */
export const printShift = (
  c: Common & {
    from: string;
    to: string;
    totals: {
      received: ShiftLine[];
      receivedTotal: number;
      charges: number;
      chargeCount: number;
      released: number;
      forfeited: number;
    };
  },
) =>
  print(
    [
      { text: c.tenant, bold: true, center: true, size: 24 },
      { text: c.unit, center: true },
      { sep: true },
      { text: 'FECHO DO TURNO', bold: true, center: true, size: 26 },
      { text: 'Pulseiras', center: true },
      { text: `De ${when(c.from)}`, center: true, size: 20 },
      { text: `a ${when(c.to)}`, center: true, size: 20 },
      { sep: true },
      { text: 'CARREGAMENTOS', bold: true },
      ...(c.totals.received.length
        ? c.totals.received.map((m) => ({
            text: `${m.name} (${m.count})`,
            right: formatMoney(m.amount),
          }))
        : [{ text: 'Sem carregamentos' }]),
      { sep: true },
      { text: 'TOTAL', right: formatMoney(c.totals.receivedTotal), bold: true, size: 26 },
      { sep: true },
      { text: `Consumos (${c.totals.chargeCount})`, right: formatMoney(c.totals.charges) },
      ...(c.totals.released
        ? [
            {
              text: `Libertadas (${c.totals.released}), saldo perdido`,
              right: formatMoney(c.totals.forfeited),
            },
          ]
        : []),
      { sep: true },
      { text: `Fechado por ${c.operator}`, center: true, size: 18 },
      { text: 'Assinatura:', size: 20 },
      { text: ' ', size: 40 },
    ],
    c.logoUrl,
  );

type StatementTx = {
  type: string;
  amount: number;
  createdAt: string;
  voidedById: string | null;
  items: { name: string; qty: number; price: number }[] | null;
};

/** Consulta: o que a pulseira já consumiu (cliente actual, sem os anulados) e o saldo. */
export const printStatement = (
  c: Common & { band: Band & { balance: number; txs: StatementTx[] } },
) => {
  const charges = c.band.txs
    .filter((x) => x.type === 'CHARGE' && !x.voidedById)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const consumed = charges.reduce((s, x) => s - x.amount, 0);
  return print(
    [
      { text: c.tenant, bold: true, center: true, size: 24 },
      { text: c.unit, center: true },
      { sep: true },
      { text: 'CONSULTA', bold: true, center: true, size: 26 },
      { text: when(c.at), center: true },
      { text: `Pulseira ${c.band.code}`, center: true },
      ...(c.band.holderName ? [{ text: c.band.holderName, center: true }] : []),
      { sep: true },
      ...(charges.length
        ? charges.flatMap((x) => [
            { text: when(x.createdAt), size: 18, bold: true },
            ...(x.items ?? []).map((i) => ({
              text: `${i.qty}x ${i.name}`,
              right: formatMoney(i.price * i.qty),
            })),
          ])
        : [{ text: 'Sem consumos', center: true }]),
      { sep: true },
      { text: 'CONSUMIDO', right: formatMoney(consumed), bold: true, size: 24 },
      { text: 'Saldo', right: formatMoney(c.band.balance), bold: true, size: 26 },
      { sep: true },
      { text: `Atendido por ${c.operator}`, center: true, size: 18 },
    ],
    c.logoUrl,
  );
};
