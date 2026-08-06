"""JarvOS optional FastAPI backend.

Same canon as web-template: `GET /health` -> {"status":"ok"}. Native shells
(Tauri/Capacitor) call it over https when sync/billing is needed.
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings

app = FastAPI(title="JarvOS")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
