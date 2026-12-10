import asyncio
import logging
import os
import sys

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

try:
    import security            # copied next to this file by the Dockerfile
except ImportError:            # local development from a checkout: the single source is backend/security.py
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
    import security

from network_manager import ensure_network, network_file, network_ready, route_file
from traci_controller.runner import SumoSession


_prod = security.production()
app = FastAPI(
    title="TransitOps SUMO Service",
    version="0.3.1",
    description="Cloud-hosted SUMO + TraCI simulation service for TransitOps.",
    docs_url=None if _prod else "/docs", redoc_url=None if _prod else "/redoc", openapi_url=None if _prod else "/openapi.json",
)

# TRANSITOPS_ALLOWED_ORIGINS="https://transitops-phi.vercel.app" is required in production: the browser origin of the WebSocket is checked against it
# and CORS is limited to it. Unset (local development) keeps the permissive behaviour.
ORIGINS = [o.strip() for o in os.environ.get("TRANSITOPS_ALLOWED_ORIGINS", "").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS or ([] if _prod else ["*"]),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["content-type"],
)
app.add_middleware(security.SecurityMiddleware, heavy_paths=("/network/ensure",), heavy_per_min=3)
NETWORK_LOCK = asyncio.Lock()


@app.get("/")
def root():
    return {
        "service": "TransitOps SUMO",
        "status": "online",
        "network_ready": network_ready(),
        "websocket": "/ws/simulation",
    }


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "TransitOps SUMO",
        "engine": "SUMO + TraCI",
        "network_ready": network_ready(),
    }


@app.get("/scenario")
def scenario():
    return {
        "id": "waterloo-corridor",
        "name": "Waterloo Corridor Test Scenario",
        "network_source": "Locally generated SUMO test corridor",
        "network_ready": network_ready(),
        **({} if _prod else {"network_asset": str(network_file()), "route_asset": str(route_file())}),     # server paths are not for the public
        "storage": "small deterministic generated assets",
    }


@app.post("/network/ensure")
async def build_network():
    async with NETWORK_LOCK:                       # one build at a time; repeated calls just find it ready
        result = await asyncio.to_thread(ensure_network)
    return {"status": "ready", **result}


@app.websocket("/ws/simulation")
async def simulation_socket(websocket: WebSocket):
    await websocket.accept()
    session = SumoSession()

    try:
        if not network_ready():
            await websocket.send_json(
                {
                    "type": "status",
                    "status": "building_network",
                    "message": "SUMO corridor asset is missing; rebuilding the local test network.",
                }
            )
            await asyncio.to_thread(ensure_network)

        await websocket.send_json(
            {
                "type": "status",
                "status": "starting",
                "message": "Starting SUMO + TraCI simulation",
            }
        )

        async for snapshot in session.stream():
            await websocket.send_json({"type": "simulation", "data": snapshot})

        await websocket.send_json(
            {
                "type": "status",
                "status": "complete",
                "message": "SUMO simulation complete",
            }
        )
    except WebSocketDisconnect:
        pass
    except Exception:
        logging.getLogger("transitops.sumo").exception("simulation session failed")
        try:
            await websocket.send_json(
                {
                    "type": "error",
                    "message": "the simulation stopped unexpectedly",
                }
            )
        except Exception:
            pass
    finally:
        session.close()
