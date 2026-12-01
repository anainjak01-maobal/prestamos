// Gastos del negocio y retiros de ganancia.
import { icon } from '../icons.js';
import { $, esc, money, fdate, today, uid, parseMoney, monthKey, fmonth } from '../utils.js';
import { CATEGORIAS_GASTO, gastosPorMes, gananciaCobradaPorMes } from '../logic.js';
import { sheet, toast, field, moneyField, segHtml, segValue, confirmDialog, emptyState, afterLayers } from '../ui.js';

const ICONO_CAT = { Transporte: 'pin', 'Teléfono': 'phone', 'Papelería': 'file', Comida: 'coins', Otro: 'sliders' };

let mesActual = null;
let filtro = 'todos';   // 'todos' | 'gastos' | 'retiros' | id de un socio | 'sin' (retiros sin socio)
let periodo = 'mes';    // 'mes' | 'todo'

export function lista(app, _p, query) {
  const s = app.state;
  const hoy = today();
  if (query.mes) mesActual = query.mes;
  if (query.socio) {
    filtro = query.socio; periodo = 'todo';
    history.replaceState(history.state, '', '#/gastos'); // para que al cambiar de filtro no vuelva a este socio
  }
  const meses = [...new Set([monthKey(hoy), ...s.gastos.map((g) => monthKey(g.fecha))])].sort().reverse();
  if (!mesActual || !meses.includes(mesActual)) mesActual = monthKey(hoy);
  const main = app.shell({
    title: 'Gastos y retiros',
    back: '#/mas',
    tab: 'mas',
    fab: { label: 'Registrar', icon: 'plus', onClick: () => abrirGasto(app) },
  });
  const y = mesActual.slice(0, 4);
  const nombreSocio = (id) => s.socios.find((so) => so.id === id)?.nombre || 'Socio eliminado';
  const enPeriodo = (g) => periodo === 'todo' || monthKey(g.fecha) === mesActual;
  const delPeriodo = s.gastos.filter(enPeriodo);
  const retirosPeriodo = delPeriodo.filter((g) => g.tipo === 'retiro');
  const textoPeriodo = periodo === 'todo' ? 'desde el inicio' : `${fmonth(mesActual)} ${y}`;

  // Retiros por socio (del periodo elegido)
  const porSocio = new Map();
  for (const g of retirosPeriodo) {
    const k = g.socioId && s.socios.some((so) => so.id === g.socioId) ? g.socioId : 'sin';
    const x = porSocio.get(k) || { total: 0, n: 0 };
    x.total += g.valor; x.n++;
    porSocio.set(k, x);
  }
  const sociosConRetiro = s.socios.filter((so) => s.gastos.some((g) => g.tipo === 'retiro' && g.socioId === so.id));
  const haySinSocio = s.gastos.some((g) => g.tipo === 'retiro' && !(g.socioId && s.socios.some((so) => so.id === g.socioId)));
  const filtros = [['todos', 'Todos'], ['gastos', 'Solo gastos'], ['retiros', 'Solo retiros'],
    ...sociosConRetiro.map((so) => [so.id, so.nombre]), ...(haySinSocio ? [['sin', 'Retiros sin socio']] : [])];
  if (!filtros.some(([k]) => k === filtro)) filtro = 'todos';
  const esSocio = filtro !== 'todos' && filtro !== 'gastos' && filtro !== 'retiros';

  const pasa = (g) => filtro === 'todos' ? true
    : filtro === 'gastos' ? g.tipo !== 'retiro'
      : filtro === 'retiros' ? g.tipo === 'retiro'
        : filtro === 'sin' ? g.tipo === 'retiro' && !(g.socioId && s.socios.some((so) => so.id === g.socioId))
          : g.tipo === 'retiro' && g.socioId === filtro;
  const items = delPeriodo.filter(pasa).sort((a, b) => (b.fecha > a.fecha ? 1 : b.fecha < a.fecha ? -1 : (b.ts || 0) - (a.ts || 0)));
  const totalItems = items.reduce((a, g) => a + g.valor, 0);

  // Encabezado: ganancia neta del mes (vista general) o el total del socio elegido
  let cabecera = '';
  if (esSocio) {
    const nombre = filtro === 'sin' ? 'Retiros sin socio' : nombreSocio(filtro);
    const todoSocio = s.gastos.filter((g) => g.tipo === 'retiro' && (filtro === 'sin' ? !(g.socioId && s.socios.some((so) => so.id === g.socioId)) : g.socioId === filtro));
    const totalTodo = todoSocio.reduce((a, g) => a + g.valor, 0);
    const mesHoy = monthKey(hoy);
    const totalMesHoy = todoSocio.filter((g) => monthKey(g.fecha) === mesHoy).reduce((a, g) => a + g.valor, 0);
    cabecera = `<div class="hero">
      <div class="label">${filtro === 'sin' ? 'Retiros sin socio asignado' : `Ha sacado ${esc(nombre)}`} · ${esc(textoPeriodo)}</div>
      <div class="big num">${money(totalItems)}</div>
      <div class="split">
        <div><span>Retiros</span><b class="num">${items.length}</b></div>
        <div><span>${periodo === 'todo' ? `En ${fmonth(mesHoy)}` : 'Desde el inicio'}</span><b class="num">${money(periodo === 'todo' ? totalMesHoy : totalTodo)}</b></div>
      </div>
    </div>`;
  } else if (periodo === 'mes') {
    const porMes = gastosPorMes(s)[mesActual] || { gastos: 0, retiros: 0 };
    const ganancia = gananciaCobradaPorMes(s)[mesActual] || 0;
    const neta = ganancia - porMes.gastos;
    cabecera = `<div class="hero">
      <div class="label">Ganancia neta · ${fmonth(mesActual)} ${y}</div>
      <div class="big num">${money(neta)}</div>
      <div class="split">
        <div><span>Ganancia cobrada</span><b class="num">${money(ganancia)}</b></div>
        <div><span>Gastos</span><b class="num">− ${money(porMes.gastos)}</b></div>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="ico tone-violet">${icon('arrowOut', 'sm')}</div><div class="v num">${money(porMes.retiros)}</div><div class="l">Retiros de ganancia</div></div>
      <div class="kpi"><div class="ico tone-ok">${icon('wallet', 'sm')}</div><div class="v num">${money(neta - porMes.retiros)}</div><div class="l">Queda en el negocio</div></div>
    </div>`;
  } else {
    const totG = delPeriodo.filter((g) => g.tipo !== 'retiro').reduce((a, g) => a + g.valor, 0);
    const totR = retirosPeriodo.reduce((a, g) => a + g.valor, 0);
    cabecera = `<div class="kpis">
      <div class="kpi"><div class="ico tone-warn">${icon('cash', 'sm')}</div><div class="v num">${money(totG)}</div><div class="l">Gastos desde el inicio</div></div>
      <div class="kpi"><div class="ico tone-violet">${icon('arrowOut', 'sm')}</div><div class="v num">${money(totR)}</div><div class="l">Retiros desde el inicio</div></div>
    </div>`;
  }

  // Tarjeta "Retiros por socio" (en la vista general y en "Solo retiros")
  const tarjetaSocios = !esSocio && filtro !== 'gastos' && porSocio.size ? `<div class="card" data-por-socio>
      <div class="row between"><h3 style="margin:0">Retiros por socio</h3><span class="small muted">${esc(textoPeriodo)}</span></div>
      <div class="list" style="margin:10px 0 0;box-shadow:none;border:1px solid var(--border)">${[...porSocio.entries()].sort((a, b) => b[1].total - a[1].total).map(([k, x]) => `
        <div class="item" data-ver-socio="${k}" style="cursor:pointer">
          <div class="avatar tone-violet">${esc(k === 'sin' ? '?' : nombreSocio(k).slice(0, 1).toUpperCase())}</div>
          <div class="grow"><div class="t ellipsis">${esc(k === 'sin' ? 'Sin socio asignado' : nombreSocio(k))}</div><div class="s">${x.n} retiro${x.n === 1 ? '' : 's'} · toca para ver</div></div>
          <div class="end"><span class="amt num" style="color:var(--violet)">${money(x.total)}</span></div></div>`).join('')}</div>
      <p class="tiny muted" style="margin:8px 2px 0">Total retirado: <b>${money(retirosPeriodo.reduce((a, g) => a + g.valor, 0))}</b></p>
    </div>` : '';

  const fila = (g) => `
      <div class="item" data-id="${g.id}">
        <div class="avatar ${g.tipo === 'retiro' ? 'tone-violet' : 'tone-warn'}">${icon(g.tipo === 'retiro' ? 'arrowOut' : ICONO_CAT[g.categoria] || 'sliders', 'sm')}</div>
        <div class="grow"><div class="t ellipsis">${esc(g.tipo === 'retiro' ? `Retiro de ganancia${g.socioId && !esSocio ? ' · ' + nombreSocio(g.socioId) : ''}${g.deudaId ? ' (abono a su deuda)' : ''}` : g.categoria || 'Gasto')}</div>
          <div class="s ellipsis">${fdate(g.fecha)}${g.nota ? ' · ' + esc(g.nota) : ''}</div></div>
        <div class="end"><span class="amt num" style="color:${g.tipo === 'retiro' ? 'var(--violet)' : 'var(--danger)'}">− ${money(g.valor)}</span></div>
      </div>`;
  // En "todo el tiempo" la lista va agrupada por mes, con el subtotal de cada mes.
  let listaHtml;
  if (!items.length) {
    listaHtml = emptyState('cash', esSocio ? 'Sin retiros en este periodo' : 'Sin movimientos en este periodo', esSocio ? '' : 'Registra gasolina, recargas, papelería o lo que retiras de la ganancia.');
  } else if (periodo === 'todo') {
    const grupos = new Map();
    for (const g of items) { const k = monthKey(g.fecha); (grupos.get(k) || grupos.set(k, []).get(k)).push(g); }
    listaHtml = [...grupos.entries()].map(([k, gs]) => `<div class="section-title" style="margin-top:10px">${fmonth(k)} ${k.slice(0, 4)} <span class="muted">${money(gs.reduce((a, g) => a + g.valor, 0))}</span></div>
      <div class="list">${gs.map(fila).join('')}</div>`).join('');
  } else {
    listaHtml = `<div class="list">${items.map(fila).join('')}</div>`;
  }

  const tituloLista = filtro === 'gastos' ? 'Gastos' : filtro === 'retiros' || esSocio ? 'Retiros' : 'Movimientos';
  main.innerHTML = `
    <div class="seg" style="margin-bottom:10px">
      <button type="button" data-periodo="mes" class="${periodo === 'mes' ? 'on' : ''}">Por mes</button>
      <button type="button" data-periodo="todo" class="${periodo === 'todo' ? 'on' : ''}">Todo el tiempo</button>
    </div>
    ${periodo === 'mes' ? `<div class="chips">${meses.map((k) => `<button class="chip ${k === mesActual ? 'on' : ''}" data-mes="${k}">${fmonth(k)} ${k.slice(0, 4)}</button>`).join('')}</div>` : ''}
    <div class="chips" data-filtros>${filtros.map(([k, t]) => `<button class="chip ${k === filtro ? 'on' : ''}" data-filtro="${esc(k)}">${esc(t)}</button>`).join('')}</div>
    ${cabecera}
    ${tarjetaSocios}
    <div class="section-title">${tituloLista} ${periodo === 'mes' ? 'del mes' : ''} <span class="muted">${items.length}${items.length ? ` · ${money(totalItems)}` : ''}</span></div>
    ${listaHtml}
    <p class="tiny muted" style="margin:6px 4px">Los <b>gastos</b> se restan de la ganancia. Los <b>retiros</b> son lo que saca un socio de su ganancia: no son pérdida, se descuentan del disponible y de lo que le toca a ese socio en el reparto.</p>`;
  main.addEventListener('click', (e) => {
    const per = e.target.closest('[data-periodo]');
    if (per) { periodo = per.dataset.periodo; return app.refresh(); }
    const mes = e.target.closest('[data-mes]');
    if (mes) { mesActual = mes.dataset.mes; return app.refresh(); }
    const fl = e.target.closest('[data-filtro]');
    if (fl) { filtro = fl.dataset.filtro; return app.refresh(); }
    const vs = e.target.closest('[data-ver-socio]');
    if (vs) { filtro = vs.dataset.verSocio; window.scrollTo(0, 0); return app.refresh(); }
    const it = e.target.closest('[data-id]');
    if (it) abrirGasto(app, s.gastos.find((g) => g.id === it.dataset.id));
  });
}

/** Formulario para registrar o editar un gasto o retiro. */
export function abrirGasto(app, g = null, { tipo: tipoInicial = 'gasto' } = {}) {
  // Los retiros creados por un abono de un socio a su deuda se editan desde la ficha del socio.
  if (g?.deudaId) {
    toast('Este retiro es el abono de un socio a su deuda. Edítalo en Capital → el socio.', 'err');
    if (g.socioId) app.go(`#/socio/${g.socioId}`);
    return;
  }
  const tipo0 = g?.tipo || tipoInicial;
  sheet({
    title: g ? 'Editar movimiento' : 'Registrar gasto o retiro',
    ico: 'cash',
    tone: 'tone-warn',
    body: `<div class="field"><span class="lbl">Tipo</span>${segHtml('tipo', ['Gasto', 'Retiro de ganancia'], tipo0 === 'retiro' ? 'Retiro de ganancia' : 'Gasto')}</div>
      <div class="field" data-socio><label>¿Quién lo saca?</label><select name="socio"><option value="">— Sin asignar —</option>${app.state.socios
        .slice().sort((a, b) => (b.pctGanancia > 0) - (a.pctGanancia > 0) || a.nombre.localeCompare(b.nombre))
        .map((so) => `<option value="${so.id}" ${g?.socioId === so.id ? 'selected' : ''}>${esc(so.nombre)}${so.pctGanancia > 0 ? '' : ' (sin ganancia)'}</option>`).join('')}</select>
        <div class="hint">Se le descuenta a ese socio en el reparto de la ganancia del mes.</div></div>
      <div class="field" data-cat><span class="lbl">Categoría</span>${segHtml('categoria', CATEGORIAS_GASTO, g?.categoria || 'Transporte', 'wrap')}</div>
      ${moneyField('valor', 'Valor', g?.valor || '')}
      ${field('Fecha', `<input type="date" name="fecha" value="${g?.fecha || today()}">`)}
      ${field('Nota', `<input name="nota" value="${esc(g?.nota || '')}" placeholder="Ej: gasolina moto, recarga…">`)}
      <button class="btn primary block" data-ok>${icon('check', 'sm')} Guardar</button>
      ${g ? `<div style="height:10px"></div><button class="btn danger block" data-del>${icon('trash', 'sm')} Eliminar</button>` : ''}`,
    onMount(el, api) {
      const cat = $('[data-cat]', el);
      const soc = $('[data-socio]', el);
      const syncCat = () => {
        const gasto = segValue(el, 'tipo') === 'Gasto';
        cat.classList.toggle('hidden', !gasto);
        soc.classList.toggle('hidden', gasto);
      };
      $('[data-seg=tipo]', el).addEventListener('change', syncCat);
      syncCat();
      $('[data-ok]', el).onclick = async () => {
        const valor = parseMoney($('[name=valor]', el).value);
        if (!(valor > 0)) return toast('Escribe el valor', 'err');
        const esRetiro = segValue(el, 'tipo') !== 'Gasto';
        const socioId = esRetiro ? $('[name=socio]', el).value || null : null;
        if (esRetiro && !socioId && app.state.socios.some((so) => so.pctGanancia > 0)) return toast('Elige quién saca el dinero', 'err');
        const datos = {
          socioId,
          tipo: esRetiro ? 'retiro' : 'gasto',
          categoria: esRetiro ? '' : segValue(el, 'categoria'),
          valor,
          fecha: $('[name=fecha]', el).value || today(),
          nota: $('[name=nota]', el).value.trim(),
        };
        if (g) Object.assign(g, datos);
        else app.state.gastos.push({ id: uid(), ts: Date.now(), ...datos });
        await app.save();
        api.close();
        toast(esRetiro ? 'Retiro registrado' : 'Gasto registrado');
        afterLayers(() => app.refresh());
      };
      $('[data-del]', el)?.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '¿Eliminar?', text: 'Se borrará este movimiento.', ok: 'Eliminar', danger: true }))) return;
        app.state.gastos = app.state.gastos.filter((x) => x !== g);
        await app.save();
        api.close();
        toast('Eliminado');
        afterLayers(() => app.refresh());
      });
    },
  });
}
