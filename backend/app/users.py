"""Локальные аккаунты пользователей: data/users.json. База данных не нужна.

Пароли хранятся в виде scrypt-хэша со случайной солью; сверка — через hmac.compare_digest.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .errors import AppError

_EMAIL_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@"
    r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$"
)
_HAS_LETTER = re.compile(r"[A-Za-zА-Яа-яЁё]")
_HAS_DIGIT = re.compile(r"\d")


def _hash_password(password: str, salt: bytes) -> str:
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return dk.hex()


def _normalize_email(raw: str) -> str:
    email = raw.strip().lower()
    if len(email) > 128 or ".." in email or not _EMAIL_RE.match(email):
        raise AppError(
            "BAD_EMAIL",
            "Введите корректный адрес электронной почты, например name@example.com",
            422,
        )
    return email


def _validate_password(password: str) -> None:
    if len(password) < 8:
        raise AppError("BAD_PASSWORD", "Пароль должен содержать не менее 8 символов", 422)
    if len(password) > 128:
        raise AppError("BAD_PASSWORD", "Пароль не должен превышать 128 символов", 422)
    if not password.strip() or any(ord(ch) < 32 for ch in password):
        raise AppError("BAD_PASSWORD", "Пароль содержит недопустимые символы", 422)
    if not _HAS_LETTER.search(password) or not _HAS_DIGIT.search(password):
        raise AppError(
            "BAD_PASSWORD",
            "Пароль должен содержать как минимум одну букву и одну цифру",
            422,
        )


def _default_name(email: str) -> str:
    head = email.split("@", 1)[0].strip()
    return (head or email)[:100]


class Users:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._by_login: dict[str, dict] = {}
        try:
            loaded = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self._by_login = loaded
        except (OSError, ValueError):
            pass

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._by_login, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self.path)

    def register(self, login: str, password: str, name: str | None = None) -> dict:
        norm = _normalize_email(login)
        _validate_password(password)
        clean_name = (name or "").strip()[:100] or _default_name(norm)
        salt = secrets.token_bytes(16)
        pw_hash = _hash_password(password, salt)
        created_at = datetime.now(timezone.utc).isoformat()
        with self._lock:
            if norm in self._by_login:
                raise AppError("EMAIL_TAKEN", "Аккаунт с этим email уже зарегистрирован", 409)
            user_id = f"local.{uuid.uuid4().hex[:16]}"
            self._by_login[norm] = {
                "id": user_id,
                "email": norm,
                "login": norm,
                "name": clean_name,
                "salt": salt.hex(),
                "hash": pw_hash,
                "created_at": created_at,
            }
            self._save()
            return {"id": user_id, "name": clean_name, "email": norm}

    def authenticate(self, login: str, password: str) -> dict | None:
        norm = login.strip().lower()
        if not norm or not password:
            return None
        with self._lock:
            rec = self._by_login.get(norm)
        if not rec:
            return None
        try:
            salt = bytes.fromhex(rec["salt"])
            expected = rec["hash"]
        except (KeyError, ValueError):
            return None
        actual = _hash_password(password, salt)
        if not hmac.compare_digest(actual, expected):
            return None
        return {"id": rec["id"], "name": rec["name"], "email": rec.get("email") or norm}
