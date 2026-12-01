"""Datos ligeros de la vista de análisis: zona por AGEB (docs/DECISIONS.md, 2026-11-30).

El navegador solo suma los AGEB que la persona elige; aquí se precalcula todo lo demás.

Salida (no se versiona; ``data/processed/`` está ignorado), en ``data/processed/public/analysis/``:
- ``agebs.geojson``: un polígono por AGEB urbano de la zona de servicio (simplificado a 10 m), con
  ``id`` (CVEGEO de 13 dígitos), ``mun`` (clave de municipio), ``pob`` (personas, Censo 2020, total
  del AGEB), ``pz`` (las contadas en la zona de servicio) y ``mz`` (manzanas contadas). Lleva además
  ``municipios``: ``{clave: nombre}``. ``pz < pob`` marca un AGEB cortado por el borde de la zona.
- ``<día>.json`` (``weekday``, ``saturday``, ``sunday``)::

    {"day", "bin_m": 100,
     "routes": {ruta: [nombre, color]},
     "agebs": {id: [paraderos, [rutas con paradero dentro], [rutas que solo pasan],
                    histograma central, histograma mejor calle, histograma peor calle,
                    personas sin calle cercana]},
     "gold": {...cifras de ``population`` para toda la zona...}}

  Cada histograma tiene 21 números: personas por distancia caminando a la parada más cercana, en
  recipientes de 100 m (1.º: hasta 100 m; 20.º: 1901-2000 m; 21.º: más lejos). No cuenta a las
  personas sin calle cercana (van aparte). «Rutas que solo pasan»: su trazo entra al AGEB al menos
  ``INNER_M`` m (los trazos que solo van por el borde no cuentan) pero no tienen paradero dentro.

Uso (desde la raíz del repo, después de ``download`` y ``streets``; necesita ``data/raw/inegi/``):
    PYTHONPATH=pipeline uv run python -m va_y_ven.analysis_data
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import mapping

from va_y_ven import access, gtfs, population
from va_y_ven.public_data import OUT_DIR as PUBLIC_DIR
from va_y_ven.public_data import route_info

OUT_DIR = PUBLIC_DIR / "analysis"
AGEB_SHP = population.INEGI_DIR / "mg2020/conjunto_de_datos/31a.shp"
SIMPLIFY_M = 10.0
INNER_M = 10.0  # un trazo debe entrar al AGEB al menos esto: los límites suelen ir sobre las calles
DECIMALS = 5
BIN_M = 100
N_BINS = len(population.FINE_EDGES) + 1  # 20 recipientes + «más lejos»
DAYS = ("weekday", "saturday", "sunday")


def ageb_id(cvegeo: pd.Series) -> pd.Series:
    """AGEB al que pertenece cada manzana: los primeros 13 dígitos de su CVEGEO."""
    return cvegeo.str[:13]


def histograms(
    ageb: np.ndarray, klass: np.ndarray, pob: np.ndarray, valid: np.ndarray, ids: list[str]
) -> dict[str, list[int]]:
    """Personas por clase de acceso en cada AGEB de ``ids`` (ceros si no hay manzanas válidas).

    ``ageb``, ``klass``, ``pob`` y ``valid`` van por manzana; solo se cuentan las ``valid``.
    """
    table = pd.DataFrame({"a": ageb[valid], "k": klass[valid], "p": pob[valid]})
    sums = table.groupby(["a", "k"])["p"].sum().unstack(fill_value=0)
    sums = sums.reindex(index=ids, columns=range(N_BINS), fill_value=0)
    return {a: [int(v) for v in row] for a, row in zip(ids, sums.to_numpy(), strict=True)}


def route_sets(
    polys: gpd.GeoDataFrame, stops: gpd.GeoDataFrame, lines: gpd.GeoDataFrame,
    inner_m: float = INNER_M,
) -> dict[str, tuple[int, list[str], list[str]]]:
    """Por AGEB: ``(paraderos, rutas con paradero dentro, rutas que solo pasan)``.

    ``polys``: columnas ``id`` y geometría; ``stops``: ``route_list`` ("3,26,100") y geometría;
    ``lines``: ``base_route`` y geometría (una fila por trazo). Todo en metros.
    """
    in_stop = gpd.sjoin(stops[["route_list", "geometry"]], polys[["id", "geometry"]],
                        predicate="within")
    n_stops = in_stop.groupby("id").size()
    stop_routes = {
        ageb: set(",".join(lists).split(","))
        for ageb, lists in in_stop.groupby("id")["route_list"]
    }
    inner = polys[["id", "geometry"]].copy()
    inner["geometry"] = inner.geometry.buffer(-inner_m)
    inner = inner[~inner.geometry.is_empty]
    crossing = gpd.sjoin(inner, lines[["base_route", "geometry"]], predicate="intersects")
    pass_routes = {ageb: set(routes) for ageb, routes in crossing.groupby("id")["base_route"]}
    out = {}
    for ageb in polys["id"]:
        with_stop = stop_routes.get(ageb, set())
        only = pass_routes.get(ageb, set()) - with_stop
        out[ageb] = (int(n_stops.get(ageb, 0)), _sorted(with_stop), _sorted(only))
    return out


def _sorted(routes: set[str]) -> list[str]:
    return gtfs.sorted_routes(pd.Series(sorted(routes))).split(",") if routes else []


def agebs() -> gpd.GeoDataFrame:
    """AGEB urbanos de la zona (EPSG:32616): ``id``, ``mun``, ``pob``, ``pz``, ``mz``."""
    blocks = population.blocks()
    key = ageb_id(blocks["CVEGEO"])
    zone = blocks.assign(id=key).groupby("id").agg(
        mun=("MUN", "first"), pz=("pob", "sum"), mz=("pob", "size")
    )
    census = pd.read_csv(population.CENSUS_CSV, dtype=str,
                         usecols=["ENTIDAD", "MUN", "LOC", "AGEB", "MZA", "POBTOT"])
    totals = census[(census["MZA"] == "000") & (census["AGEB"] != "0000")]
    totals = totals.assign(id=totals["ENTIDAD"] + totals["MUN"] + totals["LOC"] + totals["AGEB"])
    zone["pob"] = totals.set_index("id")["POBTOT"].astype(int).reindex(zone.index)
    polygons = gpd.read_file(AGEB_SHP)[["CVEGEO", "geometry"]].rename(columns={"CVEGEO": "id"})
    out = polygons.merge(zone.reset_index(), on="id").to_crs(access.CRS_METERS)
    if len(out) != len(zone) or out["pob"].isna().any():
        raise ValueError("Hay AGEB sin polígono o sin total en el censo")  # falla fuerte
    return out


def _round(coords):
    if isinstance(coords[0], float):
        return [round(coords[0], DECIMALS), round(coords[1], DECIMALS)]
    return [_round(c) for c in coords]


def write_geojson(polys: gpd.GeoDataFrame) -> Path:
    names = pd.read_csv(population.CENSUS_CSV, dtype=str, usecols=["MUN", "NOM_MUN"])
    names = names.drop_duplicates().set_index("MUN")["NOM_MUN"]
    simple = polys.geometry.simplify(SIMPLIFY_M).to_crs(4326)
    features = [
        {
            "type": "Feature",
            "properties": {"id": r.id, "mun": r.mun, "pob": int(r.pob), "pz": int(r.pz),
                           "mz": int(r.mz)},
            "geometry": {"type": g.geom_type, "coordinates": _round(mapping(g)["coordinates"])},
        }
        for r, g in zip(polys.itertuples(), simple, strict=True)
    ]
    muns = {m: str(names[m]) for m in sorted(polys["mun"].unique())}
    path = OUT_DIR / "agebs.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "municipios": muns,
                                "features": features}, ensure_ascii=False,
                               separators=(",", ":")), encoding="utf-8")
    return path


def build_day(day: str, polys: gpd.GeoDataFrame) -> Path:
    stops = gtfs.stops_served(day)
    points, _ = access.walk_access(day, stops=stops)
    stops_m = stops.to_crs(access.CRS_METERS)
    blocks, central, best, worst, no_street = population.block_classes(
        points, stops_m, population.FINE_EDGES
    )
    key, pob, valid = ageb_id(blocks["CVEGEO"]).to_numpy(), blocks["pob"].to_numpy(), ~no_street
    ids = list(polys["id"])
    hist = [histograms(key, k, pob, valid, ids) for k in (central, best, worst)]
    sin_calle = pd.Series(pob[no_street]).groupby(key[no_street]).sum()

    shape_routes = gtfs.shape_routes(day)
    shapes = gtfs.shapes().merge(shape_routes[["shape_id", "base_route"]].drop_duplicates(),
                                 on="shape_id")
    sets = route_sets(polys, stops_m, shapes.to_crs(access.CRS_METERS))

    trips = pd.read_csv(gtfs.GTFS_DIR / "trips.txt", dtype=str, usecols=["route_id", "service_id"])
    trips = trips[trips["service_id"].isin(gtfs.service_ids(day))]
    trips = trips.merge(gtfs.routes()[["route_id", "base_route", "route_long_name",
                                       "route_color"]], on="route_id")
    info = route_info(trips)
    used = sorted({r for _, a, b in sets.values() for r in (*a, *b)})
    data = {
        "day": day,
        "bin_m": BIN_M,
        "routes": {r: [info.at[r, "route_long_name"], info.at[r, "route_color"]] for r in used},
        "agebs": {
            a: [sets[a][0], sets[a][1], sets[a][2], hist[0][a], hist[1][a], hist[2][a],
                int(sin_calle.get(a, 0))]
            for a in ids
        },
        "gold": population.population_by_class(points, stops_m),
    }
    path = OUT_DIR / f"{day}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return path


def build() -> Path:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    polys = agebs()
    geo = write_geojson(polys)
    print(f"{len(polys)} AGEB -> {geo} ({geo.stat().st_size / 1024:.0f} KB)")
    for day in DAYS:
        path = build_day(day, polys)
        print(f"{day}: {path} ({path.stat().st_size / 1024:.0f} KB)")
    return OUT_DIR


if __name__ == "__main__":
    build()
