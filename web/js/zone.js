// Cifras de una zona (los AGEB elegidos). Solo suma lo que el pipeline ya calculó: ver
// pipeline/va_y_ven/analysis_data.py para el formato de ``props`` y ``rows``. Sin DOM.

/** Recipientes de 100 m que entran en «hasta 400 m». */
export const NEAR_BINS = 4;

/** Rutas (números como texto) en orden numérico. */
export const sortRoutes = routes => [...routes].sort((a, b) => a - b);

/**
 * ``ids``: AGEB elegidos. ``props``: Map id -> { pob, pz, mz } (agebs.geojson). ``rows``: objeto
 * id -> fila del día [paraderos, rutas con paradero, rutas que solo pasan, hist central, hist mejor,
 * hist peor, personas sin calle cercana]. Los AGEB sin fila o sin datos se ignoran.
 */
export function summarize(ids, props, rows) {
  const out = { n: 0, pob: 0, pz: 0, mz: 0, stops: 0, noStreet: 0, cut: 0, hist: [[], [], []] };
  const withStop = new Set(), passing = new Set();
  for (const id of ids) {
    const p = props.get(id), row = rows[id];
    if (!p || !row) continue;
    out.n++; out.pob += p.pob; out.pz += p.pz; out.mz += p.mz;
    out.stops += row[0]; out.noStreet += row[6];
    if (p.pz < p.pob) out.cut++;  // AGEB cortado por el borde de la zona de servicio
    row[1].forEach(r => withStop.add(r));
    row[2].forEach(r => passing.add(r));
    [3, 4, 5].forEach((k, i) => row[k].forEach((v, j) => { out.hist[i][j] = (out.hist[i][j] ?? 0) + v; }));
  }
  out.withStop = sortRoutes(withStop);
  // una ruta con paradero en otro AGEB de la zona ya cuenta como «con paradero»
  out.passOnly = sortRoutes([...passing].filter(r => !withStop.has(r)));
  return out;
}

/** % de las personas con calle cercana a hasta ``bins`` recipientes de 100 m; ``null`` si no hay nadie. */
export function nearShare(hist, bins = NEAR_BINS) {
  const total = hist.reduce((a, b) => a + b, 0);
  return total ? hist.slice(0, bins).reduce((a, b) => a + b, 0) / total * 100 : null;
}

/**
 * Acceso a pie de la zona: ``{ pct, range: [peor, mejor], near, valid }`` o ``null`` sin personas.
 * ``pct`` con un decimal (calle más cercana al centro de la manzana); ``range`` enteros (la peor y la
 * mejor calle del borde de cada manzana); ``near``, personas a hasta ``bins`` x 100 m.
 */
export function access(summary, bins = NEAR_BINS) {
  const [central, best, worst] = summary.hist;
  const pct = nearShare(central, bins);
  if (pct === null) return null;
  return {
    pct: Math.round(pct * 10) / 10,
    range: [Math.round(nearShare(worst, bins)), Math.round(nearShare(best, bins))],
    near: central.slice(0, bins).reduce((a, b) => a + b, 0),
    valid: central.reduce((a, b) => a + b, 0),
  };
}
