// Lógica de negocio: plan de cuotas, saldo, estado, intereses adicionales, ganancias y proyecciones.
//
// Un préstamo guarda sus condiciones iniciales y una lista de movimientos (p.movs):
//   pago             { valor }                       → resta al saldo
//   interes          { valor, pct, base }            → interés sobre interés: suma al saldo
//   interes_omitido  { }                             → el usuario decidió no aplicar el interés que tocaba
//   ajuste           { valor (+/-) }                 → corrección manual del saldo
//   renovacion       { valor, interesPagado, abonoCapital, ciclo:{inicio?,tasa,nCuotas,valorCuota,modalidad,cobraDomingos} }
//                    → el cliente paga interés + abono a capital; el saldo que queda pasa a ser el capital
//                      de un ciclo nuevo y se le calcula de nuevo el interés y las cuotas.
import { addDays, addMonths, isSunday, diffDays, today, monthKey, sum } from './utils.js';

export const MODALIDADES = ['Diario', 'Semanal', 'Quincenal', 'Mensual'];
export const CUOTAS_DEFECTO = { Diario: 30, Semanal: 4, Quincenal: 2, Mensual: 1 };

export const ESTADOS = {
  al_dia: { txt: 'Al día', cls: 'b-ok' },
  hoy: { txt: 'Cobra hoy', cls: 'b-info' },
  atrasado: { txt: 'Atrasado', cls: 'b-warn' },
  vencido: { txt: 'Plazo vencido', cls: 'b-danger' },
  pagado: { txt: 'Pagado', cls: 'b-muted' },
  anulado: { txt: 'Anulado', cls: 'b-muted' },
};

export const interesDe = (capital, tasa) => Math.round((capital * tasa) / 100);

/** Cuota sugerida: total / n, redondeada hacia arriba a múltiplos de 100. */
export function cuotaSugerida(capital, tasa, n, interes) {
  const total = capital + (interes ?? interesDe(capital, tasa));
  if (!n || n < 1) return total;
  const c = total / n;
  return total >= 10000 ? Math.ceil(c / 100) * 100 : Math.ceil(c);
}

/** Fechas de cobro a partir de la fecha de inicio (la primera cuota es un periodo después). */
export function generarFechas(inicio, modalidad, n, cobraDomingos = true) {
  const out = [];
  n = Math.min(Math.max(0, n | 0), 3000);
  if (modalidad === 'Diario') {
    let d = inicio;
    while (out.length < n) {
      d = addDays(d, 1);
      if (!cobraDomingos && isSunday(d)) continue;
      out.push(d);
    }
    return out;
  }
  for (let i = 1; i <= n; i++) {
    let d = modalidad === 'Semanal' ? addDays(inicio, 7 * i)
      : modalidad === 'Quincenal' ? addDays(inicio, 15 * i)
      : addMonths(inicio, i);
    if (!cobraDomingos && isSunday(d)) d = addDays(d, 1);
    out.push(d);
  }
  return out;
}

const ordenMovs = (a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : (a.ts || 0) - (b.ts || 0));

/** Fecha en que toca el interés adicional número k (0 = al día siguiente de vencer el plazo; luego cada mes). */
export function fechaInteresAdicional(fechaFin, k) {
  return addDays(k === 0 ? fechaFin : addMonths(fechaFin, k), 1);
}

/** Calcula todo lo de un préstamo a la fecha `hoy`. */
export function calcular(p, hoy = today(), cfg = {}) {
  const movs = [...(p.movs || [])].sort(ordenMovs);
  const mkCiclo = (inicio, capital, d, ref) => {
    // interesFijo: interés redondeado a mano en una renovación (si no, sale del porcentaje).
    const interes = d.interesFijo != null ? Math.max(0, Math.round(d.interesFijo)) : interesDe(capital, d.tasa);
    return {
      inicio, capital, tasa: d.tasa, nCuotas: d.nCuotas, valorCuota: d.valorCuota,
      modalidad: d.modalidad, cobraDomingos: d.cobraDomingos !== false,
      interes, total: capital + interes, ref, pagado: 0, extra: 0, decisiones: 0,
    };
  };
  const ciclos = [mkCiclo(p.fecha, p.capital, p, null)];
  let saldo = ciclos[0].total;
  let pagado = 0, adicionales = 0, ajustes = 0;
  const lineas = [{ fecha: p.fecha, tipo: 'prestamo', cargo: saldo, saldo, nota: p.interesFijo != null
    ? `Préstamo: capital + interés ${ciclos[0].interes.toLocaleString('es-CO')} (redondeado)`
    : `Préstamo: capital + ${p.tasa}% interés` }];

  for (const m of movs) {
    const c = ciclos[ciclos.length - 1];
    const v = Math.round(m.valor || 0);
    if (m.tipo === 'pago') {
      saldo -= v; pagado += v; c.pagado += v;
      lineas.push({ fecha: m.fecha, tipo: 'pago', abono: v, saldo, nota: m.nota, mov: m });
    } else if (m.tipo === 'interes') {
      saldo += v; adicionales += v; c.extra += v; c.decisiones++;
      lineas.push({ fecha: m.fecha, tipo: 'interes', cargo: v, saldo, nota: m.nota || `Interés adicional ${m.pct ?? ''}%`, mov: m });
    } else if (m.tipo === 'interes_omitido') {
      c.decisiones++;
      lineas.push({ fecha: m.fecha, tipo: 'interes_omitido', saldo, nota: m.nota || 'Interés adicional no aplicado', mov: m, oculto: true });
    } else if (m.tipo === 'ajuste') {
      saldo += v; ajustes += v; c.extra += v;
      lineas.push({ fecha: m.fecha, tipo: 'ajuste', [v >= 0 ? 'cargo' : 'abono']: Math.abs(v), saldo, nota: m.nota || 'Ajuste', mov: m });
    } else if (m.tipo === 'renovacion') {
      saldo -= v; pagado += v; c.pagado += v;
      lineas.push({ fecha: m.fecha, tipo: 'pago', abono: v, saldo, nota: 'Pago de interés + abono a capital', mov: m });
      // El nuevo periodo cuenta desde ciclo.inicio (fecha fija, normalmente el fin del plazo anterior) o desde el pago.
      const nc = mkCiclo(m.ciclo?.inicio || m.fecha, Math.max(0, saldo), m.ciclo || p, m);
      ciclos.push(nc);
      saldo = nc.total;
      lineas.push({ fecha: m.fecha, tipo: 'renovacion', cargo: nc.interes, saldo, nota: m.ciclo?.interesFijo != null
        ? `Nuevo capital ${nc.capital.toLocaleString('es-CO')} + interés ${nc.interes.toLocaleString('es-CO')} (redondeado)`
        : `Nuevo capital ${nc.capital.toLocaleString('es-CO')} + ${nc.tasa}% interés`, mov: m });
    }
  }

  if (p.cartonEliminado) colapsarCarton(lineas);

  const c = ciclos[ciclos.length - 1];
  const vc = Math.max(1, Math.round(c.valorCuota || c.total));
  const totalCiclo = c.total + c.extra;
  const fechasPlan = generarFechas(c.inicio, c.modalidad, c.nCuotas, c.cobraDomingos);
  const fechaFin = fechasPlan[fechasPlan.length - 1] || c.inicio;
  // Si el saldo creció (intereses adicionales) el plan sigue con la misma cuota y la misma frecuencia.
  const nTotal = Math.max(c.nCuotas, Math.ceil(totalCiclo / vc));
  const fechas = nTotal > fechasPlan.length ? generarFechas(c.inicio, c.modalidad, nTotal, c.cobraDomingos) : fechasPlan;

  const anulado = p.estado === 'anulado';
  const activo = !anulado && saldo > 0;
  const debidas = fechas.filter((f) => f <= hoy).length;
  const esperado = Math.min(debidas * vc, totalCiclo);
  const atraso = activo ? Math.max(0, Math.min(saldo, esperado - c.pagado)) : 0;
  const cubiertas = Math.min(fechas.length, Math.floor(Math.max(0, c.pagado) / vc));
  const proxima = activo ? (fechas[cubiertas] || fechas[fechas.length - 1]) : null;
  const diasMora = activo && proxima && proxima < hoy ? diffDays(hoy, proxima) : 0;
  const vencido = activo && hoy > fechaFin;

  let estado = 'al_dia';
  if (anulado) estado = 'anulado';
  else if (saldo <= 0) estado = 'pagado';
  else if (vencido) estado = 'vencido';
  else if (diasMora > 0) estado = 'atrasado';
  else if (proxima === hoy) estado = 'hoy';

  // Interés sobre interés: al vencer el plazo y luego cada mes, mientras siga debiendo.
  let interesPendiente = null;
  if (vencido) {
    let vencimientos = 0;
    for (let k = 0; k < 600; k++) {
      if (fechaInteresAdicional(fechaFin, k) > hoy) break;
      vencimientos++;
    }
    if (vencimientos > c.decisiones) {
      const pct = cfg.tasaAdicional ?? 20;
      interesPendiente = {
        numero: c.decisiones + 1,
        fecha: fechaInteresAdicional(fechaFin, c.decisiones),
        base: saldo,
        pct,
        valor: interesDe(saldo, pct),
        pendientes: vencimientos - c.decisiones,
      };
    }
  }

  // Lo que cobra hoy: lo atrasado + la cuota de hoy (ya incluida en "atraso" porque vence <= hoy).
  const aCobrarHoy = atraso;
  const cuotaSugeridaHoy = activo ? Math.min(saldo, atraso > 0 ? atraso : vc) : 0;

  // Los pagos se aplican primero al capital del ciclo actual (como el Excel: ganancia = pagado - capital).
  const capitalPendiente = activo ? Math.min(p.capital, Math.max(0, c.capital - c.pagado)) : 0;
  const gananciaCobrada = anulado ? 0 : Math.max(0, pagado - (p.capital - capitalPendiente));
  const interesesPactados = anulado ? 0 : sum(ciclos, (x) => x.interes) + adicionales;

  return {
    p, ciclos, ciclo: c, lineas, saldo: Math.max(0, saldo), saldoReal: saldo,
    pagado, adicionales, ajustes, totalCiclo, valorCuota: vc,
    fechas, fechasPlan, fechaFin, debidas, cubiertas, atraso, aCobrarHoy, cuotaSugeridaHoy,
    proxima, diasMora, vencido, estado, activo, interesPendiente,
    // Días que faltan para el fin del plazo (null si no está activo o el plazo ya llegó).
    diasParaVencer: activo && hoy < fechaFin ? diffDays(fechaFin, hoy) : null,
    capitalPendiente, gananciaCobrada, interesesPactados,
    progreso: pagado + Math.max(0, saldo) > 0 ? pagado / (pagado + Math.max(0, saldo)) : 1,
  };
}

/** Lo que se espera cobrar por día entre `desde` y `hasta` (incluye lo atrasado en `desde`). */
export function proyeccion(calc, desde, hasta) {
  const out = {};
  if (!calc.activo) return out;
  const { fechas, valorCuota: vc, totalCiclo, ciclo, saldo } = calc;
  let restante = saldo;
  if (calc.atraso > 0) {
    out[desde] = Math.min(restante, calc.atraso);
    restante -= out[desde];
  }
  let acumuladoPrevio = Math.min(fechas.filter((f) => f <= desde).length * vc, totalCiclo);
  for (const f of fechas) {
    if (f <= desde) continue;
    if (f > hasta || restante <= 0) break;
    const acum = Math.min(fechas.filter((x) => x <= f).length * vc, totalCiclo);
    let monto = acum - Math.max(acumuladoPrevio, ciclo.pagado);
    acumuladoPrevio = Math.max(acumuladoPrevio, acum);
    if (monto <= 0) continue;
    monto = Math.min(monto, restante);
    out[f] = (out[f] || 0) + monto;
    restante -= monto;
  }
  return out;
}

// ---- Plazos por vencer ----
/** Días de anticipación para avisar de los plazos por vencer (Ajustes; 7 por defecto). */
export const diasPorVencer = (cfg) => Math.min(90, Math.max(1, parseInt(cfg?.diasPorVencer, 10) || 7));

/** Préstamos activos cuyo plazo se cumple en los próximos `dias` días (sin contar hoy), del más cercano al más lejano. */
export function porVencer(calcs, dias) {
  return calcs
    .filter((c) => c.diasParaVencer != null && c.diasParaVencer <= dias)
    .sort((a, b) => a.diasParaVencer - b.diasParaVencer || b.saldo - a.saldo);
}

/**
 * Lo que paga el cliente si solo paga los intereses del periodo (renovación con abono 0).
 * Solo aplica a Quincenal y Mensual, que es donde se acostumbra. null si no aplica.
 */
export function interesSolo(c) {
  if (!c.activo || !['Quincenal', 'Mensual'].includes(c.ciclo.modalidad)) return null;
  const v = Math.min(c.saldo, c.ciclo.interes + Math.max(0, c.ciclo.extra));
  return v > 0 && v < c.saldo ? v : null;
}

/** Resumen general de la cartera y el capital. */
export function resumenGeneral(state, hoy = today()) {
  const calcs = state.prestamos.map((p) => calcular(p, hoy, state.config));
  const activos = calcs.filter((c) => c.activo);
  const pagosHoy = [];
  for (const c of calcs) {
    for (const m of c.p.movs || []) {
      if ((m.tipo === 'pago' || m.tipo === 'renovacion') && m.fecha === hoy && !esResumenCarton(m)) pagosHoy.push(m);
    }
  }
  const capitalBase = sum(state.socios, (s) => saldoSocio(s));
  // Lo que los socios le deben al negocio: es dinero que salió de la caja.
  const deudaSocios = sum(state.socios, (s) => saldoDeudaSocio(s));
  const enCalle = sum(activos, (c) => c.capitalPendiente);
  const gastos = sum((state.gastos || []).filter((g) => g.tipo !== 'retiro'), (g) => g.valor);
  const retiros = sum((state.gastos || []).filter((g) => g.tipo === 'retiro'), (g) => g.valor);
  // Como la hoja GANANCIAS del Excel: intereses de cada préstamo + adicionales.
  const vigentes = calcs.filter((c) => c.p.estado !== 'anulado');
  const interesesPrestamos = sum(vigentes, (c) => sum(c.ciclos, (x) => x.interes));
  // Adicionales históricos del Excel (detallados) + el valor único que se pudo poner a mano antes de la v1.5.0.
  const adicionalesAnteriores = sum(state.adicionalesHist || [], (a) => Math.round(Number(a.valor) || 0)) + Math.round(Number(state.config?.adicionalesAnteriores) || 0);
  const adicionales = sum(vigentes, (c) => c.adicionales) + adicionalesAnteriores;
  // Los adicionales anteriores (del Excel) ya se cobraron: cuentan como ganancia cobrada y entran al disponible.
  const gananciaCobrada = sum(calcs, (c) => c.gananciaCobrada) + adicionalesAnteriores;
  // Cuadres de caja: diferencia entre lo que había de verdad y lo que calculaba la app (p. ej. ganancias
  // repartidas antes de usar la app, o retiros que no se anotaron). Solo corrigen la caja, no la ganancia.
  const ajusteCaja = sum(state.ajustesCaja || [], (a) => Math.round(Number(a.valor) || 0));
  const disponible = capitalBase + gananciaCobrada - enCalle - gastos - retiros - deudaSocios + ajusteCaja;
  const pendientesTr = transferencias(state, hoy).filter((t) => t.pendiente);
  const porRetirar = sum(pendientesTr, (t) => t.m.valor);
  return {
    interesesPrestamos,
    adicionales,
    adicionalesAnteriores,
    gananciaTotal: interesesPrestamos + adicionales,
    gananciaMasCapital: capitalBase + interesesPrestamos + adicionales,
    gastos,
    retiros,
    calcs,
    activos,
    porCobrar: sum(activos, (c) => c.saldo),
    enCalle,
    // Total deuda por cobrar = capital prestado sin recuperar (enCalle) + intereses por cobrar.
    interesesPorCobrar: sum(activos, (c) => c.saldo) - enCalle,
    aCobrarHoy: sum(activos, (c) => c.aCobrarHoy),
    cobradoHoy: sum(pagosHoy, (m) => m.valor),
    nCobrarHoy: activos.filter((c) => c.aCobrarHoy > 0).length,
    atrasados: activos.filter((c) => c.estado === 'atrasado' || c.estado === 'vencido'),
    interesesPendientes: activos.filter((c) => c.interesPendiente),
    porVencer: porVencer(activos, diasPorVencer(state.config)),
    gananciaCobrada,
    gananciaPactada: sum(calcs, (c) => c.interesesPactados),
    capitalBase,
    deudaSocios,
    ajusteCaja,
    disponible,
    // Pagos que llegaron por transferencia y siguen en la cuenta (Nequi, banco…): son parte del disponible.
    porRetirar,
    nPorRetirar: pendientesTr.length,
    enEfectivo: disponible - porRetirar,
  };
}

// ---- Gastos y retiros de ganancia ----
export const CATEGORIAS_GASTO = ['Transporte', 'Teléfono', 'Papelería', 'Comida', 'Otro'];

/** Suma de gastos y de retiros por mes: { 'AAAA-MM': { gastos, retiros } } */
export function gastosPorMes(state) {
  const out = {};
  for (const g of state.gastos || []) {
    const k = monthKey(g.fecha);
    out[k] ||= { gastos: 0, retiros: 0 };
    out[k][g.tipo === 'retiro' ? 'retiros' : 'gastos'] += g.valor || 0;
  }
  return out;
}

/**
 * Ganancia cobrada por mes: en cada préstamo los pagos cubren primero el capital y lo que pasa
 * del capital es ganancia, en la fecha de ese pago. En una renovación, lo que no baja el capital
 * (por ejemplo, cuando el cliente solo paga los intereses) es ganancia de ese mes.
 * Se calcula igual que `calcular().gananciaCobrada`, así que la suma de los meses da el total.
 */
export function gananciaCobradaPorMes(state) {
  const out = {};
  for (const p of state.prestamos) {
    if (p.estado === 'anulado') continue;
    const movs = [...(p.movs || [])].sort(ordenMovs);
    const conRenovacion = movs.some((m) => m.tipo === 'renovacion');
    let acum = 0, antes = 0;
    movs.forEach((m, i) => {
      if (m.tipo !== 'pago' && m.tipo !== 'renovacion') return;
      let g;
      if (conRenovacion) {
        const total = calcular({ ...p, movs: movs.slice(0, i + 1) }, m.fecha).gananciaCobrada;
        g = total - antes;
        antes = total;
      } else {
        const prev = Math.max(0, acum - p.capital);
        acum += m.valor || 0;
        g = Math.max(0, acum - p.capital) - prev;
      }
      if (g) out[monthKey(m.fecha)] = (out[monthKey(m.fecha)] || 0) + g;
    });
  }
  return out;
}

// ---- Calificación del cliente ----
export const CALIFICACIONES = {
  bueno: { txt: 'Buen pagador', emoji: '🟢', cls: 'b-ok' },
  regular: { txt: 'Regular', emoji: '🟡', cls: 'b-warn' },
  malo: { txt: 'Mal pagador', emoji: '🔴', cls: 'b-danger' },
  nuevo: { txt: 'Sin historial', emoji: '⚪', cls: 'b-muted' },
};

/** Califica a un cliente con sus préstamos ya calculados. Devuelve nivel y motivos. */
export function calificarCliente(calcs, cfg = {}, hoy = today()) {
  const alerta = cfg.alertaMora || 5;
  const motivos = [];
  let nivel = 0; // 0 sin problemas, 2 regular, 3 malo
  const subir = (n, motivo) => { nivel = Math.max(nivel, n); motivos.push(motivo); };
  const validos = calcs.filter((c) => c.p.estado !== 'anulado');
  let pagados = 0;
  for (const c of validos) {
    const id = `Préstamo #${c.p.id}`;
    const adic = (c.p.movs || []).reduce((n, m) => (m.tipo === 'interes' ? n + (m.resumen ? m.adicionales || 0 : 1) : n), 0);
    if (c.activo) {
      const diasVencido = c.vencido ? diffDays(hoy, c.fechaFin) : 0;
      if (c.diasMora >= 30 || diasVencido > 30) subir(3, `${id}: ${c.diasMora} días de mora${c.vencido ? ', plazo vencido' : ''}`);
      else if (c.vencido) subir(2, `${id}: plazo vencido hace ${diasVencido} días`);
      else if (c.diasMora >= alerta) subir(2, `${id}: ${c.diasMora} días de mora`);
    } else if (c.estado === 'pagado') {
      pagados++;
      const fechas = (c.p.movs || []).filter((m) => m.tipo === 'pago' || m.tipo === 'renovacion').map((m) => m.fecha).sort();
      const extra = fechas.length ? diffDays(fechas[fechas.length - 1], c.fechaFin) : 0;
      if (extra > 15) subir(2, `${id}: terminó de pagar ${extra} días después del plazo`);
      else if (extra > alerta) subir(2, `${id}: terminó ${extra} días tarde`);
    }
    if (adic >= 2) subir(3, `${id}: ${adic} intereses adicionales por atraso`);
    else if (adic === 1) subir(2, `${id}: se le cobró interés adicional`);
  }
  // Varios préstamos terminados muy tarde también es mala señal
  if (motivos.filter((m) => m.includes('días después del plazo')).length >= 2) nivel = 3;
  let clave = nivel === 3 ? 'malo' : nivel === 2 ? 'regular' : pagados > 0 ? 'bueno' : 'nuevo';
  if (clave === 'bueno') motivos.push(`Pagó ${pagados} préstamo${pagados > 1 ? 's' : ''} sin problemas`);
  if (clave === 'nuevo' && validos.length) motivos.push('Aún no termina ningún préstamo; va al día');
  return { nivel: clave, ...CALIFICACIONES[clave], motivos, pagados };
}

/** Ganancia pactada por mes (interés al prestar o renovar + intereses adicionales), como la hoja GANANCIAS. */
export function gananciaPorMes(calcs) {
  const out = {};
  for (const c of calcs) {
    if (c.p.estado === 'anulado') continue;
    for (const ci of c.ciclos) {
      const f = ci.ref ? ci.ref.fecha : ci.inicio; // el interés de una renovación se registra el día en que se hizo
      out[monthKey(f)] = (out[monthKey(f)] || 0) + ci.interes;
    }
    for (const m of c.p.movs || []) if (m.tipo === 'interes') out[monthKey(m.fecha)] = (out[monthKey(m.fecha)] || 0) + (m.valor || 0);
  }
  return out;
}

/** Cobros (pagos recibidos) por día. */
export function cobrosPorDia(state) {
  const out = {};
  for (const p of state.prestamos) {
    if (p.estado === 'anulado') continue;
    for (const m of p.movs || []) {
      if (m.tipo === 'pago' || m.tipo === 'renovacion') out[m.fecha] = (out[m.fecha] || 0) + (m.valor || 0);
    }
  }
  return out;
}

/** Préstamos (capital) entregados por mes. */
export function prestadoPorMes(state) {
  const out = {};
  for (const p of state.prestamos) {
    if (p.estado === 'anulado') continue;
    out[monthKey(p.fecha)] = (out[monthKey(p.fecha)] || 0) + p.capital;
  }
  return out;
}

// ---- Eliminar cartón de un préstamo pagado ----
// ---- Pagos por transferencia ----
export const esTransferencia = (m) => m?.medio === 'transferencia';
/**
 * Pagos de clientes que llegaron por transferencia (pagos e "interés + abono").
 * pendiente = todavía no se ha sacado de la cuenta. Con `hasta`, se ve como estaba ese día.
 */
export function transferencias(state, hasta = null) {
  const out = [];
  for (const p of state.prestamos || []) {
    if (p.estado === 'anulado') continue;
    for (const m of p.movs || []) {
      if ((m.tipo !== 'pago' && m.tipo !== 'renovacion') || !esTransferencia(m)) continue;
      if (hasta && m.fecha > hasta) continue;
      out.push({ p, m, pendiente: !m.retirado || (hasta != null && m.retirado > hasta) });
    }
  }
  return out.sort((a, b) => (a.m.fecha < b.m.fecha ? 1 : a.m.fecha > b.m.fecha ? -1 : (b.m.ts || 0) - (a.m.ts || 0)));
}

/** ¿Se puede eliminar el cartón? Solo préstamos pagados que aún tienen el detalle de abonos. */
export function puedeEliminarCarton(c) {
  // Con un solo movimiento (p. ej. el historial importado del Excel) no hay detalle que borrar.
  return c.estado === 'pagado' && !c.p.cartonEliminado && (c.p.movs || []).length > 1;
}

/**
 * Borra el detalle de abonos de un préstamo pagado y deja un resumen que conserva la ganancia
 * (como la hoja GANANCIAS): un solo pago por el total y, si hubo, los intereses adicionales en una línea.
 */
export function eliminarCarton(p, c, hoy = today()) {
  const fechas = (p.movs || []).filter((m) => m.tipo === 'pago' || m.tipo === 'renovacion').map((m) => m.fecha).sort();
  const fechaPago = fechas[fechas.length - 1] || p.fecha;
  const n = (p.movs || []).length;
  // Vuelve a las condiciones iniciales del préstamo (el ciclo 0) y resume lo demás
  const base = c.ciclos[0].total;
  const extra = c.pagado - base;
  const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const movs = [];
  // Si el cartón tenía intereses adicionales, se conserva cuántos (para la calificación del cliente).
  const adicionales = (p.movs || []).filter((m) => m.tipo === 'interes' && !m.resumen).length;
  if (extra > 0) movs.push({ id: id(), ts: 1, tipo: 'interes', resumen: true, adicionales, fecha: fechaPago, valor: extra, nota: 'Intereses adicionales y renovaciones (resumen)' });
  if (extra < 0) movs.push({ id: id(), ts: 1, tipo: 'ajuste', resumen: true, fecha: fechaPago, valor: extra, nota: 'Descuentos (resumen)' });
  // Las transferencias que aún no se sacan de la cuenta se conservan: siguen en la lista "por retirar".
  const esPago = (m) => m.tipo === 'pago' || m.tipo === 'renovacion';
  const pendTr = (p.movs || []).filter((m) => esPago(m) && esTransferencia(m) && !m.retirado)
    .map((m) => ({ id: m.id, ts: 3, tipo: 'pago', fecha: m.fecha, valor: m.valor, medio: 'transferencia', ...(m.cuenta ? { cuenta: m.cuenta } : {}), nota: 'Transferencia (por retirar)' }));
  // Los demás pagos quedan como UN pago por día (y por medio), marcados carton: true. En el préstamo se ven
  // como una sola línea "Pagó todo", pero el cierre del día y los informes siguen sumando lo de cada fecha.
  const grupos = new Map();
  for (const m of (p.movs || []).filter((x) => esPago(x) && !(esTransferencia(x) && !x.retirado))) {
    const tr = esTransferencia(m);
    const k = [m.fecha, tr ? 't' : 'e', tr ? m.cuenta || '' : '', tr ? m.retirado || '' : ''].join('|');
    const g = grupos.get(k) || { fecha: m.fecha, valor: 0, n: 0, tr, cuenta: m.cuenta, retirado: m.retirado };
    g.valor += Math.round(m.valor || 0); g.n++;
    grupos.set(k, g);
  }
  const porDia = [...grupos.values()].sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0))
    .map((g) => ({ id: id(), ts: 2, tipo: 'pago', carton: true, fecha: g.fecha, valor: g.valor, nota: g.n > 1 ? `${g.n} pagos` : '',
      ...(g.tr ? { medio: 'transferencia', ...(g.cuenta ? { cuenta: g.cuenta } : {}), ...(g.retirado ? { retirado: g.retirado } : {}) } : {}) }));
  const resto = c.pagado - sum(pendTr, (m) => m.valor);
  if (sum(porDia, (m) => m.valor) === resto) movs.push(...porDia.filter((m) => m.valor > 0));
  else if (resto > 0) movs.push({ id: id(), ts: 2, tipo: 'pago', fecha: fechaPago, valor: resto, nota: 'Pagó todo (cartón eliminado)' });
  movs.push(...pendTr);
  p.movs = movs;
  p.cartonEliminado = { fecha: hoy, movimientos: n };
  return p;
}

/**
 * Pago-resumen de un cartón eliminado ANTES de la v1.19.1: un solo pago con el total del préstamo en la fecha
 * del último pago. No es lo que se cobró ese día, así que el cierre del día no lo suma. También son resumen
 * los "Pagos anteriores" que quedan al separar el pago del día (separarPagoDelDia).
 */
export const esResumenCarton = (m) => m?.tipo === 'pago' && (m.resumen === true || (!m.carton && m.nota === 'Pagó todo (cartón eliminado)'));

/** Corrige un resumen viejo: valorDia es lo que el cliente pagó ese día; el resto queda como "Pagos anteriores". */
export function separarPagoDelDia(p, m, valorDia) {
  const v = Math.round(valorDia || 0);
  if (!(v > 0) || !esResumenCarton(m) || m.resumen) return false;
  if (v < m.valor) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    p.movs.push({ id, ts: (m.ts || 2) - 0.5, tipo: 'pago', carton: true, resumen: true, fecha: m.fecha, valor: m.valor - v, nota: 'Pagos anteriores (resumen)' });
  }
  m.valor = Math.min(v, m.valor);
  m.carton = true;
  m.nota = 'Pago del día';
  return true;
}

/** En un cartón eliminado, junta las líneas de pago (carton: true) en una sola para mostrarla. */
function colapsarCarton(lineas) {
  const cl = lineas.filter((l) => l.tipo === 'pago' && l.mov?.carton);
  if (cl.length < 2) return;
  const ult = cl[cl.length - 1];
  const dias = new Set(cl.map((l) => l.fecha)).size;
  const fila = { fecha: ult.fecha, tipo: 'pago', abono: sum(cl, (l) => l.abono), saldo: 0, carton: true, pagos: cl.map((l) => l.mov),
    nota: `Pagó todo (cartón eliminado) · ${dias} día${dias === 1 ? '' : 's'} de pago` };
  const resto = lineas.filter((l) => !cl.includes(l));
  const i = resto.findIndex((l) => l.fecha > ult.fecha);
  resto.splice(i < 0 ? resto.length : i, 0, fila);
  // Resta recalculada en el orden que se muestra
  let saldo = 0;
  for (const l of resto) {
    if (l.tipo === 'renovacion') { saldo = l.saldo; continue; }
    saldo += (l.cargo || 0) - (l.abono || 0);
    l.saldo = saldo;
  }
  lineas.splice(0, lineas.length, ...resto);
}

// ---- Capital de socios ----
export function movsSocio(s) {
  const movs = [...(s.movs || [])].sort(ordenMovs);
  let saldo = 0;
  return movs.map((m) => {
    saldo += m.tipo === 'retiro' ? -m.valor : m.valor;
    return { ...m, saldo };
  });
}
export const saldoSocio = (s) => sum(s.movs || [], (m) => (m.tipo === 'retiro' ? -m.valor : m.valor));

// ---- Deudas de los socios con el negocio (préstamos sin interés) ----
// socio.deudas = [{ id, ts, fecha, tipo: 'prestamo' | 'abono', valor, origen?: 'caja' | 'aporte' | 'ganancia', nota, enlace? }]
//   prestamo          → sale dinero de la caja y sube su deuda.
//   abono 'caja'      → paga en efectivo: entra a la caja y baja su deuda.
//   abono 'aporte'    → se descuenta de su capital: crea un retiro en socio.movs (enlace = id de ese retiro).
//                       La caja no cambia: el dinero ya había salido cuando se le prestó.
//   abono 'ganancia'  → se descuenta de su parte de la ganancia: crea un retiro de ganancia en state.gastos
//                       con su socioId (enlace = id de ese gasto). La caja no cambia y en el reparto le toca menos.
export const ORIGEN_ABONO = {
  caja: 'Pagó en efectivo (entra a la caja)',
  aporte: 'Descontado de su aporte (capital)',
  ganancia: 'Descontado de su ganancia',
};
export const saldoDeudaSocio = (s) => sum(s.deudas || [], (d) => (d.tipo === 'prestamo' ? d.valor : -d.valor));
export function movsDeudaSocio(s) {
  let saldo = 0;
  return [...(s.deudas || [])].sort(ordenMovs).map((d) => {
    saldo += d.tipo === 'prestamo' ? d.valor : -d.valor;
    return { ...d, saldo };
  });
}
/** Efecto de un movimiento de deuda de socio en la caja (+ entra, − sale). */
export const efectoCajaDeuda = (d) => (d.tipo === 'prestamo' ? -d.valor : d.origen === 'caja' ? d.valor : 0);

/**
 * Adicionales históricos del Excel (sin fecha, ya cobrados): todavía no se habían repartido entre los socios.
 * Se suman a la ganancia a repartir del mes config.mesAdicionalesHist ('AAAA-MM').
 */
export const adicionalesHistTotal = (state) => sum(state.adicionalesHist || [], (a) => Math.round(Number(a.valor) || 0))
  + Math.round(Number(state.config?.adicionalesAnteriores) || 0);
export const mesAdicionalesHist = (state) => state.config?.mesAdicionalesHist || null;

/** Copia del estado con lo registrado hasta una fecha (incluida). Sirve para saber cómo estaba la caja ese día. */
export function estadoAl(state, corte) {
  return {
    ...state,
    prestamos: state.prestamos.filter((p) => p.fecha <= corte).map((p) => ({ ...p, movs: (p.movs || []).filter((m) => m.fecha <= corte) })),
    socios: state.socios.map((s) => ({ ...s, movs: (s.movs || []).filter((m) => m.fecha <= corte), deudas: (s.deudas || []).filter((d) => d.fecha <= corte) })),
    gastos: (state.gastos || []).filter((g) => g.fecha <= corte),
    ajustesCaja: (state.ajustesCaja || []).filter((a) => a.fecha <= corte),
  };
}

// ---- Informe mensual para socios ----
/**
 * Resumen de un mes ('AAAA-MM'): lo que pasó en el mes y cómo quedó todo al cierre
 * (último día del mes, o hoy si es el mes en curso).
 * Reparto: se reparte la ganancia PACTADA del mes menos los gastos, según el % de ganancia de cada
 * socio (socio.pctGanancia; 0 = solo dejó dinero guardado). A cada uno se le puede descontar
 * lo que deba al negocio ese mes (socio.descuentos[mes] = { valor, nota }).
 */
export function informeMes(state, mes, hoy = today()) {
  const finMes = addDays(addMonths(mes + '-01', 1), -1);
  const corte = finMes < hoy ? finMes : hoy;
  const enMes = (f) => monthKey(f) === mes;
  const vigentes = state.prestamos.filter((p) => p.estado !== 'anulado');

  // Movimiento del mes
  const nuevos = vigentes.filter((p) => enMes(p.fecha));
  let cobrado = 0, nPagos = 0, adicionales = 0, nAdicionales = 0;
  for (const p of vigentes) {
    for (const m of p.movs || []) {
      if (!enMes(m.fecha)) continue;
      if (m.tipo === 'pago' || m.tipo === 'renovacion') { cobrado += m.valor || 0; nPagos++; }
      else if (m.tipo === 'interes') { adicionales += m.valor || 0; nAdicionales += m.resumen ? m.adicionales || 0 : 1; }
    }
  }
  const calcsHoy = vigentes.map((p) => calcular(p, hoy, state.config));
  let pactada = gananciaPorMes(calcsHoy)[mes] || 0;
  // Los adicionales del Excel (sin fecha) entran al reparto en el mes elegido.
  const adicionalesHist = mesAdicionalesHist(state) === mes ? adicionalesHistTotal(state) : 0;
  pactada += adicionalesHist;
  adicionales += adicionalesHist;
  const terminados = calcsHoy.filter((c) => {
    if (c.estado !== 'pagado') return false;
    const f = (c.p.movs || []).filter((m) => m.tipo === 'pago' || m.tipo === 'renovacion').map((m) => m.fecha).sort();
    return f.length && enMes(f[f.length - 1]);
  });
  const gananciaCobrada = gananciaCobradaPorMes(state)[mes] || 0;
  const gm = gastosPorMes(state)[mes] || { gastos: 0, retiros: 0 };
  const gananciaNeta = gananciaCobrada - gm.gastos;
  const aRepartir = pactada - gm.gastos;

  // Estado al corte: los mismos cálculos de siempre, con lo registrado hasta esa fecha.
  const snap = estadoAl(state, corte);
  const r = resumenGeneral(snap, corte);

  const original = new Map(state.socios.map((s) => [s.id, s]));
  // Retiros de ganancia del mes: cada uno se le descuenta al socio que lo sacó.
  const retirosMes = (state.gastos || []).filter((g) => g.tipo === 'retiro' && enMes(g.fecha));
  const retirosSinSocio = sum(retirosMes.filter((g) => !g.socioId || !original.has(g.socioId)), (g) => g.valor);
  const socios = snap.socios.map((s) => {
    const base = saldoSocio(s);
    const pct = Math.max(0, Number(s.pctGanancia) || 0) / 100;
    const delMes = (s.movs || []).filter((m) => enMes(m.fecha));
    const desc = original.get(s.id)?.descuentos?.[mes] || null;
    const parteGanancia = Math.round(aRepartir * pct);
    const descuento = Math.round(Number(desc?.valor) || 0);
    const retirosGanancia = sum(retirosMes.filter((g) => g.socioId === s.id), (g) => g.valor);
    const deudasMes = (s.deudas || []).filter((d) => enMes(d.fecha));
    return {
      socio: original.get(s.id) || s, base, pct, participa: pct > 0,
      deuda: saldoDeudaSocio(s),
      prestadoSocio: sum(deudasMes.filter((d) => d.tipo === 'prestamo'), (d) => d.valor),
      abonadoSocio: sum(deudasMes.filter((d) => d.tipo === 'abono'), (d) => d.valor),
      aportes: sum(delMes.filter((m) => m.tipo !== 'retiro'), (m) => m.valor),
      retiros: sum(delMes.filter((m) => m.tipo === 'retiro'), (m) => m.valor),
      parteGanancia, descuento, notaDescuento: desc?.nota || '', retirosGanancia,
      aRecibir: parteGanancia - descuento - retirosGanancia,
    };
  });
  const sumaPct = Math.round(sum(socios, (x) => x.pct) * 1000) / 10;
  // Préstamos a socios del mes: sale de caja; abonos en efectivo entran. Los de ganancia ya están como retiro
  // (que resta) y a la vez entran como abono (suma): en caja quedan en cero.
  const deudasSociosMes = state.socios.flatMap((s) => (s.deudas || []).filter((d) => enMes(d.fecha)));
  const prestadoSocios = sum(deudasSociosMes.filter((d) => d.tipo === 'prestamo'), (d) => d.valor);
  const abonosSociosCaja = sum(deudasSociosMes.filter((d) => d.tipo === 'abono' && (d.origen === 'caja' || d.origen === 'ganancia')), (d) => d.valor);

  // Cartera en riesgo al corte: atrasados y con plazo vencido (lo que se repartió como pactado y aún no entra).
  const atr = r.activos.filter((c) => c.estado === 'atrasado');
  const ven = r.activos.filter((c) => c.estado === 'vencido');
  const riesgo = {
    nAtrasados: atr.length, atrasoAtrasados: sum(atr, (c) => c.atraso), saldoAtrasados: sum(atr, (c) => c.saldo),
    nVencidos: ven.length, saldoVencidos: sum(ven, (c) => c.saldo),
    nActivos: r.activos.length,
  };
  riesgo.saldoEnRiesgo = riesgo.saldoAtrasados + riesgo.saldoVencidos;
  riesgo.pct = r.porCobrar > 0 ? riesgo.saldoEnRiesgo / r.porCobrar : 0;

  return {
    mes, corte, finMes, enCurso: corte < finMes,
    prestado: sum(nuevos, (p) => p.capital), nNuevos: nuevos.length,
    cobrado, nPagos,
    pactada, intereses: pactada - adicionales, adicionales, nAdicionales, adicionalesHist,
    gananciaCobrada, gastos: gm.gastos, retiros: gm.retiros, gananciaNeta, aRepartir,
    // Efectivo que entró (+) o salió (−) en el mes: cobrado − prestado − gastos − retiros de ganancia.
    flujo: cobrado - sum(nuevos, (p) => p.capital) - gm.gastos - gm.retiros - prestadoSocios + abonosSociosCaja,
    prestadoSocios, abonosSociosCaja,
    riesgo,
    terminados: terminados.length,
    r, socios, sumaPct, repartoConfigurado: socios.some((x) => x.participa), retirosSinSocio,
  };
}
