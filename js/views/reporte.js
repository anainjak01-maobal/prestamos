// Reporte por rango de meses para guardar en PDF (con la ventana de imprimir del teléfono → "Guardar como PDF").
import { icon } from '../icons.js';
import { $, esc, money, today, addMonths, monthKey, parseYmd, fdate, sum } from '../utils.js';
import { informeMes, adicionalesHistTotal, mesAdicionalesHist } from '../logic.js';
import { toast } from '../ui.js';

const MAX_MESES = 36;
const dfMes = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric' });
const dfCorto = new Intl.DateTimeFormat('es-CO', { month: 'short' });
const nombreMes = (mes) => dfMes.format(parseYmd(mes + '-01')).replace(/^./, (x) => x.toUpperCase());
const mesCorto = (mes) => `${dfCorto.format(parseYmd(mes + '-01')).replace('.', '').replace(/^./, (x) => x.toUpperCase())} ${mes.slice(0, 4)}`;
const pctTxt = (x) => `${Math.round(x * 1000) / 10}`.replace('.', ',') + ' %';
const okMes = (m) => /^\d{4}-\d{2}$/.test(m || '');

function meses(desde, hasta) {
  const out = [];
  for (let m = desde; m <= hasta && out.length < MAX_MESES; m = monthKey(addMonths(m + '-01', 1))) out.push(m);
  return out;
}

export function render(app, _p, query) {
  const s = app.state;
  const hoy = today();
  const mesHoy = monthKey(hoy);
  let hasta = okMes(query.hasta) && query.hasta <= mesHoy ? query.hasta : mesHoy;
  let desde = okMes(query.desde) ? query.desde : `${hasta.slice(0, 4)}-01`;
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  const lista = meses(desde, hasta);
  hasta = lista[lista.length - 1];

  const infos = lista.map((m) => informeMes(s, m, hoy));
  const ultimo = infos[infos.length - 1];
  const r = ultimo.r;
  const tot = (k) => sum(infos, (i) => i[k]);
  const T = {
    prestado: tot('prestado'), nNuevos: tot('nNuevos'), cobrado: tot('cobrado'),
    intereses: tot('intereses'), adicionales: tot('adicionales'), pactada: tot('pactada'),
    gastos: tot('gastos'), aRepartir: tot('aRepartir'), gananciaCobrada: tot('gananciaCobrada'), retiros: tot('retiros'),
    terminados: tot('terminados'), flujo: tot('flujo'),
  };
  // Gastos por categoría en el rango
  const cats = new Map();
  for (const g of s.gastos || []) {
    const m = monthKey(g.fecha);
    if (g.tipo === 'retiro' || m < desde || m > hasta) continue;
    const k = g.categoria || 'Otro';
    const c = cats.get(k) || { cat: k, n: 0, valor: 0 };
    c.n++; c.valor += g.valor || 0;
    cats.set(k, c);
  }
  const gastosCat = [...cats.values()].sort((a, b) => b.valor - a.valor);
  const rk = ultimo.riesgo;
  // Reparto acumulado por socio en el rango
  const porSocio = new Map();
  for (const i of infos) {
    for (const x of i.socios) {
      if (!x.participa) continue;
      const a = porSocio.get(x.socio.id) || { socio: x.socio, pct: x.pct, ganancia: 0, retiros: 0, descuento: 0, notas: [] };
      a.ganancia += x.parteGanancia;
      a.retiros += x.retirosGanancia;
      a.descuento += x.descuento;
      if (x.descuento) a.notas.push(`${mesCorto(i.mes)}: ${money(x.descuento)}${x.notaDescuento ? ` (${x.notaDescuento})` : ''}`);
      a.pct = x.pct;
      porSocio.set(x.socio.id, a);
    }
  }
  const reparto = [...porSocio.values()];
  const retirosSinSocio = sum(infos, (i) => i.retirosSinSocio);
  const neto = (a) => a.ganancia - a.retiros - a.descuento;
  const menos = (v) => `<td class="num">${v ? '− ' + money(v) : '—'}</td>`;
  const guardan = ultimo.socios.filter((x) => !x.participa && x.socio.pctGanancia !== undefined);

  // Estado de cuenta de cada socio al final del rango: capital + ganancia − gastos − retiros − descuentos − deuda.
  const cuentas = ultimo.socios.filter((x) => x.participa || x.base > 0 || x.deuda > 0).map((x) => {
    const id = x.socio.id;
    const a = porSocio.get(id) || { ganancia: 0, retiros: 0, descuento: 0 };
    let bruto = 0, aportes = 0, retirosCapital = 0;
    for (const i of infos) {
      const y = i.socios.find((z) => z.socio.id === id);
      if (!y) continue;
      if (y.participa) bruto += Math.round(i.pactada * y.pct);
      aportes += y.aportes; retirosCapital += y.retiros;
    }
    const gastosParte = Math.max(0, bruto - a.ganancia); // la parte = (pactada − gastos) × %
    const gananciaLibre = a.ganancia - a.retiros - a.descuento;
    return { socio: x.socio, pct: x.pct, participa: x.participa, capital: x.base, aportes, retirosCapital, bruto, gastosParte,
      retiros: a.retiros, descuento: a.descuento, deuda: x.deuda, gananciaLibre, total: x.base + gananciaLibre - x.deuda };
  });
  const linea = (t, v, signo = '', extra = '') => `<dt${extra}>${t}</dt><dd${extra}>${signo && v ? signo + ' ' : ''}${money(v)}</dd>`;
  const rango = desde === hasta ? nombreMes(desde) : `${nombreMes(desde)} a ${nombreMes(hasta)}`;
  const negocio = s.config.negocio || 'Control de Cobros';

  const main = app.shell({ title: 'Reporte PDF', back: '#/informe', tab: 'mas' });
  const n = (v) => `<td class="num">${money(v)}</td>`;
  const f = (v) => `<td class="num ${v < 0 ? 'neg' : 'pos'}">${v > 0 ? '+' : ''}${money(v)}</td>`;
  main.innerHTML = `
    <div class="card no-print">
      <div class="grid2">
        <div class="field"><label>Desde</label><input type="month" data-desde value="${desde}" max="${mesHoy}"></div>
        <div class="field"><label>Hasta</label><input type="month" data-hasta value="${hasta}" max="${mesHoy}"></div>
      </div>
      <button class="btn primary block" data-pdf style="margin-top:6px">${icon('download', 'sm')} Guardar PDF</button>
      <p class="tiny muted" style="margin:8px 0 0">Se abre la ventana de imprimir: elige <b>“Guardar como PDF”</b> y luego compártelo por WhatsApp o guárdalo en Drive. Máximo ${MAX_MESES} meses.</p>
    </div>

    <article class="reporte">
      <header class="rep-head">
        <div><div class="rep-neg">${esc(negocio)}</div><h2>Reporte para socios</h2><div class="rep-rango">${esc(rango)}</div></div>
        <div class="rep-fecha">Generado el ${esc(fdate(hoy))}${ultimo.enCurso ? `<br>${esc(nombreMes(hasta))}: cifras a hoy` : ''}</div>
      </header>

      <section class="rep-kpis">
        <div><span>Ganancia neta a repartir</span><b>${money(T.aRepartir)}</b></div>
        <div><span>Ganancia pactada</span><b>${money(T.pactada)}</b></div>
        <div><span>Prestado</span><b>${money(T.prestado)}</b></div>
        <div><span>Cobrado</span><b>${money(T.cobrado)}</b></div>
      </section>

      <h3>Mes por mes</h3>
      <div class="rep-tabla"><table>
        <thead><tr><th>Mes</th><th>Prestado</th><th>Cobrado</th><th>Intereses</th><th>Adicionales</th><th>Gastos</th><th>Neta a repartir</th><th>Retiros</th><th>Flujo de caja</th></tr></thead>
        <tbody>${infos.map((i) => `<tr><td>${esc(mesCorto(i.mes))}</td>${n(i.prestado)}${n(i.cobrado)}${n(i.intereses)}${n(i.adicionales)}${n(i.gastos)}<td class="num"><b>${money(i.aRepartir)}</b></td>${n(i.retiros)}${f(i.flujo)}</tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td>${n(T.prestado)}${n(T.cobrado)}${n(T.intereses)}${n(T.adicionales)}${n(T.gastos)}${n(T.aRepartir)}${n(T.retiros)}${f(T.flujo)}</tr></tfoot>
      </table></div>
      ${(() => {
        const tot = adicionalesHistTotal(s), mesH = mesAdicionalesHist(s);
        if (!tot || !mesH) return '';
        return mesH >= desde && mesH <= hasta
          ? `<p class="rep-nota">Los adicionales incluyen <b>${money(tot)}</b> de adicionales del Excel (sin fecha, ya cobrados), que se reparten en ${esc(nombreMes(mesH))}.</p>`
          : `<p class="rep-nota"><b>Ojo:</b> los ${money(tot)} de adicionales del Excel (sin fecha) se reparten en ${esc(nombreMes(mesH))}, fuera de este periodo, así que no están en este reparto. El mes se cambia en Inicio → Totales → Adicionales.</p>`;
      })()}
      <p class="rep-nota">Neta a repartir = ganancia pactada (intereses de los préstamos del mes + adicionales) − gastos. <b>Flujo de caja</b> = cobrado − prestado − gastos − retiros de ganancia: el efectivo que entró (+) o salió (−) de la caja. Préstamos nuevos: ${T.nNuevos} · terminados: ${T.terminados} · ganancia ya cobrada en el rango: ${money(T.gananciaCobrada)}.</p>

      <h3>Gastos por categoría</h3>
      ${gastosCat.length ? `<div class="rep-tabla"><table>
        <thead><tr><th>Categoría</th><th>Cantidad</th><th>Total</th><th>%</th></tr></thead>
        <tbody>${gastosCat.map((c) => `<tr><td>${esc(c.cat)}</td><td class="num">${c.n}</td>${n(c.valor)}<td class="num">${T.gastos ? pctTxt(c.valor / T.gastos) : '—'}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td class="num">${sum(gastosCat, (c) => c.n)}</td>${n(T.gastos)}<td></td></tr></tfoot>
      </table></div>` : '<p class="rep-nota">No hubo gastos en este rango.</p>'}

      <h3>Reparto entre socios</h3>
      ${reparto.length ? `<div class="rep-tabla"><table>
        <thead><tr><th>Socio</th><th>%</th><th>Ganancia</th><th>Retiros</th><th>Deuda</th><th>A recibir</th></tr></thead>
        <tbody>${reparto.map((a) => `<tr><td>${esc(a.socio.nombre)}</td><td class="num">${pctTxt(a.pct)}</td>${n(a.ganancia)}${menos(a.retiros)}${menos(a.descuento)}<td class="num ${neto(a) < 0 ? 'neg' : ''}"><b>${money(neto(a))}</b></td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td></td>${n(sum(reparto, (a) => a.ganancia))}${menos(sum(reparto, (a) => a.retiros))}${menos(sum(reparto, (a) => a.descuento))}${n(sum(reparto, neto))}</tr></tfoot>
      </table></div>
      <p class="rep-nota">A recibir = ganancia − retiros de ganancia que ya sacó − deuda con el negocio. Si sale negativo, el socio ya retiró más de lo que le tocaba.${retirosSinSocio ? ` <b>Hay ${money(retirosSinSocio)} en retiros sin socio asignado</b> (no se le descuentan a nadie).` : ''}</p>
      ${reparto.some((a) => a.notas.length) ? `<p class="rep-nota">Descuentos: ${reparto.filter((a) => a.notas.length).map((a) => `<b>${esc(a.socio.nombre)}</b> — ${esc(a.notas.join('; '))}`).join(' · ')}</p>` : ''}`
      : '<p class="rep-nota">No hay % de ganancia asignado a los socios (Capital y socios → socio → lápiz).</p>'}

      ${cuentas.length ? `<h3>Estado de cuenta de cada socio al ${esc(fdate(ultimo.corte))}</h3>
      <p class="rep-nota" style="margin-top:0">Lo que le corresponde a cada uno: su capital más su parte de la ganancia del periodo (${esc(rango)}), menos su parte de los gastos, lo que ya sacó y lo que debe.</p>
      ${cuentas.map((c) => `<div class="rep-socio">
        <div class="rep-socio-h"><b>${esc(c.socio.nombre)}</b><span>${c.participa ? `${pctTxt(c.pct)} de la ganancia` : 'Sin parte en la ganancia'}</span></div>
        <dl class="rep-kv">
          ${linea('Capital aportado', c.capital)}
          ${c.aportes || c.retirosCapital ? `<dt class="rep-sub">En el periodo: ${c.aportes ? `aportó ${money(c.aportes)}` : ''}${c.aportes && c.retirosCapital ? ' · ' : ''}${c.retirosCapital ? `retiró ${money(c.retirosCapital)} de su capital` : ''}</dt><dd class="rep-sub"></dd>` : ''}
          ${c.participa ? `${linea(`+ Su ganancia (${pctTxt(c.pct)} de la pactada)`, c.bruto)}
          ${linea('− Su parte de los gastos', c.gastosParte, '−')}
          ${linea('− Retiros de ganancia que ya sacó', c.retiros, '−')}
          ${c.descuento ? linea('− Descuentos', c.descuento, '−') : ''}` : ''}
          ${c.deuda ? linea('− Le debe al negocio (préstamos sin interés)', c.deuda, '−') : ''}
          ${linea('<b>= Le corresponde</b>', c.total, '', ' class="rep-tot"')}
        </dl>
        ${c.participa ? `<p class="rep-nota">De eso: capital ${money(c.capital)} y ganancia por sacar ${money(c.gananciaLibre)}${c.gananciaLibre < 0 ? ' (ya sacó más de lo que le tocaba)' : ''}.</p>` : ''}
      </div>`).join('')}
      <div class="rep-socio rep-socio-total"><dl class="rep-kv">
        ${linea('<b>Total de todos los socios</b>', sum(cuentas, (c) => c.total), '', ' class="rep-tot"')}
      </dl>
      <p class="rep-nota">La ganancia es la <b>pactada</b> (como acordaron repartir): incluye intereses que todavía están por cobrar (${money(r.interesesPorCobrar)} al ${esc(fdate(ultimo.corte))}). La ganancia, los gastos y los retiros son solo del periodo del reporte: para ver todo lo acumulado, elige “Desde” el primer mes en que empezaron a repartir con la app.${retirosSinSocio ? ` Hay ${money(retirosSinSocio)} en retiros sin socio asignado que no se le descuentan a nadie.` : ''}</p></div>` : ''}

      <h3>Cartera en riesgo al ${esc(fdate(ultimo.corte))}</h3>
      <div class="rep-tabla"><table>
        <thead><tr><th>Estado</th><th>Préstamos</th><th>Atrasado</th><th>Saldo total</th></tr></thead>
        <tbody>
          <tr><td>Atrasados (dentro del plazo)</td><td class="num">${rk.nAtrasados}</td>${n(rk.atrasoAtrasados)}${n(rk.saldoAtrasados)}</tr>
          <tr><td>Plazo vencido</td><td class="num">${rk.nVencidos}</td><td class="num">—</td>${n(rk.saldoVencidos)}</tr>
        </tbody>
        <tfoot><tr><td>En riesgo</td><td class="num">${rk.nAtrasados + rk.nVencidos} de ${rk.nActivos}</td><td></td><td class="num">${money(rk.saldoEnRiesgo)}</td></tr></tfoot>
      </table></div>
      <p class="rep-nota">${pctTxt(rk.pct)} del total por cobrar (${money(r.porCobrar)}) está atrasado o con el plazo vencido. Como se reparte la ganancia pactada, esta es la parte que todavía puede no entrar.</p>

      <h3>Estado al ${esc(fdate(ultimo.corte))}</h3>
      <dl class="rep-kv">
        <dt>Capital base</dt><dd>${money(r.capitalBase)}</dd>
        <dt>Capital prestado (sin recuperar)</dt><dd>${money(r.enCalle)}</dd>
        <dt>+ Intereses por cobrar</dt><dd>${money(r.interesesPorCobrar)}</dd>
        <dt><b>= Total deuda por cobrar</b></dt><dd><b>${money(r.porCobrar)}</b></dd>
        ${r.deudaSocios ? `<dt>Le deben los socios (sin interés)</dt><dd>${money(r.deudaSocios)}</dd>` : ''}
        ${r.ajusteCaja ? `<dt>Cuadres de caja (incluidos en el disponible)</dt><dd>${money(r.ajusteCaja)}</dd>` : ''}
        <dt>Disponible (caja)</dt><dd>${money(r.disponible)}</dd>
        <dt>Ganancia + adicionales (acumulada)</dt><dd>${money(r.gananciaTotal)}</dd>
        <dt>Ganancia + capital</dt><dd>${money(r.gananciaMasCapital)}</dd>
      </dl>
      <p class="rep-nota">“Capital prestado (sin recuperar)” es la plata que salió de la caja y todavía no ha vuelto (cada pago devuelve primero el capital). “Intereses por cobrar” es la ganancia que falta entrar. Las dos juntas son el total que deben los clientes.</p>

      ${guardan.length ? `<h3>Dinero guardado (sin ganancia)</h3>
        <dl class="rep-kv">${guardan.map((x) => `<dt>${esc(x.socio.nombre)}</dt><dd>${money(x.base)}</dd>`).join('')}</dl>` : ''}
    </article>`;

  const ir = () => {
    const d = $('[data-desde]', main).value;
    const h = $('[data-hasta]', main).value;
    if (okMes(d) && okMes(h)) app.go(`#/reporte?desde=${d}&hasta=${h}`);
  };
  $('[data-desde]', main).addEventListener('change', ir);
  $('[data-hasta]', main).addEventListener('change', ir);
  $('[data-pdf]', main).onclick = () => {
    const titulo = document.title;
    document.title = `Reporte socios ${desde === hasta ? desde : `${desde} a ${hasta}`}`; // nombre sugerido del PDF
    const volver = () => { document.title = titulo; window.removeEventListener('afterprint', volver); };
    window.addEventListener('afterprint', volver);
    try { window.print(); } catch { toast('Este teléfono no permite imprimir desde la app', 'err'); volver(); }
  };
}
