import hashlib
import json
import os
import secrets
from time import time
from uuid import uuid4

from cryptography.fernet import Fernet
from fastapi import HTTPException, Request, Response
from sqlalchemy import select

from .db import DATA, Login, Session, User

COOKIE = "marketops_session"
CSRF_COOKIE = "marketops_csrf"
SESSION_SECONDS = 7 * 24 * 60 * 60


def session_cookies(request, response, *, token="", csrf="", max_age=0):
    embedded = os.getenv("MARKETOPS_EMBEDDED_HTTPS") == "1"
    secure = embedded or request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    for name, value in ((COOKIE, token), (CSRF_COOKIE, csrf)):
        response.set_cookie(name, value, max_age=max_age, httponly=name == COOKIE,
                            samesite="none" if embedded else "strict", secure=secure)
        if embedded:
            # Python 3.12's SimpleCookie does not serialize the Partitioned attribute.
            header, value = response.raw_headers[-1]
            response.raw_headers[-1] = (header, value + b"; Partitioned")


def crypt():
    key = os.getenv("MARKETOPS_ENCRYPTION_KEY")
    if not key:
        path = DATA / "fernet.key"
        if not path.exists():
            try:
                with open(path, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)) as file:
                    file.write(Fernet.generate_key())
            except FileExistsError:
                pass
        key = path.read_bytes()
    return Fernet(key)


def encrypt(credentials):
    return crypt().encrypt(json.dumps(credentials).encode()).decode()


def decrypt(ciphertext):
    return json.loads(crypt().decrypt(ciphertext.encode()))


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    hashed = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
    return f"{salt}:{hashed.hex()}"


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


async def new_user(db, name, password=None):
    user = User(id=str(uuid4()), name=name, password=password_hash(password or secrets.token_urlsafe(32)))
    db.add(user)
    await db.flush()
    return user


async def login(db, user, request: Request, response: Response):
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(32)
    db.add(Login(token_hash=token_hash(token), user_id=user.id, expires=int(time()) + SESSION_SECONDS))
    session_cookies(request, response, token=token, csrf=csrf, max_age=SESSION_SECONDS)
    return {"id": user.id, "name": user.name}


async def current_user(request: Request):
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Войдите в MarketOps")
    async with Session() as db:
        user = await db.scalar(select(User).join(Login, Login.user_id == User.id)
                               .where(Login.token_hash == token_hash(token), Login.expires > int(time())))
    if user is None:
        raise HTTPException(401, "Сессия истекла")
    return user


def check_csrf(request):
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    if request.cookies.get(COOKIE):
        cookie = request.cookies.get(CSRF_COOKIE, "")
        header = request.headers.get("x-csrf-token", "")
        if not cookie or not secrets.compare_digest(cookie, header):
            raise HTTPException(403, "Некорректный токен запроса")
    elif request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415, "Укажите Content-Type: application/json")
