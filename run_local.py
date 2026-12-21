"""Локальный офлайн-запуск «МераКадр — Доклиника».

Все фотографии, калибровки и таблицы хранятся только на этом компьютере.
"""
from __future__ import annotations

import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

ROOT = Path(__file__).resolve().parent
BACKEND = ROOT / "backend"
DATA_DIR = ROOT / "local_data"


def _find_free_port(start: int = 8000, tries: int = 50) -> int:
    for port in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("Не удалось найти свободный локальный порт")


def _open_when_ready(url: str) -> None:
    health = url.rstrip("/") + "/api/health"
    for _ in range(80):
        try:
            with urllib.request.urlopen(health, timeout=1) as resp:
                if resp.status == 200:
                    webbrowser.open(url)
                    return
        except Exception:
            time.sleep(0.25)


def main() -> None:
    os.environ["ONESCALE_OFFLINE"] = "1"
    os.environ["FLIDA_CLIENT_ID"] = ""
    os.environ.setdefault("ONESCALE_DATA_DIR", str(DATA_DIR))
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if str(BACKEND) not in sys.path:
        sys.path.insert(0, str(BACKEND))

    port = _find_free_port(8000)
    url = f"http://127.0.0.1:{port}/"
    print("=" * 64)
    print("МераКадр — локальный офлайн-режим (без облака)")
    print(f"Адрес в браузере: {url}")
    print(f"Хранилище данных: {DATA_DIR}")
    print("Все снимки и расчёты остаются исключительно на этом ПК.")
    print("Для остановки закройте окно или нажмите Ctrl+C.")
    print("=" * 64)

    threading.Thread(target=_open_when_ready, args=(url,), daemon=True).start()
    uvicorn.run("app.local:app", host="127.0.0.1", port=port, log_level="info")


if __name__ == "__main__":
    main()
