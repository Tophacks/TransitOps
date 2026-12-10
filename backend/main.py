from functools import lru_cache
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

from pydantic import BaseModel, Field, field_validator

import rail_ops
import security
from ion import IonPlan
from models import Bus
from scenario_result import case_result, simulation_result
from simulation_engine import (
    GEO_LAYOUT,
    INTERSECTION_GEO,
    INTERSECTION_LAYOUT,
    STOP_LAYOUT,
    YARD_GEO,
    TransitSimulation,
)


# Debug interfaces (interactive docs, the OpenAPI schema) exist only outside production.
_prod = security.production()
app = FastAPI(title="TransitOps API", version="0.2.0",
              docs_url=None if _prod else "/docs", redoc_url=None if _prod else "/redoc", openapi_url=None if _prod else "/openapi.json")
app.add_middleware(security.SecurityMiddleware)
GATE = security.HeavyGate()

_ID = r"^[A-Za-z0-9_.:-]{1,40}$"


class Command(BaseModel):
    minute: int = Field(ge=0, le=179)
    action: Literal["dispatch_spare", "reassign", "breakdown"]
    vehicle: str = Field(pattern=_ID)
    # "corridor", or a GTFS block on a modelled line
    target: str = Field(default="corridor", pattern=_ID)


class SimulationRequest(BaseModel):
    traffic_multiplier: float = Field(default=1.25, ge=0.5, le=3.0)
    train_delay: int = Field(default=5, ge=0, le=30)
    passenger_demand: int = Field(default=135, ge=10, le=500)
    # Buses assigned to this run's corridor service (not the regional inventory).
    fleet_size: int = Field(default=4, ge=1, le=12)
    # The regional inventory of conventional buses (grt.ca: "more than 300"); garage shares modelled.
    fleet_inventory: int = Field(default=300, ge=230, le=400)
    # A breakdown: "hold" (six-minute roadside hold, the original scenario) or "out_of_service"
    # (withdrawn; dispatch sends a ready spare from a garage). On the corridor or on a line.
    breakdown_kind: Literal["hold", "out_of_service"] = "hold"
    breakdown_target: Literal["corridor", "line"] = "corridor"
    breakdown_vehicle: str | None = Field(default=None, pattern=_ID)
    # Dispatcher orders from the Fleet panel, applied at their minute.
    commands: list[Command] = Field(default_factory=list, max_length=60)
    # Incidents during an ordinary run, drawn from `seed` before the run (incidents.py):
    # the same list for both policies. Rates per hour may be overridden.
    incidents: Literal["off", "natural"] = "off"
    # Regional spares the adaptive dispatcher may send when a station asks for capacity
    # and the corridor's yard is empty (0: never, the original behaviour).
    capacity_spares: int = Field(default=0, ge=0, le=3)
    incident_rates: dict[str, float] | None = Field(default=None, max_length=12)
    # Run length from 07:30. Scheduled lines need more than an hour for a round trip.
    duration_min: int = Field(default=60, ge=30, le=180)
    # Scheduled GRT lines run end to end (lines.json; build_lines.py).
    lines: list[str] = Field(default_factory=lambda: ["7"], max_length=8)
    # A station delay on a line: the stop's berths are unavailable (scenario).
    line_block_stop: str | None = Field(default=None, pattern=_ID)
    line_block_from_minute: int = Field(default=20, ge=0, le=179)
    line_block_to_minute: int = Field(default=28, ge=1, le=180)
    # Where the "missed_stop" demo happens: the first line bus due to stop there after this minute.
    missed_stop_stop: str = Field(default="2540", pattern=_ID)
    missed_stop_after_minute: int = Field(default=10, ge=0, le=179)
    demand_multiplier: float = Field(default=1.0, ge=0.5, le=3.0)
    surge_passengers: int = Field(default=0, ge=0, le=350)
    surge_minute: int | None = Field(default=None, ge=1, le=59)
    breakdown_minute: int | None = Field(default=None, ge=1, le=59)
    emergency_dispatch_minute: int | None = Field(default=None, ge=1, le=59)
    seed: int = Field(default=17, ge=0, le=1000000)
    ion_headway: int = Field(default=8, ge=4, le=20)
    # An extra platform hold at an ION terminal (e.g. a door fault): the train
    # standing at, or next to stop at, that platform cannot leave until it ends.
    platform_hold_terminal: Literal["fairway", "conestoga"] | None = None
    platform_hold_platform: Literal["1", "2"] = "2"
    platform_hold_minute: int = Field(default=20, ge=0, le=59)
    platform_hold_minutes: int = Field(default=12, ge=1, le=40)
    # A track closure on the ION line (e.g. track work): trains of that
    # direction divert over the other track if a valid single-track section
    # exists, else hold until it reopens.
    closure_track: Literal["north", "south"] | None = None
    closure_from_station: str = Field(default="Grand River Hospital Station", max_length=60)
    closure_to_station: str = Field(default="Central Station", max_length=60)
    closure_from_minute: int = Field(default=15, ge=0, le=59)
    closure_to_minute: int = Field(default=45, ge=1, le=90)
    # Dutton yard: a train found faulty on arrival at a terminal from this minute
    # is withdrawn and returns to the yard; a yard lead can be blocked.
    fault_terminal: Literal["fairway", "conestoga"] | None = None
    fault_minute: int = Field(default=15, ge=0, le=59)
    yard_block_lead: Literal["north", "south"] | None = None
    yard_block_from_minute: int = Field(default=10, ge=0, le=59)
    yard_block_to_minute: int = Field(default=50, ge=1, le=90)
    # UW Station: a berth occupied by an out-of-service bus, or the Phillip Street exit blocked.
    uw_block: Literal["berth", "exit"] | None = None
    uw_block_berth: str = Field(default="P6-1078-1", pattern=_ID)
    uw_block_from_minute: int = Field(default=10, ge=0, le=59)
    uw_block_to_minute: int = Field(default=58, ge=1, le=90)
    # Private cars on Phillip Street southbound (UW Station exit) and driver errors.
    uw_cars: Literal["light", "moderate", "heavy"] = "moderate"
    # Cars in the shared-traffic lanes modelled on Route 7 (King / KCI curbside stop, Fairway bay exit).
    line_cars: Literal["light", "moderate", "heavy"] = "moderate"
    driver_error: Literal["overshoot", "overshoot_blocked", "missed_berth", "wrong_turn", "missed_stop", "seeded"] | None = None
    driver_error_rate: float = Field(default=0.2, ge=0.0, le=1.0)
    error_seed: int = Field(default=17, ge=0, le=1000000)
    # A train overshooting a platform (opt-in); recovery through Rail Control.
    rail_overshoot_station: str | None = Field(default=None, max_length=60)
    rail_overshoot_direction: Literal["north", "south"] = "north"
    rail_overshoot_minute: int = Field(default=10, ge=0, le=59)
    rail_overshoot_metres: float = Field(default=12.0, ge=2.0, le=40.0)

    @field_validator("lines")
    @classmethod
    def _unique_lines(cls, v):
        if any(not x or len(x) > 8 or not x.isalnum() for x in v):
            raise ValueError("line ids are short alphanumeric route numbers")
        return list(dict.fromkeys(v))

    @field_validator("incident_rates")
    @classmethod
    def _rates(cls, v):
        if v and any(not (0.0 <= x <= 20.0) for x in v.values()):
            raise ValueError("incident rates are per hour, 0 to 20")
        return v


def network_definition():
    stops = [
        {
            "id": stop_id,
            "name": name,
            "x": x,
            "y": y,
            "lon": GEO_LAYOUT[stop_id][0],
            "lat": GEO_LAYOUT[stop_id][1],
        }
        for stop_id, (name, x, y) in STOP_LAYOUT.items()
    ]
    intersections = [
        {
            "id": iid,
            "name": name,
            "x": x,
            "y": y,
            "lon": INTERSECTION_GEO[iid][0],
            "lat": INTERSECTION_GEO[iid][1],
        }
        for iid, (name, x, y, _offset) in INTERSECTION_LAYOUT.items()
    ]
    return {
        "yard": {
            "id": "YARD",
            "name": "Corridor Staging Yard",
            "x": 88.0,
            "y": 88.0,
            "lon": YARD_GEO[0],
            "lat": YARD_GEO[1],
        },
        "stops": stops,
        "intersections": intersections,
        "route_order": [
            "UW",
            "WATERLOO_SQUARE",
            "GRAND_RIVER_HOSPITAL",
            "CENTRAL",
        ],
        "passengers_per_sprite": 6,
        "corridor_name": "Waterloo Corridor Test Scenario",
    }


def platform_hold(payload: SimulationRequest):
    if payload.platform_hold_terminal is None:
        return None
    return {
        "terminal": payload.platform_hold_terminal,
        "platform": payload.platform_hold_platform,
        "minute": payload.platform_hold_minute,
        "minutes": payload.platform_hold_minutes,
        "reason": "door fault",
    }


def closures(payload: SimulationRequest):
    if payload.closure_track is None:
        return None
    import rail_ops
    names = {st["name"] for st in rail_ops.NETWORK["stations"][payload.closure_track]}
    for name in (payload.closure_from_station, payload.closure_to_station):
        if name not in names:
            raise HTTPException(status_code=422, detail=f"{name!r} is not a {payload.closure_track}bound ION station")
    return [{
        "id": "C1", "track": payload.closure_track,
        "from_station": payload.closure_from_station, "to_station": payload.closure_to_station,
        "from_minute": payload.closure_from_minute, "to_minute": max(payload.closure_from_minute + 1, payload.closure_to_minute),
        "reason": "track work",
    }]


def incident_list(payload: SimulationRequest):
    if payload.incidents != "natural":
        return []
    from incidents import RATES, generate
    unknown = set(payload.incident_rates or {}) - set(RATES)
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown incident kinds: {', '.join(sorted(unknown))}")
    return generate(payload.seed, payload.duration_min, payload.incident_rates, payload.fleet_size, tuple(payload.lines))


def fault(payload: SimulationRequest):
    if payload.fault_terminal is None:
        drawn = next((i for i in incident_list(payload) if i["kind"] == "train_fault"), None)
        return {"terminal": drawn["terminal"], "minute": drawn["minute"]} if drawn else None
    return {"terminal": payload.fault_terminal, "minute": payload.fault_minute}


def yard_block(payload: SimulationRequest):
    if payload.yard_block_lead is None:
        return None
    return {"lead": payload.yard_block_lead, "from_minute": payload.yard_block_from_minute,
            "to_minute": max(payload.yard_block_from_minute + 1, payload.yard_block_to_minute)}


def driver_errors(payload: SimulationRequest):
    """Driver errors: off, seeded (reproducible from error_seed), or a demo on B101's first UW visit."""
    e = payload.driver_error
    if e is None:
        if payload.incidents == "natural":
            from incidents import DRIVER_ERROR_RATE
            return {"mode": "seeded", "rate": DRIVER_ERROR_RATE, "seed": payload.seed}
        return None
    if e == "seeded":
        return {"mode": "seeded", "rate": payload.driver_error_rate, "seed": payload.error_seed}
    if e == "missed_stop":
        return {"mode": "demo", "kind": "missed_stop", "where": payload.missed_stop_stop, "once": True,
                "after_s": payload.missed_stop_after_minute * 60.0}
    demo = {"overshoot": ("overshoot", "P6"), "overshoot_blocked": ("overshoot", "P6"),
            "missed_berth": ("missed_berth", "P4"), "wrong_turn": ("wrong_turn", "exit")}[e]
    out = {"mode": "demo", "kind": demo[0], "vehicle": "B101", "visit": 1, "where": demo[1], "metres": 6.0}
    if e == "overshoot_blocked":
        out["follower"] = True
    return out


def lines(payload: SimulationRequest):
    from lines import LINES
    unknown = [r for r in payload.lines if r not in LINES["routes"]]
    if unknown:
        raise HTTPException(status_code=422, detail=f"routes not modelled: {', '.join(unknown)}; "
                                                    f"modelled: {', '.join(sorted(LINES['routes']))}")
    return tuple(payload.lines)


def line_block(payload: SimulationRequest):
    if payload.line_block_stop is None:
        return None
    from lines import LINES
    if payload.line_block_stop not in LINES["stops"]:
        raise HTTPException(status_code=422, detail=f"stop {payload.line_block_stop} is not on a modelled line")
    return {"stop": payload.line_block_stop, "from_s": payload.line_block_from_minute * 60.0,
            "to_s": max(payload.line_block_from_minute + 1, payload.line_block_to_minute) * 60.0}


def rail_overshoot(payload: SimulationRequest):
    if not payload.rail_overshoot_station:
        return None
    names = {st["name"] for st in rail_ops.NETWORK["stations"][payload.rail_overshoot_direction]}
    if payload.rail_overshoot_station not in names:
        raise HTTPException(status_code=422, detail=f"{payload.rail_overshoot_station!r} is not an ION station")
    return {"station": payload.rail_overshoot_station, "direction": payload.rail_overshoot_direction,
            "after_minute": payload.rail_overshoot_minute, "metres": payload.rail_overshoot_metres}


def uw_block(payload: SimulationRequest):
    if payload.uw_block is None:
        return None
    import uw_station
    window = {"from_s": payload.uw_block_from_minute * 60.0,
              "to_s": max(payload.uw_block_from_minute + 1, payload.uw_block_to_minute) * 60.0}
    if payload.uw_block == "exit":
        return {"exit": True, **window}
    if payload.uw_block_berth not in uw_station.BERTHS:
        raise HTTPException(status_code=422, detail=f"{payload.uw_block_berth!r} is not a UW Station berth")
    return {"berth": payload.uw_block_berth, **window}


def ion_plan(payload: SimulationRequest, reassign: bool = True):
    """The ION run: physical trains through both terminals. The adaptive case
    lets dispatch give a threatened trip to another train; the baseline only
    holds departures."""
    return IonPlan(duration_min=payload.duration_min, reassign=reassign, **rail_settings(payload))


def rail_settings(payload):
    return dict(
        headway_min=payload.ion_headway,
        transfer_demand=payload.passenger_demand,
        delay_min=payload.train_delay,
        platform_hold=platform_hold(payload),
        closures=closures(payload),
        fault=fault(payload),
        yard_block=yard_block(payload),
        rail_overshoot=rail_overshoot(payload),
    )


def bus_settings(payload, horizon_min=None):
    """The bus side of a run. `horizon_min`: how far ahead scheduled lines and natural
    incidents are prepared (continuous runs; otherwise the run length)."""
    horizon = horizon_min or payload.duration_min
    return dict(
        traffic_multiplier=payload.traffic_multiplier,
        seed=payload.seed,
        demand_multiplier=payload.demand_multiplier,
        surge_minute=payload.surge_minute,
        surge_passengers=payload.surge_passengers,
        breakdown_minute=payload.breakdown_minute,
        emergency_dispatch_minute=payload.emergency_dispatch_minute,
        uw_block=uw_block(payload),
        uw_cars=payload.uw_cars,
        driver_errors=driver_errors(payload),
        lines=lines(payload),
        line_block=line_block(payload),
        line_cars=payload.line_cars,
        fleet_inventory=payload.fleet_inventory,
        breakdown_kind=payload.breakdown_kind,
        breakdown_target=payload.breakdown_target,
        breakdown_vehicle=payload.breakdown_vehicle,
        commands=[c.model_dump() for c in payload.commands],
        horizon_min=horizon,
        incidents=incident_list(payload),
        capacity_spares=payload.capacity_spares,
    )


def run_case(payload: SimulationRequest, intelligent: bool):
    sim = TransitSimulation(
        buses=[Bus(f"B{101 + i}") for i in range(payload.fleet_size)],
        ion_plan=ion_plan(payload, reassign=intelligent),
        intelligent=intelligent,
        duration=payload.duration_min,
        **bus_settings(payload),
    )
    metrics = sim.run()
    return case_result(sim, metrics, payload.uw_cars, sim.garages)


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "TransitOps", "version": "0.2.0"}


def _simulate(payload: SimulationRequest):
    baseline = run_case(payload, intelligent=False)
    smart = run_case(payload, intelligent=True)

    return simulation_result(payload.model_dump(), network_definition(), baseline, smart, incident_settings(payload))


async def _gated(fn, *args):
    """Bounded concurrency + execution timeout for the CPU-heavy endpoints."""
    try:
        return await GATE.run(fn, *args)
    except security.Busy:
        return JSONResponse({"detail": "the simulator is busy; retry shortly"}, status_code=503, headers={"Retry-After": "5"})
    except security.JobTimeout:
        return JSONResponse({"detail": "the simulation took too long; shorten the run"}, status_code=504)


@app.post("/api/simulate")
async def simulate(payload: SimulationRequest):
    return await _gated(_simulate, payload)


# Scheduled lines and their riders are prepared this far ahead of 07:30.
CONTINUOUS_HORIZON_MIN = 300

# The browser worker runs the same standard-library-only engine. Serve an
# explicit list so a request cannot select any other file in the deployment.
WORKER_MODULES = ("continuous.py", "scenario_result.py", "simulation_engine.py", "ion.py",
                  "rail_ops.py", "yard_ops.py", "corridor.py", "uw_station.py", "road_traffic.py",
                  "drivers.py", "models.py", "garage_ops.py", "waterloo_corridor.json",
                  "ion_terminals.json", "ion_network.json", "ion_platforms.json", "uw_station.json",
                  "uw_roads.json", "bus_garages.json", "lines.py", "line_driver.py", "fleet.py", "lines.json", "deadheads.json", "incidents.py")


@lru_cache(maxsize=1)
def worker_sources():
    root = Path(__file__).resolve().parent
    return {name: (root / name).read_text(encoding="utf-8") for name in WORKER_MODULES}


def incident_settings(payload):
    return {"mode": payload.incidents, "seed": payload.seed, "list": incident_list(payload)}


@app.post("/api/simulate/continuous")
async def continuous_settings(payload: SimulationRequest):
    return await _gated(_continuous_settings, payload)


def _continuous_settings(payload: SimulationRequest):
    return {
        "scenario": payload.model_dump(),
        # Drawn once from the seed, before either policy acts: both runs get this list.
        "incidents": incident_settings(payload),
        "network": network_definition(),
        "rail": rail_settings(payload),
        "bus": bus_settings(payload, CONTINUOUS_HORIZON_MIN),
        "sources": worker_sources(),
    }
