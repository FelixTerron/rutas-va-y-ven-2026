// Votos por paradero. Hoy con conteos de EJEMPLO (fase 3, sin servidor); en la fase 5 `counts` vendrá del servidor.
// Lo que votó cada persona vive solo en su navegador (localStorage); el servidor nunca sabría quién votó.
import { isRouteNumber } from './util.js';

const STORAGE_KEY = 'vanyven.votos.v1';

/** Entero fijo (0..2^32) para un texto: los conteos de ejemplo no cambian al recargar. */
function hash(text) {
  let h = 2166136261;
  for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Conteos inventados y estables por paradero: unos sin votos, otros con pocas o con muchas categorías. */
export function sampleCounts(stopId, categories) {
  if (hash(`${stopId}`) % 100 < 35) return {};
  const out = {};
  for (const { key } of categories) {
    const h = hash(`${stopId}:${key}`);
    out[key] = h % 100 < 45 ? 0 : 1 + (h >>> 8) % 14;
  }
  return out;
}

/** Las ``n`` categorías con más votos, sin las de 0; con empate manda el orden de la lista. */
export function topCategories(counts, categories, n) {
  return categories.map((c, i) => ({ ...c, n: counts[c.key] ?? 0, i })).filter(c => c.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i).slice(0, n);
}

/**
 * ``storage``: algo con getItem/setItem (localStorage) o nada. Lo guardado se valida al leerlo: solo
 * categorías conocidas y números de ruta. Si el almacenamiento falla, los votos valen solo en esta visita.
 */
export function createVotes({ categories, maxPerRoute, storage }) {
  const keys = new Set(categories.map(c => c.key));
  const mine = new Map();  // paradero -> { route: ruta con la que se dio el primer voto, cats: [claves] }
  try {
    for (const [id, v] of Object.entries(JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}'))) {
      const cats = [...new Set(Array.isArray(v?.cats) ? v.cats : [])].filter(k => keys.has(k));
      if (cats.length && isRouteNumber(v.route)) mine.set(id, { route: v.route, cats });
    }
  } catch { /* vacío o dañado: se empieza sin votos */ }
  const save = () => {
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(mine))); } catch { /* ver arriba */ }
  };
  const usedBy = route => [...mine.values()].filter(v => v.route === route).length;
  const has = (id, key) => mine.get(String(id))?.cats.includes(key) ?? false;

  return {
    isSample: true,  // la ficha lo marca «Datos de ejemplo»; el servidor de la fase 5 lo pondrá en false
    maxPerRoute,
    /** Conteos del paradero (ejemplo + los votos de esta persona). */
    async counts(id) {
      const c = { ...sampleCounts(id, categories) };
      for (const k of mine.get(String(id))?.cats ?? []) c[k] = (c[k] ?? 0) + 1;
      return c;
    },
    has,
    /**
     * Alterna el voto (suma, resta, suma…). El primer voto en un paradero gasta cupo de ``route``
     * (la ruta elegida); retirar todos sus votos lo libera. -> { ok, reason?: 'limit'|'noroute'|'unknown' }
     */
    toggle(id, key, route) {
      if (!keys.has(key)) return { ok: false, reason: 'unknown' };
      const k = String(id), cur = mine.get(k);
      if (cur?.cats.includes(key)) {
        cur.cats = cur.cats.filter(c => c !== key);
        if (!cur.cats.length) mine.delete(k);
      } else if (cur) cur.cats.push(key);
      else {
        if (!isRouteNumber(route)) return { ok: false, reason: 'noroute' };
        if (usedBy(route) >= maxPerRoute) return { ok: false, reason: 'limit' };
        mine.set(k, { route, cats: [key] });
      }
      save();
      return { ok: true };
    },
  };
}
