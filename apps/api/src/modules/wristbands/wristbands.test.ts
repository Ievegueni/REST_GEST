import argon2 from 'argon2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@restgest/shared';
import { buildApp } from '../../app';
import { prisma, tenantDb } from '../../core/prisma';
import { clientFor, createTestTenant, deleteTenants } from '../../test-utils';
import { todayLocal } from '../reports/common';

const app = await buildApp();
let T: Awaited<ReturnType<typeof createTestTenant>>;
let O: Awaited<ReturnType<typeof createTestTenant>>;
let db: ReturnType<typeof tenantDb>;
let api: Awaited<ReturnType<typeof clientFor>>;
let other: Awaited<ReturnType<typeof clientFor>>;
const ids = { gf: '', drinks: '', bar: '', beer: '', beerItem: '', nu: '', tpa: '' };
let codes: string[] = [];
let ref = 0;
const DAY = todayLocal();

const post = (url: string, body: object) => api('POST', `/api/wristbands${url}`, body);
const sell = (code: string, qty = 1, clientRef = `ref-${++ref}-${Date.now()}`) =>
  post(`/${code}/charge`, {
    unitId: T.unit.id,
    clientRef,
    items: [{ id: ids.beerItem, qty }],
  });
const balance = async (code: string) =>
  (await db.wristband.findFirstOrThrow({ where: { code } })).balance;
const stock = async () =>
  (
    await db.stockBalance.findUnique({
      where: { productId_locationId: { productId: ids.beer, locationId: ids.bar } },
    })
  )?.qty.toNumber();
const revenue = async () =>
  (await api('GET', `/api/financial/summary?from=${DAY}&to=${DAY}`)).json().data.total.revenue;

beforeAll(async () => {
  T = await createTestTenant({ name: 'Pul', perms: [...PERMISSIONS], plan: 'COMPLETO' });
  O = await createTestTenant({ name: 'PulB', perms: [...PERMISSIONS], plan: 'COMPLETO' });
  await prisma.tenant.updateMany({
    where: { id: { in: [T.tenant.id, O.tenant.id] } },
    data: { featureOverrides: { wristbands: true }, wristbandVatPct: 14 },
  });
  db = tenantDb(T.tenant.id);
  api = await clientFor(app, T.email);
  other = await clientFor(app, O.email);
  ids.gf = (await db.measureUnit.create({ data: { name: 'gf', symbol: 'gf' } })).id;
  ids.drinks = (await db.category.create({ data: { name: 'Bebidas' } })).id;
  ids.bar = (await db.stockLocation.create({ data: { unitId: T.unit.id, name: 'Bar' } })).id;
  ids.beer = (
    await db.product.create({
      data: { code: 'CERV', name: 'Cerveja', categoryId: ids.drinks, stockUnitId: ids.gf },
    })
  ).id;
  await api('POST', '/api/stock/movements', {
    locationId: ids.bar,
    items: [{ productId: ids.beer, type: 'PURCHASE_IN', qty: 48, unitCost: 300 }],
  });
  ids.beerItem = (
    await api('POST', '/api/sale-items', {
      code: 'CERV',
      name: 'Cerveja',
      salePrice: 1140,
      lines: [{ productId: ids.beer, qty: 1 }],
    })
  ).json().data.id;
  await api('PUT', '/api/category-output-locations', [
    { categoryId: ids.drinks, unitId: T.unit.id, locationId: ids.bar },
  ]);
  ids.nu = (
    await api('POST', '/api/payment-methods', { name: 'Numerário', isCash: true, posCode: 'NU' })
  ).json().data.id;
  ids.tpa = (await api('POST', '/api/payment-methods', { name: 'TPA' })).json().data.id;
  codes = (await post('/batch', { count: 4 })).json().data.codes;
});

afterAll(async () => {
  await deleteTenants([T.tenant.id, O.tenant.id]);
  await app.close();
  await prisma.$disconnect();
});

describe('pulseiras', () => {
  it('lote: códigos aleatórios de 10 caracteres, livres', async () => {
    expect(codes).toHaveLength(4);
    expect(new Set(codes).size).toBe(4);
    for (const c of codes) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    const pdf = await api('GET', `/api/wristbands/qr.pdf?codes=${codes.join(',')}`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('activar com carregamento; sem activar não cobra', async () => {
    const [a] = codes as [string];
    expect((await sell(a)).statusCode).toBe(400);
    const res = await post(`/${a}/activate`, {
      unitId: T.unit.id,
      holderName: 'Cliente A',
      amount: 5000,
      paymentMethodId: ids.nu,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ status: 'ACTIVE', balance: 5000 });
    // código lido em minúsculas também serve
    expect((await api('GET', `/api/wristbands/${a.toLowerCase()}`)).json().data.balance).toBe(5000);
    expect((await post(`/${a}/activate`, { unitId: T.unit.id })).statusCode).toBe(409);
  });

  it('consumo: desconta o saldo, receita sem IVA e saída de stock pela ficha', async () => {
    const [a] = codes as [string];
    const res = await sell(a, 2);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.orderNo).toBe(1); // 1º pedido do dia na unidade
    expect(await balance(a)).toBe(5000 - 2280);
    expect(await stock()).toBe(46);
    expect(await revenue()).toBe(2000); // 2280 / 1,14
  });

  it('pedido repetido com o mesmo clientRef não cobra duas vezes', async () => {
    const [a] = codes as [string];
    const before = await balance(a);
    const [r1, r2] = await Promise.all([sell(a, 1, 'dup-ref-1'), sell(a, 1, 'dup-ref-1')]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect(await balance(a)).toBe(before - 1140);
    expect(await stock()).toBe(45);
  });

  it('saldo insuficiente; dois consumos em paralelo nunca deixam saldo negativo', async () => {
    const [a] = codes as [string];
    expect(await balance(a)).toBe(1580);
    const res = await Promise.all([sell(a), sell(a)]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    expect(await balance(a)).toBe(440);
    expect((await sell(a)).json().error.message).toMatch(/Saldo insuficiente/);
  });

  it('anular consumo devolve saldo, receita e stock', async () => {
    const [a] = codes as [string];
    const tx = await db.wristbandTx.findFirstOrThrow({
      where: { type: 'CHARGE', voidedById: null },
      orderBy: { createdAt: 'desc' },
    });
    const s = await stock();
    const rev = await revenue();
    expect((await post(`/tx/${tx.id}/void`, { unitId: T.unit.id })).statusCode).toBe(200);
    expect(await balance(a)).toBe(440 + 1140);
    expect(await stock()).toBe(s! + 1);
    expect(await revenue()).toBe(rev - 1000);
    expect((await post(`/tx/${tx.id}/void`, { unitId: T.unit.id })).statusCode).toBe(409);
  });

  it('transferência: saldo e cliente passam para uma livre, a antiga fica bloqueada', async () => {
    const [a, b] = codes as [string, string];
    const res = await post(`/${a}/transfer`, { unitId: T.unit.id, toCode: b });
    expect(res.json().data).toMatchObject({ code: b, balance: 1580, holderName: 'Cliente A' });
    expect(await db.wristband.findFirstOrThrow({ where: { code: a } })).toMatchObject({
      status: 'BLOCKED',
      balance: 0,
    });
    expect((await sell(a)).statusCode).toBe(400);
  });

  it('libertar: a pulseira fica livre para outro cliente e o saldo não é devolvido', async () => {
    const [, b] = codes as [string, string];
    // já não há reembolsos
    expect(
      (await post(`/${b}/refund`, { unitId: T.unit.id, paymentMethodId: ids.nu })).statusCode,
    ).toBe(404);
    const res = await post(`/${b}/release`, { unitId: T.unit.id });
    expect(res.json().data).toMatchObject({ status: 'FREE', balance: 0, holderName: null });
    expect(await db.wristbandTx.findFirstOrThrow({ where: { type: 'RELEASE' } })).toMatchObject({
      amount: -1580,
      paymentMethodId: null,
      holderName: 'Cliente A',
    });
    // outro cliente
    await post(`/${b}/activate`, {
      unitId: T.unit.id,
      holderName: 'Cliente B',
      amount: 3000,
      paymentMethodId: ids.tpa,
    });
    expect(await balance(b)).toBe(3000);
  });

  it('movimentos e resumo do dia', async () => {
    const res = await api('GET', `/api/wristbands/txs?from=${DAY}&to=${DAY}`);
    expect(res.json().data.summary).toEqual({
      topups: 8000,
      charges: 2280 + 1140 + 1140 - 1140,
      refunds: 0,
      released: 1580,
      outstanding: 3000,
      activeWristbands: 1,
    });
  });

  it('quadro do painel: carregamentos por meio, consumos e artigos (com e sem IVA)', async () => {
    const d = (await api('GET', `/api/wristbands/summary?from=${DAY}&to=${DAY}`)).json().data;
    expect(d).toMatchObject({
      topups: 8000,
      charges: 3420,
      chargesNet: 3000,
      refunds: 0,
      released: 1580,
      outstanding: 3000,
      activeWristbands: 1,
    });
    expect(d.topupsByMethod).toEqual([
      { name: 'Numerário', amount: 5000 },
      { name: 'TPA', amount: 3000 },
    ]);
    // 2 + 1 + 1 cobradas, 1 anulada
    expect(d.items).toEqual([{ code: 'CERV', name: 'Cerveja', qty: 3, gross: 3420, net: 3000 }]);
  });

  it('fecho de caixa: carregamentos por meio de pagamento (libertar não tira dinheiro)', async () => {
    const s = (
      await api('POST', '/api/cash-sessions', {
        unitId: T.unit.id,
        businessDate: DAY,
        openingFloat: 0,
      })
    ).json().data;
    const res = await api('POST', `/api/cash-sessions/${s.id}/pos-amounts`);
    const amounts = res.json().data.amounts as { paymentMethodId: string; systemAmount: number }[];
    const of = (id: string) => amounts.find((x) => x.paymentMethodId === id)?.systemAmount;
    expect(of(ids.nu)).toBe(5000);
    expect(of(ids.tpa)).toBe(3000);
  });

  it('fecho do turno: totais desde o fecho anterior, o seguinte começa do zero', async () => {
    const q = `unitId=${T.unit.id}`;
    const cur = (await api('GET', `/api/wristbands/shift?${q}`)).json().data;
    expect(cur.last).toBeNull();
    expect(cur.totals).toEqual({
      received: [
        { name: 'Numerário', amount: 5000, count: 1 },
        { name: 'TPA', amount: 3000, count: 1 },
      ],
      receivedTotal: 8000,
      topups: 2,
      charges: 3420,
      chargeCount: 2,
      released: 1,
      forfeited: 1580,
    });
    const closed = await api('POST', '/api/wristbands/shift/close', { unitId: T.unit.id });
    expect(closed.statusCode).toBe(201);
    expect(closed.json().data).toMatchObject({
      totals: { receivedTotal: 8000 },
      userName: T.user.name,
    });
    const next = (await api('GET', `/api/wristbands/shift?${q}`)).json().data;
    expect(next.totals).toMatchObject({ received: [], receivedTotal: 0, topups: 0, charges: 0 });
    expect(next.last).toMatchObject({ id: closed.json().data.id });
    const list = (await api('GET', `/api/wristbands/shifts?${q}`)).json().data;
    expect(list).toHaveLength(1);
    expect(list[0].totals.receivedTotal).toBe(8000);
    // outro tenant não vê os movimentos nem os fechos desta unidade
    const o = (await other('GET', `/api/wristbands/shift?${q}`)).json().data;
    expect(o).toMatchObject({ last: null, totals: { receivedTotal: 0, topups: 0 } });
    expect((await other('GET', `/api/wristbands/shifts?${q}`)).json().data).toEqual([]);
  });

  it('relatórios: resumo por dia, artigos, movimentos e fechos de turno', async () => {
    const rep = async (name: string) =>
      (await api('GET', `/api/reports/${name}?from=${DAY}&to=${DAY}`)).json().data;
    const names = (await api('GET', '/api/reports'))
      .json()
      .data.map((r: { name: string }) => r.name);
    expect(names).toContain('wristbands-daily');
    const daily = await rep('wristbands-daily');
    expect(daily.rows).toHaveLength(1);
    expect(daily.totals).toMatchObject({
      topupCount: 2,
      'm:Numerário': 5000,
      'm:TPA': 3000,
      topups: 8000,
      chargeCount: 2,
      charges: 3420,
      released: 1580,
    });
    const items = await rep('wristbands-items');
    expect(items.rows).toEqual([{ code: 'CERV', name: 'Cerveja', qty: 3, amount: 3420, pct: 100 }]);
    const txs = await rep('wristbands-txs');
    expect(txs.rows.length).toBeGreaterThanOrEqual(6);
    expect(txs.rows.some((r: { type: string }) => r.type === 'Consumo (anulado)')).toBe(true);
    const shifts = await rep('wristbands-shifts');
    expect(shifts.rows).toHaveLength(1);
    expect(shifts.totals).toMatchObject({ received: 8000, charges: 3420, forfeited: 1580 });
    // outro tenant não vê os movimentos deste
    const o = (await other('GET', `/api/reports/wristbands-txs?from=${DAY}&to=${DAY}`)).json().data;
    expect(o.rows).toEqual([]);
  });

  it('pulseira NFC: regista o número do chip na primeira leitura', async () => {
    const uid = '04A1B2C3D4E5F6';
    expect((await api('GET', `/api/wristbands/${uid}`)).statusCode).toBe(404);
    const res = await post(`/${uid}/register`, {});
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({ code: uid, status: 'FREE' });
    expect((await post(`/${uid}/register`, {})).statusCode).toBe(409);
  });

  it('catálogo do POS: preço da lista do agente, artigo sem ficha vende-se e fica pendente', async () => {
    const agentKey = (await api('POST', `/api/units/${T.unit.id}/pos-agent-key`)).json().data.key;
    const catalog = (items: object[]) =>
      app.inject({
        method: 'POST',
        url: '/api/pos-agent/catalog',
        headers: { 'x-agent-key': agentKey },
        payload: { posName: 'Winrest', items },
      });
    await api('PUT', '/api/pos-mappings', {
      posName: 'Winrest',
      posCode: '62',
      saleItemId: ids.beerItem,
    });
    const r = await catalog([
      { code: '62', name: 'Cerveja Cuca', price: 1500 },
      { code: 'X9', name: 'Sumo natural', price: 800 },
    ]);
    expect(r.json().data).toEqual({ items: 2, changed: 2, deactivated: 0 });
    const menu = (await api('GET', `/api/wristbands/menu?unitId=${T.unit.id}`)).json().data;
    const beer = menu.find((m: { id: string }) => m.id === ids.beerItem);
    expect(beer).toMatchObject({ name: 'Cerveja Cuca', price: 1500, code: 'CERV' });
    const juice = menu.find((m: { name: string }) => m.name === 'Sumo natural');
    expect(juice).toMatchObject({ saleItemId: null, code: 'Winrest:X9', price: 800 });

    const c = codes[2]!;
    await post(`/${c}/activate`, { unitId: T.unit.id, amount: 5000, paymentMethodId: ids.nu });
    const s0 = await stock();
    const res = await post(`/${c}/charge`, {
      unitId: T.unit.id,
      clientRef: 'catalog-ref-1',
      items: [
        { id: ids.beerItem, qty: 1 },
        { id: juice.id, qty: 2 },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(await balance(c)).toBe(5000 - 1500 - 1600);
    expect(await stock()).toBe(s0! - 1); // o sumo não tem ficha: fica pendente, sem stock
    const pending = await db.salesImportLine.findFirstOrThrow({
      where: { posCode: 'Winrest:X9' },
    });
    expect(pending.postedAt).toBeNull();

    // pedido para as impressoras do POS: código do POS de cada artigo; impresso não volta a sair
    const agent = (method: 'GET' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: { 'x-agent-key': agentKey }, payload });
    const txId = res.json().data.tx.id;
    const orders = (await agent('GET', '/api/pos-agent/orders')).json().data;
    expect(orders.find((o: { id: string }) => o.id === txId)).toMatchObject({
      waiter: T.user.name,
      items: [
        { posCode: '62', name: 'Cerveja Cuca', qty: 1 },
        { posCode: 'X9', name: 'Sumo natural', qty: 2 },
      ],
    });
    expect(
      (await agent('POST', '/api/pos-agent/orders/printed', { ids: [txId] })).json().data,
    ).toEqual({ printed: 1 });
    const again = (await agent('GET', '/api/pos-agent/orders')).json().data;
    expect(again.some((o: { id: string }) => o.id === txId)).toBe(false);

    // catálogo novo sem o sumo: sai do menu (e não se vende); repetir igual não muda nada
    expect(
      (await catalog([{ code: '62', name: 'Cerveja Cuca', price: 1500 }])).json().data,
    ).toEqual({ items: 1, changed: 0, deactivated: 1 });
    const after = (await api('GET', `/api/wristbands/menu?unitId=${T.unit.id}`)).json().data;
    expect(after.some((m: { name: string }) => m.name === 'Sumo natural')).toBe(false);
  });

  it('terminal: chave da unidade, lista com/sem PIN, PIN no 1.º acesso, PIN errado bloqueia ao 5º', async () => {
    const term = (method: 'GET' | 'POST', url: string, key: string, payload?: object) =>
      app.inject({ method, url: `/api/auth${url}`, headers: { 'x-terminal-key': key }, payload });
    expect((await term('GET', '/terminal-users', 'nada')).statusCode).toBe(401);
    const key = (await api('POST', `/api/units/${T.unit.id}/wristband-key`)).json().data.key;
    expect(key).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    // sem PIN também aparece (escolhe-o no primeiro acesso)
    expect((await term('GET', '/terminal-users', key)).json().data.users).toEqual([
      { id: T.user.id, name: T.user.name, hasPin: false },
    ]);
    // utilizadores antigos têm o email como nome de utilizador: o formulário envia-o de volta
    const legacy = `antigo-${T.user.id}@demo.ao`;
    const u = await api('PATCH', `/api/users/${T.user.id}`, {
      pin: '1234',
      allUnits: true,
      username: legacy,
    });
    expect(u.statusCode).toBe(200);
    expect(u.json().data).toMatchObject({ hasPin: true });
    expect(u.json().data.pinHash).toBeUndefined();
    const list = (await term('GET', '/terminal-users', key)).json().data;
    expect(list).toEqual({
      unit: { id: T.unit.id, name: T.unit.name },
      users: [{ id: T.user.id, name: T.user.name, hasPin: true }],
    });
    const pin = (p: string) => term('POST', '/pin-login', key, { userId: T.user.id, pin: p });
    expect((await pin('12a4')).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) expect((await pin('0000')).statusCode).toBe(401);
    expect((await pin('1234')).statusCode).toBe(403); // bloqueado
    await prisma.user.update({ where: { id: T.user.id }, data: { pinLockedUntil: null } });
    const ok = await pin('1234');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.accessToken).toBeTruthy();
    expect(ok.headers['set-cookie']).toBeTruthy();
    // primeiro acesso: sem PIN, o PIN enviado fica gravado e passa a ser exigido
    await prisma.user.update({ where: { id: T.user.id }, data: { pinHash: null } });
    // (limite de 10 pedidos/min na rota: confirma-se o PIN gravado na base)
    expect((await pin('4321')).statusCode).toBe(200);
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: T.user.id } });
    expect(await argon2.verify(saved.pinHash!, '4321')).toBe(true);
    // outra unidade/tenant: a chave de T não serve para o utilizador de O
    expect(
      (await term('POST', '/pin-login', key, { userId: O.user.id, pin: '1234' })).statusCode,
    ).toBe(401);
  });

  it('isolamento: outro tenant não vê nem cobra as pulseiras', async () => {
    const [, b] = codes as [string, string];
    expect((await other('GET', `/api/wristbands/${b}`)).statusCode).toBe(404);
    const res = await other('POST', `/api/wristbands/${b}/charge`, {
      unitId: O.unit.id,
      clientRef: 'x-tenant-1',
      items: [{ id: ids.beerItem, qty: 1 }],
    });
    expect(res.statusCode).toBe(404);
  });

  it('sem o extra activo: 403 FEATURE_NOT_IN_PLAN', async () => {
    await prisma.tenant.update({ where: { id: O.tenant.id }, data: { featureOverrides: {} } });
    const res = await other('GET', '/api/wristbands/menu');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FEATURE_NOT_IN_PLAN');
  });
});
