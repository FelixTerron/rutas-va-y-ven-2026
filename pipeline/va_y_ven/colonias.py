"""Colonias que recorre cada ruta, según OpenStreetMap: **aproximado e incompleto**.
(Ver docs/DATA_SOURCES.md.)

Para cada ruta se toman puntos del trazo cada ``STEP_M`` m. Un punto recibe la colonia cuyo polígono
lo contiene; si no hay polígono, el lugar con nombre más cercano a ``CAP_M`` m o menos; si tampoco,
queda sin colonia (nunca se asigna el centro más cercano sin tope: nombraría una colonia vecina).
Los nombres salen en el orden en que la ruta los recorre.

Descarga una vez de Overpass a ``data/raw/osm/colonias.json`` (no se versiona) y escribe
``data/processed/public/colonias.json``. Hay que correr antes ``public_data`` (usa sus trazos).

Uso (desde la raíz del repo):
    PYTHONPATH=pipeline uv run python -m va_y_ven.colonias            # usa la descarga guardada
    PYTHONPATH=pipeline uv run python -m va_y_ven.colonias --refresh  # descarga de nuevo
"""

from __future__ import annotations

import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import geopandas as gpd
import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union

from va_y_ven import gtfs
from va_y_ven.public_data import OUT_DIR

RAW_FILE = gtfs.RAW_DIR / "osm" / "colonias.json"
OVERPASS = "https://overpass-api.de/api/interpreter"
BBOX = "20.74,-89.85,21.26,-89.40"  # S,W,N,E: el mismo recuadro del mapa base (cubre las 105 rutas)
# Solo colonias, fraccionamientos y pueblos. Fuera `locality`, `landuse` e `isolated_dwelling`:
# traen haciendas, quintas con apellido de dueño, rellenos sanitarios y direcciones.
QUERY = f"""[out:json][timeout:180];
(
  rel["boundary"="administrative"]["admin_level"~"^(9|10)$"]["name"]({BBOX});
  nwr["place"~"^(neighbourhood|suburb|quarter|village|hamlet)$"]["name"]({BBOX});
);
out body geom;"""
UTM = 32616  # UTM 16N: metros en Mérida
CAP_M = 800
STEP_M = 100
MAX_NAME = 60


def colonia_name(raw: str) -> str | None:
    """Nombre para mostrar, sin «Colonia»/«Fraccionamiento» al inicio; ``None`` si no sirve."""
    name = re.sub(r"\s+", " ", "".join(c for c in str(raw) if c.isprintable())).strip()
    name = re.sub(r"^(colonia|col\.?|fraccionamiento|fracc\.?)\s+", "", name, flags=re.IGNORECASE)
    if re.match(r"^(manzana|mza\.?|lote|calle)\s*\d", name, flags=re.IGNORECASE):  # no son colonias
        return None
    return name if 2 <= len(name) <= MAX_NAME else None


def name_key(name: str) -> str:
    """Clave para detectar el mismo nombre escrito distinto (acentos, mayúsculas, apóstrofos)."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9 ]", "", plain)


def fetch(retries: int = 3) -> dict:
    """Una consulta a Overpass (servicio público y a veces saturado: se reintenta con pausa)."""
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    for attempt in range(1, retries + 1):
        headers = {"User-Agent": "va-y-ven-map/0.1"}
        request = urllib.request.Request(OVERPASS, data=body, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=240) as response:  # noqa: S310
                return json.load(response)
        except (urllib.error.URLError, TimeoutError) as error:
            print(f"Overpass, intento {attempt}/{retries}: {error}")
            if attempt == retries:
                raise
            time.sleep(30 * attempt)
    raise AssertionError("inalcanzable")


def shape(element: dict):
    """Punto o polígono (lon, lat) de un elemento de Overpass; ``None`` si no se puede armar."""
    if element["type"] == "node":
        return Point(element["lon"], element["lat"])
    if element["type"] == "way":
        ring = [(p["lon"], p["lat"]) for p in element.get("geometry", [])]
        return Polygon(ring).buffer(0) if len(ring) >= 4 and ring[0] == ring[-1] else None
    members = [m for m in element.get("members", []) if m["type"] == "way"
               and m.get("role") in ("outer", "") and len(m.get("geometry", [])) > 1]
    lines = [LineString([(p["lon"], p["lat"]) for p in m["geometry"]]) for m in members]
    polygons = list(polygonize(unary_union(lines))) if lines else []
    return unary_union(polygons) if polygons else None


def split_places(elements: list[dict]) -> tuple[gpd.GeoDataFrame, list[str], np.ndarray]:
    """(polígonos con nombre, nombres de los puntos, coordenadas de los puntos); todo en metros."""
    polys, pts = [], []
    for e in elements:
        name = colonia_name(e.get("tags", {}).get("name", ""))
        geom = shape(e) if name else None
        if geom is None or geom.is_empty:
            continue
        (pts if geom.geom_type == "Point" else polys).append((name, geom))
    names, shapes = [n for n, _ in polys], [g for _, g in polys]
    gdf = gpd.GeoDataFrame({"name": names}, geometry=shapes, crs=4326).to_crs(UTM)
    xy = gpd.GeoSeries([g for _, g in pts], crs=4326).to_crs(UTM)
    return gdf, [n for n, _ in pts], np.array([[p.x, p.y] for p in xy]).reshape(-1, 2)


def route_colonias(
    lines: list[LineString], polys: gpd.GeoDataFrame, pt_names: list[str], pt_xy: np.ndarray,
    cap: float = CAP_M, step: float = STEP_M,
) -> tuple[list[str], float]:
    """(nombres en el orden recorrido, fracción del trazo sin colonia). ``lines``, en metros."""
    names: dict[str, str] = {}
    total = missing = 0
    sindex = polys.sindex
    for line in lines:
        n = max(2, int(line.length // step))
        for i in range(n + 1):
            p = line.interpolate(i / n, normalized=True)
            found = list(polys["name"].iloc[sindex.query(p, predicate="intersects")])
            if not found and len(pt_xy):
                dist = np.hypot(pt_xy[:, 0] - p.x, pt_xy[:, 1] - p.y)
                if dist.min() <= cap:
                    found = [pt_names[int(dist.argmin())]]
            total += 1
            missing += not found
            for name in found:
                names.setdefault(name_key(name), name)
    return list(names.values()), missing / total


def build(refresh: bool = False) -> Path:
    if refresh or not RAW_FILE.exists():
        raw = fetch()
        RAW_FILE.parent.mkdir(parents=True, exist_ok=True)
        RAW_FILE.write_text(json.dumps(raw), encoding="utf-8")
    raw = json.loads(RAW_FILE.read_text(encoding="utf-8"))
    polys, pt_names, pt_xy = split_places(raw["elements"])
    routes, gaps = {}, []
    for file in sorted((OUT_DIR / "routes").glob("*.json")):
        data = json.loads(file.read_text(encoding="utf-8"))
        traces = gpd.GeoSeries([LineString(d["line"]) for d in data["directions"]], crs=4326)
        lines = list(traces.to_crs(UTM))
        routes[data["route"]], gap = route_colonias(lines, polys, pt_names, pt_xy)
        gaps.append(gap)
    out = OUT_DIR / "colonias.json"
    out.write_text(json.dumps({
        "source": "OpenStreetMap (ODbL), aproximado e incompleto",
        "osm_date": raw.get("osm3s", {}).get("timestamp_osm_base"),
        "cap_m": CAP_M,
        "routes": routes,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    counts = [len(v) for v in routes.values()]
    print(f"{len(routes)} rutas; {len(polys)} polígonos y {len(pt_names)} puntos; "
          f"colonias por ruta: "
          f"mín {min(counts)}, mediana {int(np.median(counts))}, máx {max(counts)}")
    print(f"trazo sin colonia: mediana {np.median(gaps) * 100:.0f} %; "
          f"{sum(g > 0.3 for g in gaps)} rutas con más de 30 %")
    print(f"{out} ({out.stat().st_size / 1024:.1f} KB)")
    return out


if __name__ == "__main__":
    build(refresh="--refresh" in sys.argv)
