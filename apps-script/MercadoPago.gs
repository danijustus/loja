// Mercado Pago: cria a cobrança de cada pedido do site e marca na planilha quem pagou.
// Este arquivo é um espelho do que está no Apps Script da planilha de pedidos (arquivo MercadoPago.gs).
// O Access Token de produção fica em Configurações do projeto > Propriedades do script > MP_TOKEN.
// Depois de colar o token, rode mpInstalar() uma vez e publique uma nova versão da implantação.

var MP_SITE = 'https://loja.danijustus.art';
var MP_OBRAS = {
  amor:     { nome: 'Morri de Amor · Cartas ao Mar',        valor: 590,  pecas: 1 },
  saudade:  { nome: 'Morri de Saudade · Cartas ao Mar',     valor: 590,  pecas: 1 },
  vontade:  { nome: 'Não Morri de Vontade · Cartas ao Mar', valor: 590,  pecas: 1 },
  triptico: { nome: 'Tríptico Cartas ao Mar',               valor: 1490, pecas: 3 }
};
var MP_JANELA = { valor: 900, pecas: 1 };
var MP_COL_PEDIDO = 16; // P Pedido
var MP_COL_PAGO = 19;   // S PAGOU

function mpFrete_(pecas) {
  if (pecas <= 0) return 0;
  if (pecas === 1) return 50;
  if (pecas === 2) return 75;
  return 120 + 25 * (pecas - 3);
}

function mpToken_() {
  var t = PropertiesService.getScriptProperties().getProperty('MP_TOKEN');
  if (!t) throw new Error('MP_TOKEN não configurado');
  return t;
}

function mpJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// O site chama: .../exec?acao=pagar&pedido=DJ...&itens=[{"id":"amor","qtd":1}]&pagamento=Pix&retirada=não&email=...&nome=...
function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.acao === 'pagar') return mpJson_(mpCriar_(p));
    return mpJson_({ erro: 'ação desconhecida' });
  } catch (err) {
    return mpJson_({ erro: String(err && err.message || err) });
  }
}

// Os preços vêm daqui, nunca do navegador da cliente.
function mpItens_(texto) {
  var lista = JSON.parse(texto || '[]'), itens = [], pecas = 0;
  if (!lista.length || lista.length > 30) throw new Error('carrinho inválido');
  lista.forEach(function (i) {
    var id = String(i.id || ''), qtd = parseInt(i.qtd, 10), o;
    if (!(qtd >= 1 && qtd <= 20)) throw new Error('quantidade inválida');
    if (id.indexOf('janela:') === 0) {
      o = { nome: id.slice(7).slice(0, 80) + ' · Janelas para o Rio', valor: MP_JANELA.valor, pecas: MP_JANELA.pecas };
    } else if (Object.prototype.hasOwnProperty.call(MP_OBRAS, id)) {
      o = MP_OBRAS[id];
    } else {
      throw new Error('obra desconhecida: ' + id);
    }
    itens.push({ id: id.slice(0, 60), title: o.nome, quantity: qtd, unit_price: o.valor, currency_id: 'BRL' });
    pecas += o.pecas * qtd;
  });
  return { itens: itens, pecas: pecas };
}

function mpCriar_(p) {
  var pedido = String(p.pedido || '');
  if (!/^DJ[0-9A-Z]{6,12}$/.test(pedido)) throw new Error('pedido inválido');
  var c = mpItens_(p.itens);
  var retirada = String(p.retirada || '').toLowerCase() === 'sim';
  var frete = retirada ? 0 : mpFrete_(c.pecas);
  if (frete > 0) c.itens.push({ id: 'frete', title: 'Frete para todo o Brasil', quantity: 1, unit_price: frete, currency_id: 'BRL' });

  var cartao = String(p.pagamento || '') === 'Cartão';
  var excluir = cartao
    ? [{ id: 'bank_transfer' }, { id: 'ticket' }, { id: 'debit_card' }]
    : [{ id: 'credit_card' }, { id: 'debit_card' }, { id: 'ticket' }];
  var volta = MP_SITE + '/finalizar';
  var corpo = {
    items: c.itens,
    external_reference: pedido,
    statement_descriptor: 'DANIJUSTUS',
    payment_methods: { excluded_payment_types: excluir, installments: 3 },
    back_urls: { success: volta, pending: volta, failure: volta },
    auto_return: 'approved'
  };
  if (p.email) corpo.payer = { email: String(p.email), name: String(p.nome || '') };

  var r = UrlFetchApp.fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + mpToken_() },
    payload: JSON.stringify(corpo)
  });
  var d = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 300 || !d.init_point) throw new Error('Mercado Pago recusou a cobrança (' + r.getResponseCode() + ')');
  return { link: d.init_point };
}

// Roda de 10 em 10 minutos: procura no Mercado Pago os pedidos ainda sem "SIM" e marca os que foram pagos.
function mpConferir() {
  var aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Pedidos');
  var ultima = aba.getLastRow();
  if (ultima < 2) return;
  var inicio = Math.max(2, ultima - 199), n = ultima - inicio + 1;
  var dados = aba.getRange(inicio, 1, n, MP_COL_PAGO).getValues();
  var limite = Date.now() - 10 * 24 * 3600 * 1000, token = mpToken_();
  dados.forEach(function (linha, k) {
    var quando = linha[0], pedido = String(linha[MP_COL_PEDIDO - 1] || ''), pago = String(linha[MP_COL_PAGO - 1] || '');
    if (!pedido || pago || !(quando instanceof Date) || quando.getTime() < limite) return;
    var r = UrlFetchApp.fetch('https://api.mercadopago.com/v1/payments/search?external_reference=' + encodeURIComponent(pedido), {
      muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + token }
    });
    if (r.getResponseCode() !== 200) return;
    var achados = (JSON.parse(r.getContentText()).results || []);
    var aprovado = achados.some(function (pg) { return pg.status === 'approved'; });
    if (aprovado) aba.getRange(inicio + k, MP_COL_PAGO).setValue('SIM');
  });
}

// Rode uma vez, pelo editor, depois de colar o MP_TOKEN.
function mpInstalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'mpConferir') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('mpConferir').timeBased().everyMinutes(10).create();
}
