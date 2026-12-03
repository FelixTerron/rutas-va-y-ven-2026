"""Teselas vectoriales del mapa «Acceso a paradas» de la web (docs/DECISIONS.md, 2026-12-02).

Cada calle se colorea por la distancia caminando a la parada más cercana, en las cinco clases del
visor (``CLASS_EDGES``; la quinta es «sin acceso»). En vez de un GeoJSON de ~1 MB por día, la web
lee un archivo PMTiles por día y solo baja las teselas que se ven.

Método:
1. ``access.walk_access`` da una muestra cada 25 m con ``walk_m``, ``edge`` y ``k``.
2. Los puntos seguidos de un mismo tramo con la misma clase forman una *corrida*; su línea se corta
   de la geometría del propio tramo (no se unen puntos: así no quedan huecos en las esquinas).
3. Cada zoom (``ZOOMS``) recorta las líneas por tesela, las simplifica a 1 unidad de tesela y las
   codifica como teselas vectoriales (MVT, una capa ``acceso``, propiedad ``c`` = clase 0-4; la
   resolución baja a zoom bajo, ver ``extent``).
4. Las teselas se guardan en un MBTiles (SQLite de la biblioteca estándar) y el binario ``pmtiles``
   (el del mapa base, verificado por huella) lo convierte a PMTiles.

Salida (no se versiona), en ``data/processed/public/acceso/``:
- ``<día>.pmtiles``: las teselas.
- ``<día>.json``: ``{"day", "routes": {ruta: [nombre, color]}, "stops": [[id, lat, lon, nombre,
  "3,26,100"], ...], "km": [km de calle por clase], "gold": {...}}``. ``gold`` es la salida de
  ``population.population_by_class`` (personas por clase y rangos), por eso hace falta
  ``data/raw/inegi/``. ``routes`` solo trae las rutas que paran en alguna parada.

Uso (desde la raíz del repo, después de ``download`` y ``streets``):
    PYTHONPATH=pipeline uv run python -m va_y_ven.access_tiles [weekday|saturday|sunday]
"""

from __future__ import annotations

import gzip
import json
import math
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.ops import substring

from va_y_ven import access, basemap, gtfs, population
from va_y_ven.public_data import OUT_DIR as PUBLIC_DIR
from va_y_ven.public_data import clean_name, day_route_info

OUT_DIR = PUBLIC_DIR / "acceso"
STEP_M = 25.0
DECIMALS = 5
CLASS_EDGES = [hi for hi, _ in access.CLASSES]  # 200, 400, 800, 2000; más lejos = sin acceso
ZOOMS = range(10, 16)  # MapLibre sigue dibujando más allá del último (sobreacercamiento)
BUFFER = 16  # unidades de tesela que se pasan del borde, para que las líneas no se corten
SIMPLIFY = 1.0  # unidades de tesela
LAYER = "acceso"
WORLD = 2 * 20037508.342789244  # ancho de Web Mercator en metros
DAYS = ("weekday", "saturday", "sunday")


def extent(z: int) -> int:
    """Resolución de la tesela (unidades por lado). A zoom bajo 4096 es mucho más fino que un píxel
    y solo hace pesar la tesela: con 1024 una unidad es ~0.5 px a zoom 10-11."""
    return 1024 if z <= 11 else 2048 if z <= 14 else 4096


def classes(walk_m: np.ndarray) -> np.ndarray:
    """0-3: hasta cada borde de ``CLASS_EDGES`` (incluido); 4: más lejos o sin conexión."""
    return np.digitize(walk_m, CLASS_EDGES, right=True)


def runs(points: pd.DataFrame, lengths: np.ndarray, step_m: float = STEP_M) -> pd.DataFrame:
    """Corridas de muestras seguidas de un tramo con la misma clase.

    ``points``: ``walk_m``, ``edge`` y ``k`` de ``walk_access``, ordenados por tramo y ``k``;
    ``lengths``: largo en metros de cada tramo. Devuelve ``edge``, ``a`` y ``b`` (metros desde el
    inicio del tramo; la muestra ``k`` ocupa de ``k·p`` a ``(k+1)·p``, con ``p = largo / n``),
    ``cls`` y ``whole`` (la corrida cubre todo el tramo). Un salto de ``k`` (el filtro de distancia
    quitó muestras) corta la corrida.
    """
    e, k = points["edge"].to_numpy(), points["k"].to_numpy()
    if (np.diff(e) < 0).any():
        raise ValueError("Los puntos deben venir ordenados por tramo")
    c = classes(points["walk_m"].to_numpy())
    brk = np.r_[True, (e[1:] != e[:-1]) | (k[1:] != k[:-1] + 1) | (c[1:] != c[:-1])]
    first = np.flatnonzero(brk)
    last = np.r_[first[1:] - 1, len(e) - 1]
    length = lengths[e[first]]
    n = np.maximum(1, np.round(length / step_m)).astype(int)
    piece = length / n
    return pd.DataFrame({
        "edge": e[first], "a": k[first] * piece, "b": np.minimum((k[last] + 1) * piece, length),
        "cls": c[first], "whole": (k[first] == 0) & (k[last] == n - 1),
    })


def run_lines(table: pd.DataFrame, edge_lines: np.ndarray) -> np.ndarray:
    """La línea de cada corrida (en el CRS de ``edge_lines``)."""
    out = []
    for r in table.itertuples():
        line = edge_lines[r.edge]
        out.append(line if r.whole else substring(line, r.a, r.b))
    return np.array(out, dtype=object)


# --- Teselas vectoriales (MVT): solo lo que hace falta para líneas con una propiedad ---------


def _varint(n: int) -> bytes:
    out = bytearray()
    while n > 0x7F:
        out.append(n & 0x7F | 0x80)
        n >>= 7
    out.append(n)
    return bytes(out)


def _field(number: int, wire: int, payload: bytes | int) -> bytes:
    """Un campo de protobuf: ``wire`` 0 = entero (varint), 2 = bytes con largo."""
    head = _varint(number << 3 | wire)
    if isinstance(payload, int):
        return head + _varint(payload)
    return head + _varint(len(payload)) + payload


def _zigzag(n: int) -> int:
    return (n << 1) ^ (n >> 63)


def _geometry(lines: list[np.ndarray]) -> bytes:
    """``MoveTo`` al inicio de cada línea y ``LineTo`` al resto; el cursor no se reinicia."""
    words, (cx, cy) = [], (0, 0)
    for pts in lines:
        words += [1 | 1 << 3, _zigzag(int(pts[0][0]) - cx), _zigzag(int(pts[0][1]) - cy)]
        cx, cy = int(pts[0][0]), int(pts[0][1])
        words.append(2 | (len(pts) - 1) << 3)
        for x, y in pts[1:]:
            words += [_zigzag(int(x) - cx), _zigzag(int(y) - cy)]
            cx, cy = int(x), int(y)
    return b"".join(_varint(w) for w in words)


def encode_tile(by_class: dict[int, list[np.ndarray]], tile_extent: int = 4096) -> bytes:
    """Tesela MVT: capa ``LAYER`` con un rasgo (multilínea) por clase y la propiedad ``c``.

    ``by_class``: clase -> líneas, cada una un arreglo de enteros ``[[x, y], ...]`` en unidades de
    tesela (0 a ``tile_extent`` dentro de la tesela, ``y`` hacia abajo), de al menos 2 puntos.
    """
    layer = _field(15, 0, 2) + _field(1, 2, LAYER.encode()) + _field(5, 0, tile_extent)
    layer += _field(3, 2, b"c")
    for value in range(len(CLASS_EDGES) + 1):  # el índice del valor es la clase
        layer += _field(4, 2, _field(5, 0, value))
    for cls, lines in sorted(by_class.items()):
        feature = (_field(2, 2, _varint(0) + _varint(cls)) + _field(3, 0, 2)
                   + _field(4, 2, _geometry(lines)))
        layer += _field(2, 2, feature)
    return _field(3, 2, layer)


# --- Recorte por tesela --------------------------------------------------------------------


def tile_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """(xmin, ymin, xmax, ymax) de la tesela en Web Mercator."""
    size = WORLD / 2**z
    xmin, ymax = x * size - WORLD / 2, WORLD / 2 - y * size
    return xmin, ymax - size, xmin + size, ymax


def make_tile(
    geoms: np.ndarray, cls: np.ndarray, tree: shapely.STRtree, z: int, x: int, y: int
) -> bytes | None:
    """La tesela ``z/x/y`` (sin comprimir) o ``None`` si no le cae ninguna línea.

    ``geoms``: líneas en Web Mercator; ``cls``: su clase; ``tree``: ``STRtree`` de ``geoms``.
    """
    xmin, ymin, xmax, ymax = tile_bounds(z, x, y)
    size, units = xmax - xmin, extent(z)
    pad = size * BUFFER / units
    box = (xmin - pad, ymin - pad, xmax + pad, ymax + pad)
    idx = tree.query(shapely.box(*box))
    if not len(idx):
        return None
    parts, src = shapely.get_parts(shapely.clip_by_rect(geoms[idx], *box), return_index=True)
    is_line = shapely.get_type_id(parts) == 1  # el recorte puede dejar puntos sueltos
    parts, part_cls = parts[is_line], cls[idx][src[is_line]]

    def to_tile(c: np.ndarray) -> np.ndarray:
        return np.column_stack(((c[:, 0] - xmin) / size * units, (ymax - c[:, 1]) / size * units))

    parts = shapely.simplify(shapely.transform(parts, to_tile), SIMPLIFY)
    by_class: dict[int, list[np.ndarray]] = {}
    for part, c in zip(parts, part_cls, strict=True):
        pts = np.rint(shapely.get_coordinates(part)).astype(int)
        if len(pts) > 1:
            pts = pts[np.r_[True, (np.diff(pts, axis=0) != 0).any(axis=1)]]  # sin repetidos
        if len(pts) > 1:
            by_class.setdefault(int(c), []).append(pts)
    return encode_tile(by_class, units) if by_class else None


def build_tiles(
    geoms: np.ndarray, cls: np.ndarray, zooms=ZOOMS
) -> dict[tuple[int, int, int], bytes]:
    """Todas las teselas con líneas, comprimidas: ``{(z, x, y): bytes}`` (``y`` hacia el sur)."""
    tree = shapely.STRtree(geoms)
    bounds = shapely.bounds(geoms)
    minx, miny = bounds[:, 0].min(), bounds[:, 1].min()
    maxx, maxy = bounds[:, 2].max(), bounds[:, 3].max()
    tiles = {}
    for z in zooms:
        size = WORLD / 2**z
        x0, x1 = (math.floor((v + WORLD / 2) / size) for v in (minx, maxx))
        y0, y1 = (math.floor((WORLD / 2 - v) / size) for v in (maxy, miny))
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                data = make_tile(geoms, cls, tree, z, x, y)
                if data is not None:
                    tiles[z, x, y] = gzip.compress(data, 9, mtime=0)
    return tiles


def write_mbtiles(path: Path, tiles: dict, bounds_lonlat: tuple[float, float, float, float]):
    """MBTiles (``tile_row`` en TMS, como pide la especificación) de las teselas ya comprimidas."""
    path.unlink(missing_ok=True)
    zs = [z for z, _, _ in tiles]
    meta = {
        "name": "Acceso a paradas", "format": "pbf", "type": "overlay", "version": "2",
        "minzoom": str(min(zs)), "maxzoom": str(max(zs)),
        "bounds": ",".join(f"{v:.5f}" for v in bounds_lonlat),
        "json": json.dumps({"vector_layers": [
            {"id": LAYER, "minzoom": min(zs), "maxzoom": max(zs), "fields": {"c": "Number"}}]}),
    }
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
        db.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, "
                   "tile_row INTEGER, tile_data BLOB)")
        db.execute("CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row)")
        db.executemany("INSERT INTO metadata VALUES (?, ?)", meta.items())
        db.executemany("INSERT INTO tiles VALUES (?, ?, ?, ?)",
                       ((z, x, 2**z - 1 - y, data) for (z, x, y), data in tiles.items()))
    return path


def stop_rows(stops: gpd.GeoDataFrame) -> list[list]:
    """``[id, lat, lon, nombre, rutas]`` por parada (``stops``: ``stops_served``, EPSG:4326)."""
    return [
        [r.stop_id, round(r.geometry.y, DECIMALS), round(r.geometry.x, DECIMALS),
         "" if pd.isna(r.stop_name) else clean_name(r.stop_name), r.route_list]
        for r in stops.itertuples()
    ]


def write_info(
    day: str, stops: gpd.GeoDataFrame, points: gpd.GeoDataFrame, km: pd.Series
) -> Path:
    """Paradas, rutas, km por clase y cifras de población del día (ver el docstring del módulo)."""
    rows = stop_rows(stops)
    used = gtfs.sorted_routes(pd.Series(sorted({r for row in rows for r in row[4].split(",")})))
    names = day_route_info(day)
    data = {
        "day": day,
        "routes": {r: [names.at[r, "route_long_name"], names.at[r, "route_color"]]
                   for r in used.split(",")},
        "stops": rows,
        "km": [round(float(km.get(c, 0.0)), 1) for c in range(len(CLASS_EDGES) + 1)],
        "gold": population.population_by_class(points, stops.to_crs(access.CRS_METERS)),
    }
    path = OUT_DIR / f"{day}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return path


def build_day(day: str) -> Path:
    stops = gtfs.stops_served(day)
    points, _ = access.walk_access(day, step_m=STEP_M, stops=stops)
    edges = access.walk_edges()
    table = runs(points, edges["len_m"].to_numpy())
    lines = gpd.GeoSeries(run_lines(table, edges.geometry.to_numpy()), crs=access.CRS_METERS)
    lines = lines[~lines.is_empty & (lines.geom_type == "LineString")]
    cls = table["cls"].to_numpy()[lines.index]
    lonlat = lines.to_crs(4326).total_bounds
    merc = lines.to_crs(3857).to_numpy()
    tiles = build_tiles(merc, cls)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"{day}.pmtiles"
    with tempfile.TemporaryDirectory() as tmp:
        mb = write_mbtiles(Path(tmp) / f"{day}.mbtiles", tiles, tuple(lonlat))
        part = out.with_suffix(".pmtiles.part")
        part.unlink(missing_ok=True)
        subprocess.run([str(basemap._cli()), "convert", str(mb), str(part)], check=True)  # noqa: SLF001
        part.replace(out)
    km = pd.Series(lines.length.to_numpy() / 1000).groupby(cls).sum()
    info = write_info(day, stops, points, km)
    sizes = pd.Series({k: len(v) for k, v in tiles.items()})
    print(f"{day}: {len(tiles)} teselas, {out.stat().st_size / 1e6:.1f} MB, "
          f"la mayor {sizes.max() / 1024:.0f} KB; {info.name} {info.stat().st_size / 1024:.0f} KB; "
          f"km por clase {km.round().astype(int).to_dict()}")
    return out


def build(days=DAYS) -> Path:
    for day in days:
        build_day(day)
    return OUT_DIR


if __name__ == "__main__":
    build(sys.argv[1:] or DAYS)
