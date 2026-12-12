"""Сквозной тест собранного локального приложения в Chromium с временной библиотекой."""

import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen

import cv2
import numpy as np
from playwright.sync_api import expect, sync_playwright
import tifffile


def make_folder(directory):
    directory.mkdir()
    for i, x in enumerate([360, 430, 500]):
        img = np.full((640, 800, 3), 235, np.uint8)
        img[::16] = 155
        img[:, ::16] = 155
        cv2.circle(img, (x, 320), 114, (161, 65, 30), -1)
        cv2.circle(img, (x + 35, 320), 26, (235, 235, 235), -1)
        tifffile.imwrite(directory / f"{i}.tiff", img.astype(np.uint16) * 257, photometric="rgb")


def smoke(url, work):
    series = work / "run"
    make_folder(series)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1370, "height": 864})
        page.set_default_timeout(12000)
        issues = []
        page.on("pageerror", lambda e: issues.append(str(e)))
        page.on("console", lambda msg: issues.append(msg.text) if msg.type == "error" else None)
        page.on("response", lambda r: issues.append((r.status, r.url)) if r.status >= 400 else None)

        def local(route):
            if route.request.url.startswith(url + "/"):
                route.continue_()
            else:
                issues.append(route.request.url)
                route.abort()

        page.route("**/*", local)
        page.goto(url)

        def button(name):
            return page.get_by_role("button", name=name, exact=True)

        page.get_by_label("Выбрать папку").set_input_files(series)
        expect(page.get_by_text("Добавлено фото: 3", exact=True).first).to_be_visible(timeout=30000)
        expect(button("Метрики")).to_be_visible()
        page.keyboard.press("w")
        svg = page.locator(".lab-stage svg[viewBox]").first
        size = svg.bounding_box()
        with page.expect_response(
            lambda r: r.url.endswith("/measurements") and r.request.method == "POST"
        ) as measurement:
            svg.click(position=dict(x=size["width"] * 0.45, y=size["height"] * 0.5))
        assert measurement.value.ok
        button("Метрики").click()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text("16 бит")
        expect(dialog).to_contain_text("Чистая площадь")
        expect(dialog).to_contain_text("Канал R")
        button("Закрыть").click()
        page.locator(".lab-actions button").filter(has_text="Масштаб").first.click()
        with page.expect_download() as downloaded:
            page.get_by_text("Скачать оригинал", exact=True).click()
        assert downloaded.value.path().read_bytes() == (series / "0.tiff").read_bytes()
        page.get_by_label("Название установки").fill("Test 10x")
        button("Сохранить пресет").click()
        button("Закрыть").click()
        button("Серия").click()
        expect(page.get_by_label("Пресет оптики").locator("option:checked")).to_contain_text("Test 10x")
        page.get_by_text("Протоколы обработки", exact=False).click()
        page.get_by_label("Название протокола").fill("Test protocol")
        button("Сохранить протокол").click()
        dialog.get_by_role("checkbox").last.uncheck()
        expect(button("Обработать · 3")).to_be_visible()
        button("Выбрать · Test protocol").click()
        button("Обработать · 2").click()
        expect(dialog).not_to_be_visible()
        button("Серия").click()
        button("Проверить результаты").click()
        with page.expect_response(lambda r: r.url.endswith("/review")) as approved:
            page.keyboard.press("y")
        assert approved.value.json()["status"] == "approved"
        expect(page.get_by_text("2 / 2", exact=True)).to_be_visible()
        button("Отклонить · N").click()
        page.get_by_label("Причина отклонения").fill("Тест")
        with page.expect_response(lambda r: r.url.endswith("/review")) as rejected:
            button("Отклонить и продолжить").click()
        assert rejected.value.json()["reason"] == "Тест"
        page.set_viewport_size({"width": 390, "height": 844})
        expect(page.get_by_text("Отклонён Тест", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_response(lambda r: "/api/images?" in r.url) as listing:
            page.reload()
        images = listing.value.json()["images"]
        assert len(images) == 3
        assert sorted(img["review"]["status"] for img in images if img["review"]) == ["approved", "rejected"]
        assert sum(img["calibration"].get("reference") == "preset" for img in images) == 2
        assert not issues, issues
        browser.close()


def main():
    root = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = str(sock.getsockname()[1])
        url = "http://127.0.0.1:" + port
        env = {**os.environ, "PORT": port, "ONESCALE_DATA_DIR": str(work / "storage")}
        process = subprocess.Popen([root / "local.sh"], cwd=root, env=env)
        try:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError("Локальный сервер не запустился")
                try:
                    with urlopen(url + "/api/health", timeout=1) as r:
                        assert r.status == 200
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                raise TimeoutError("Сервер не ответил")
            smoke(url, work)
        finally:
            process.terminate()
            process.wait(timeout=20)
    print("OK · Chromium · TIFF · папка · клик · метрики · пресет · серия · проверка · перезагрузка")


if __name__ == "__main__":
    main()
