"""Авторизация пользователей: встроенные аккаунты МераКадр (логин + пароль) и опциональный Флида ID.

После входа рабочее пространство пользователя (снимки, папки, измерения) привязывается к его аккаунту
для синхронизации между устройствами и изоляции от других пользователей.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Optional

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from .. import config
from ..errors import AppError
from ..sessions import Sessions
from ..storage import Store, user_group
from ..users import Users

router = APIRouter(prefix="/api/auth", tags=["Вход"])
sessions = Sessions(config.DATA_DIR / "sessions.json", config.SESSION_DAYS)
users = Users(config.DATA_DIR / "users.json")
COOKIE = "onescale_session"

_store: Store | None = None


def set_store(store: Store) -> None:
    global _store
    _store = store


def current_user(request: Request) -> dict | None:
    return sessions.get(request.cookies.get(COOKIE))


def check_image_access(meta: dict, user: dict | None) -> None:
    """Проверяет право доступа к снимку: приватные фото аккаунта недоступны гостям и другим пользователям."""
    owner_id = meta.get("owner_id")
    if owner_id is None:
        return
    if user is None:
        raise AppError("AUTH_REQUIRED", "Войдите в аккаунт для доступа к этому снимку", 401)
    if user.get("id") != owner_id:
        raise AppError("FORBIDDEN", "Нет доступа к этому снимку", 403)


def check_group_access(group: str | None, user: dict | None) -> None:
    """Запрещает чтение или изменение чужой приватной группы вида user:<id>."""
    if not group or not group.startswith("user:"):
        return
    if user is None:
        raise AppError("AUTH_REQUIRED", "Войдите в аккаунт для доступа к этой библиотеке", 401)
    if group != user_group(user["id"]):
        raise AppError("FORBIDDEN", "Нет доступа к чужой библиотеке", 403)


class FlidaLogin(BaseModel):
    access_token: str = Field(..., min_length=1, max_length=4096, description="access_token из Web SDK Флиды")
    guest_group: Optional[str] = Field(None, max_length=100, description="Гостевая группа браузера для переноса снимков в аккаунт")


class RegisterRequest(BaseModel):
    login: str = Field(..., min_length=1, max_length=128, description="Адрес электронной почты")
    password: str = Field(..., min_length=1, max_length=128, description="Пароль (от 8 символов, буквы и цифры)")
    name: Optional[str] = Field(None, max_length=100, description="Отображаемое имя")
    guest_group: Optional[str] = Field(None, max_length=100, description="Гостевая группа браузера для переноса снимков")


class LoginRequest(BaseModel):
    login: str = Field(..., min_length=1, max_length=128)
    password: str = Field(..., min_length=1, max_length=128)
    guest_group: Optional[str] = Field(None, max_length=100)


def flida_userinfo(access_token: str) -> dict | None:
    """Данные пользователя от Флиды; None — Флида токен не приняла."""
    req = urllib.request.Request(config.FLIDA_USERINFO_URL, headers={
        "Authorization": f"Bearer {access_token}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 401:
            return None
        raise AppError("FLIDA_UNAVAILABLE", f"Флида ID ответил ошибкой {e.code}. Попробуйте ещё раз", 502)
    except (OSError, ValueError):
        raise AppError("FLIDA_UNAVAILABLE", "Флида ID не отвечает. Попробуйте ещё раз", 502)
    if not isinstance(data, dict) or not isinstance(data.get("sub"), str) or not data["sub"]:
        raise AppError("FLIDA_UNAVAILABLE", "Флида ID ответил непонятно. Попробуйте ещё раз", 502)
    return data


def display_name(info: dict) -> str:
    """Какие поля придут, зависит от доступов в консоли Флиды — берём первое, что есть."""
    full = " ".join(str(info[k]).strip() for k in ("given_name", "family_name") if info.get(k))
    for name in (info.get("nickname"), full, info.get("email")):
        if isinstance(name, str) and name.strip():
            return name.strip()[:100]
    return "Пользователь Флида ID"


def _is_https(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return request.url.scheme == "https" or proto == "https"


def _establish_session(user: dict, guest_group: str | None, request: Request, response: Response) -> dict:
    claimed = _store.claim_workspace(guest_group, user["id"]) if (_store and guest_group) else 0
    sessions.delete(request.cookies.get(COOKIE))
    response.set_cookie(
        COOKIE,
        sessions.create(user),
        max_age=config.SESSION_DAYS * 86400,
        httponly=True,
        samesite="lax",
        secure=_is_https(request),
    )
    return {"user": user, "claimed_images": claimed}


@router.get("/me", summary="Кто вошёл (user = null — гость) и Client ID Флиды, если настроен")
def me(request: Request):
    return {"user": current_user(request), "flida_client_id": config.FLIDA_CLIENT_ID or None}


@router.post("/register", summary="Создать аккаунт МераКадр и перенести текущие гостевые снимки")
def register(body: RegisterRequest, request: Request, response: Response):
    user = users.register(body.login, body.password, body.name)
    return _establish_session(user, body.guest_group, request, response)


@router.post("/login", summary="Войти по email и паролю")
def login(body: LoginRequest, request: Request, response: Response):
    user = users.authenticate(body.login, body.password)
    if user is None:
        raise AppError("INVALID_CREDENTIALS", "Неверный email или пароль", 401)
    return _establish_session(user, body.guest_group, request, response)


@router.post("/flida", summary="Войти через Флида ID: access_token → сессия в cookie")
def login_flida(body: FlidaLogin, request: Request, response: Response):
    if not config.FLIDA_CLIENT_ID:
        raise AppError("FLIDA_NOT_CONFIGURED", "Вход через Флида ID не настроен: заполните FLIDA_CLIENT_ID в .env", 503)
    info = flida_userinfo(body.access_token)
    if info is None:
        raise AppError("FLIDA_TOKEN_REJECTED", "Флида ID не подтвердил вход. Войдите ещё раз", 401)
    user = {"id": info["sub"], "name": display_name(info)}
    return _establish_session(user, body.guest_group, request, response)


@router.post("/logout", summary="Выйти из аккаунта")
def logout(request: Request, response: Response):
    sessions.delete(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, httponly=True, samesite="lax", secure=_is_https(request))
    return {"user": None}
