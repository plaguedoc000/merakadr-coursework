"""Одна точка входа для лабораторной установки. Запускать одним процессом на loopback."""

import os

from fastapi import Request
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

os.environ["FLIDA_CLIENT_ID"] = ""
os.environ["ONESCALE_OFFLINE"] = "1"

from . import config
from .main import app

app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "[::1]"])


@app.middleware("http")
async def local_only(request: Request, call_next):
    if request.headers.get("origin", str(request.base_url).rstrip("/")) != str(request.base_url).rstrip("/"):
        return Response(status_code=403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; "
        "script-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'"
    )
    return response


app.mount("/", StaticFiles(directory=config.ROOT_DIR / "frontend/dist", html=True), name="local")
