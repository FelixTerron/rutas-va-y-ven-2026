"""Rutas por calle para la web: las calles con servicio, en líneas, con cuántas rutas pasan.

Es el mapa «Rutas por calle» del visor local (``coverage.route_density``: un punto cada 10 m con las
rutas base a menos de 12 m), pero como líneas y sin puntos repetidos, para que pese poco.

Método: cada par de puntos seguidos de un trazo que caen en celdas distintas es una arista entre
esas dos celdas (las aristas repetidas por varias rutas cuentan una vez). Las rutas de una arista
son las que pasan por sus dos celdas. Las aristas con las mismas rutas se unen en una sola
geometría y se simplifican a ``SIMPLIFY_M`` m.

Salida (no se versiona), ``data/processed/public/calles/<día>.json`` (``weekday``, ``saturday``,
``sunday``): un GeoJSON con un elemento por combinación de rutas, con propiedades
``{"n": cuántas, "r": "3,26,100"}``, y los miembros extra ``day``, ``routes``
(``{ruta: [nombre, color]}`` de las que aparecen) y ``stats`` (``km`` de calle con servicio,
``max`` y ``median`` de rutas por calle y ``single_pct``: % de la calle con una sola ruta; las
mismas cifras que el visor local).

Uso (desde la raíz del repo, después de ``download``):
    PYTHONPATH=pipeline uv run python -m va_y_ven.route_streets
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.geometry import mapping

from va_y_ven import coverage
from va_y_ven.public_data import OUT_DIR as PUBLIC_DIR
from va_y_ven.public_data import day_route_info

OUT_DIR = PUBLIC_DIR / "calles"
STEP_M = 10.0
SIMPLIFY_M = 3.0
DECIMALS = 5
DAYS = ("weekday", "saturday", "sunday")


def _route_text(routes: frozenset[str]) -> str:
    return ",".join(sorted(routes, key=lambda r: (len(r), r)))


def street_edges(
    samples: pd.DataFrame, cells: pd.DataFrame, pairs: pd.DataFrame
) -> gpd.GeoDataFrame:
    """Aristas únicas entre celdas vecinas, en metros, con ``routes`` ("3,26,100").

    Los tres argumentos salen de ``coverage.sample_cells`` y ``coverage.cell_routes``.
    Las rutas de una arista son las comunes a sus dos celdas (si no hay ninguna, las de ambas).
    """
    ordered = samples.sort_values(["shape", "k"])
    cell, shape = ordered["cell"].to_numpy(), ordered["shape"].to_numpy()
    step = (shape[:-1] == shape[1:]) & (cell[:-1] != cell[1:])
    a, b = cell[:-1][step], cell[1:][step]
    edges = pd.DataFrame({"a": np.minimum(a, b), "b": np.maximum(a, b)}).drop_duplicates()
    by_cell = pairs.groupby("pt")["base_route"].agg(frozenset).to_dict()
    empty = frozenset()
    routes = []
    for x, y in zip(edges["a"], edges["b"], strict=True):
        ra, rb = by_cell.get(x, empty), by_cell.get(y, empty)
        routes.append(_route_text((ra & rb) or (ra | rb)))
    cx, cy = cells["x"].to_numpy(), cells["y"].to_numpy()
    ends = np.stack([np.stack([cx[edges["a"]], cy[edges["a"]]], 1),
                     np.stack([cx[edges["b"]], cy[edges["b"]]], 1)], 1)
    return gpd.GeoDataFrame({"routes": routes}, geometry=shapely.linestrings(ends),
                            crs=coverage.CRS_METERS)


def merge_by_routes(edges: gpd.GeoDataFrame, simplify_m: float = SIMPLIFY_M) -> gpd.GeoDataFrame:
    """Una fila por combinación de rutas, con sus aristas unidas y simplificadas."""
    rows = []
    for routes, grp in edges.groupby("routes"):
        if routes:  # una arista sin ninguna ruta no tendría nada que mostrar
            line = shapely.line_merge(shapely.union_all(grp.geometry.to_numpy()))
            rows.append((routes, line.simplify(simplify_m)))
    return gpd.GeoDataFrame({"routes": [r for r, _ in rows]}, geometry=[g for _, g in rows],
                            crs=edges.crs)


def _round(coords):
    if isinstance(coords[0], float):
        return [round(coords[0], DECIMALS), round(coords[1], DECIMALS)]
    return [_round(c) for c in coords]


def build_day(day: str) -> Path:
    sh, sr = coverage.day_shapes(day)
    samples = coverage.sample_cells(sh, STEP_M)
    cells, pairs = coverage.cell_routes(samples, sh, sr)
    merged = merge_by_routes(street_edges(samples, cells, pairs)).to_crs(4326)
    n_cell = pairs.groupby("pt")["base_route"].nunique().reindex(range(len(cells)), fill_value=0)
    features = [
        {
            "type": "Feature",
            "properties": {"n": r.routes.count(",") + 1, "r": r.routes},
            "geometry": {"type": r.geometry.geom_type,
                         "coordinates": _round(mapping(r.geometry)["coordinates"])},
        }
        for r in merged.itertuples()
    ]
    single = float((n_cell == 1).mean() * 100)
    stats = {"km": round(len(cells) * STEP_M / 1000), "max": int(n_cell.max()),
             "median": float(n_cell.median()), "single_pct": round(single, 1)}
    info = day_route_info(day)
    used = sorted({r for f in features for r in f["properties"]["r"].split(",")})
    routes = {r: [info.at[r, "route_long_name"], info.at[r, "route_color"]] for r in used}
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"{day}.json"
    path.write_text(json.dumps({"type": "FeatureCollection", "day": day, "routes": routes,
                                "stats": stats, "features": features}, ensure_ascii=False,
                               separators=(",", ":")), encoding="utf-8")
    return path


def build() -> Path:
    for day in DAYS:
        path = build_day(day)
        print(f"{day}: {path} ({path.stat().st_size / 1024:.0f} KB)")
    return OUT_DIR


if __name__ == "__main__":
    build()
