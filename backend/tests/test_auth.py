import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.routers import auth

# Флида в тестах не нужна: подменяем ответ UserInfo. Пользователь выдуманный
FAKE_USER = {"sub": "v1.test-sub", "given_name": "Иван", "family_name": "Тестов", "email": "ivan@example.com"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config, "FLIDA_CLIENT_ID", "test-client-id")
    monkeypatch.setattr(auth, "flida_userinfo", lambda token: FAKE_USER if token == "good-token" else None)
    return TestClient(app)


def test_login_me_logout(client):
    r = client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json() == {"user": None, "flida_client_id": "test-client-id"}

    r = client.post("/api/auth/flida", json={"access_token": "good-token"})
    assert r.status_code == 200, r.text
    assert r.json()["user"] == {"id": "v1.test-sub", "name": "Иван Тестов"}
    cookie = r.cookies.get(auth.COOKIE)
    assert cookie and "httponly" in r.headers["set-cookie"].lower()
    # в файле сессий только хэш ключа, сам ключ не хранится
    assert cookie not in auth.sessions.path.read_text(encoding="utf-8")

    assert client.get("/api/auth/me").json()["user"]["name"] == "Иван Тестов"

    assert client.post("/api/auth/logout").json() == {"user": None}
    # старый ключ после выхода больше не пускает
    client.cookies.set(auth.COOKIE, cookie)
    assert client.get("/api/auth/me").json()["user"] is None


def test_rejected_token(client):
    r = client.post("/api/auth/flida", json={"access_token": "stolen"})
    assert r.status_code == 401
    assert r.json()["detail"]["code"] == "FLIDA_TOKEN_REJECTED"
    assert auth.COOKIE not in r.cookies


def test_fake_cookie_is_not_a_session(client):
    client.cookies.set(auth.COOKIE, "made-up")
    assert client.get("/api/auth/me").json()["user"] is None


def test_not_configured(client, monkeypatch):
    monkeypatch.setattr(config, "FLIDA_CLIENT_ID", "")
    assert client.get("/api/auth/me").json()["flida_client_id"] is None
    r = client.post("/api/auth/flida", json={"access_token": "good-token"})
    assert r.status_code == 503
    assert r.json()["detail"]["code"] == "FLIDA_NOT_CONFIGURED"


@pytest.mark.parametrize("info, name", [
    ({"sub": "x", "nickname": "Тестов И."}, "Тестов И."),
    ({"sub": "x", "given_name": "Иван"}, "Иван"),
    ({"sub": "x", "email": "ivan@example.com"}, "ivan@example.com"),
    ({"sub": "x"}, "Пользователь Флида ID"),
])
def test_display_name(info, name):
    assert auth.display_name(info) == name


def test_health_still_ok(client):
    assert client.get("/api/health").json()["status"] == "ok"


def _sample_png() -> bytes:
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (220, 220, 220)).save(buf, "PNG")
    return buf.getvalue()


@pytest.mark.parametrize("bad_email", [
    "not-an-email",
    "user@",
    "@example.com",
    "user@localhost",
    "user@domain.c",
    "a..b@example.com",
    "with space@example.com",
])
def test_register_rejects_invalid_email(bad_email):
    c = TestClient(app)
    r = c.post("/api/auth/register", json={"login": bad_email, "password": "Password1"})
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "BAD_EMAIL"


@pytest.mark.parametrize("weak_password", [
    "short1",
    "onlyletters",
    "12345678",
    "        ",
])
def test_register_rejects_weak_password(weak_password):
    c = TestClient(app)
    r = c.post("/api/auth/register", json={"login": "valid@example.com", "password": weak_password})
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "BAD_PASSWORD"


def test_local_register_login_and_duplicate():
    c = TestClient(app)
    r = c.post("/api/auth/register", json={"login": "doctor@lab.example.com", "password": "secret123", "name": "Др. Смирнов"})
    assert r.status_code == 200, r.text
    user = r.json()["user"]
    assert user["name"] == "Др. Смирнов"
    assert user["email"] == "doctor@lab.example.com"
    assert user["id"].startswith("local.")
    assert r.json()["claimed_images"] == 0
    assert c.get("/api/auth/me").json()["user"] == user

    # дубликат email (без учёта регистра) отклоняется
    r_dup = c.post("/api/auth/register", json={"login": "DOCTOR@lab.example.com", "password": "secret123"})
    assert r_dup.status_code == 409
    assert r_dup.json()["detail"]["code"] == "EMAIL_TAKEN"

    # выход и повторный вход
    c.post("/api/auth/logout")
    assert c.get("/api/auth/me").json()["user"] is None

    r_bad = c.post("/api/auth/login", json={"login": "doctor@lab.example.com", "password": "wrong"})
    assert r_bad.status_code == 401

    r_ok = c.post("/api/auth/login", json={"login": "doctor@lab.example.com", "password": "secret123"})
    assert r_ok.status_code == 200
    assert r_ok.json()["user"] == user


def test_workspace_claim_cross_device_sync_and_isolation():
    guest_group = "сессия-guest-claim-1"
    png = _sample_png()

    # 1. Гость на «телефоне» загружает фото в папку до входа
    phone = TestClient(app)
    up = phone.post(
        "/api/images",
        files=[("files", ("wound1.png", png, "image/png"))],
        data={"detect": "false", "group": guest_group, "folder_path": "Серия 1"},
    )
    assert up.status_code == 200, up.text
    img_id = up.json()["images"][0]["id"]

    # 2. Регистрируется и передаёт guest_group — гостевое фото и папка переносятся в аккаунт
    reg = phone.post(
        "/api/auth/register",
        json={"login": "alice@example.com", "password": "password1", "name": "Алиса", "guest_group": guest_group},
    )
    assert reg.status_code == 200, reg.text
    assert reg.json()["claimed_images"] == 1
    alice_id = reg.json()["user"]["id"]
    alice_group = f"user:{alice_id}"

    # 3. Второе устройство («ноутбук») входит под Алисой и видит то же фото и папку
    laptop = TestClient(app)
    login = laptop.post("/api/auth/login", json={"login": "alice@example.com", "password": "password1"})
    assert login.status_code == 200
    imgs = laptop.get("/api/images").json()["images"]
    assert [i["id"] for i in imgs] == [img_id]
    assert laptop.get("/api/folders", params={"group": alice_group}).json()["folders"] == ["Серия 1"]
    assert laptop.get(f"/api/images/{img_id}/file").status_code == 200

    # 3б. Телефон делает ЕЩЁ один снимок уже после входа — ноутбук сразу получает его из /api/images
    up2 = phone.post(
        "/api/images",
        files=[("files", ("phone_shot2.png", png, "image/png"))],
        data={"detect": "false", "group": alice_group},
    )
    assert up2.status_code == 200, up2.text
    img2_id = up2.json()["images"][0]["id"]
    laptop_ids = {i["id"] for i in laptop.get("/api/images").json()["images"]}
    assert laptop_ids == {img_id, img2_id}

    # 4. Гость (без входа) НЕ может прочитать приватный снимок Алисы и не видит его в списке
    anon = TestClient(app)
    assert anon.get(f"/api/images/{img_id}").status_code == 401
    assert anon.get(f"/api/images/{img_id}/file").status_code == 401
    assert anon.get("/api/export.csv", params={"image_ids": img_id}).status_code == 401
    assert anon.get("/api/folders", params={"group": alice_group}).status_code == 401
    assert img_id not in [i["id"] for i in anon.get("/api/images").json()["images"]]

    # 5. Другой пользователь (Боб) получает 403 при попытке доступа к снимку или папке Алисы
    bob = TestClient(app)
    assert bob.post("/api/auth/register", json={"login": "bob@example.com", "password": "password2"}).status_code == 200
    assert bob.get(f"/api/images/{img_id}").status_code == 403
    assert bob.get(f"/api/images/{img_id}/file").status_code == 403
    assert bob.delete(f"/api/images/{img_id}").status_code == 403
    assert bob.get("/api/export.csv", params={"image_ids": img_id}).status_code == 403
    assert bob.get("/api/export.zip", params={"image_ids": img_id}).status_code == 403
    assert bob.post("/api/compare", json={"image_ids": [img_id]}).status_code == 403
    assert bob.get("/api/folders", params={"group": alice_group}).status_code == 403
    assert bob.get("/api/images").json()["images"] == []

    # 6. После выхода на ноутбуке приватные снимки Алисы больше недоступны
    laptop.post("/api/auth/logout")
    assert laptop.get(f"/api/images/{img_id}").status_code == 401
    assert laptop.get("/api/images", params={"group": guest_group}).json()["images"] == []

