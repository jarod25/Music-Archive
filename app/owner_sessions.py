"""Bounded, process-local owner sessions. No credential or token is persisted."""
import hashlib
import hmac
import math
import re
import secrets
from collections import OrderedDict, deque
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs

from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

IDLE_SECONDS = 30 * 60
MAX_SECONDS = 8 * 60 * 60
MAX_SESSIONS = 8
FAILURE_LIMIT = 5
FAILURE_WINDOW = 60
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


def _key(token):
    if not isinstance(token, str) or not _TOKEN.fullmatch(token):
        return None
    return hashlib.sha256(token.encode("ascii")).digest()


class OwnerSessions:
    def __init__(self, clock=monotonic):
        self.clock = clock
        self._lock = Lock()
        self._sessions = OrderedDict()
        self._failures = deque()

    def _prune(self, now):
        for key, (created, last) in list(self._sessions.items()):
            if now - created >= MAX_SECONDS or now - last >= IDLE_SECONDS:
                del self._sessions[key]
        while self._failures and now - self._failures[0] >= FAILURE_WINDOW:
            self._failures.popleft()

    def login(self, username, password, digest, old_token=None):
        """Return (new token, retry-after seconds); never retain passwords."""
        with self._lock:
            now = self.clock()
            self._prune(now)
            if len(self._failures) >= FAILURE_LIMIT:
                return None, max(1, math.ceil(FAILURE_WINDOW - (now - self._failures[0])))
            supplied = _key(password)
            if supplied is None or not hmac.compare_digest(supplied, digest) or username != "owner":
                self._failures.append(now)
                return None, 0
            self._failures.clear()
            self._sessions.pop(_key(old_token), None)
            while len(self._sessions) >= MAX_SESSIONS:
                self._sessions.popitem(last=False)
            token = secrets.token_urlsafe(32)
            self._sessions[_key(token)] = (now, now)
            return token, 0

    def valid(self, token, *, touch=True):
        key = _key(token)
        with self._lock:
            now = self.clock()
            self._prune(now)
            if key not in self._sessions:
                return False
            if touch:
                self._sessions[key] = (self._sessions[key][0], now)
                self._sessions.move_to_end(key)
            return True

    def summary(self, token):
        """Return only counts and remaining lifetime, never session identifiers."""
        with self._lock:
            now = self.clock()
            self._prune(now)
            current = self._sessions.get(_key(token))
            if current is None:
                return None
            return len(self._sessions), max(1, math.ceil((MAX_SECONDS - (now - current[0])) / 60))

    def revoke_others(self, token):
        """Atomically revoke every old token, including the current one.

        Keep the current session's original absolute expiry on rotation.
        A stale or revoked token cannot revive itself or revoke other sessions.
        """
        with self._lock:
            now = self.clock()
            self._prune(now)
            current = self._sessions.get(_key(token))
            if current is None:
                return None
            created, _ = current
            replacement = secrets.token_urlsafe(32)
            self._sessions.clear()
            self._sessions[_key(replacement)] = (created, now)
            return replacement, max(1, math.ceil(MAX_SECONDS - (now - created)))

    def revoke(self, token):
        with self._lock:
            self._sessions.pop(_key(token), None)


def cookie_name(auth):
    return "__Host-music-owner" if auth.origin.startswith("https://") else "music-owner-local"


def _cookie(response, auth, token, *, revoke=False, max_age=MAX_SECONDS):
    options = dict(path="/", secure=auth.origin.startswith("https://"), httponly=True, samesite="strict")
    if revoke:
        response.delete_cookie(cookie_name(auth), **options)
    else:
        response.set_cookie(cookie_name(auth), token, max_age=max_age, **options)
    return response


def _login_page(request, error=None, status=200, retry=0):
    french = request.headers.get("accept-language", "").lower().startswith("fr")
    lang = "fr" if french else "en"
    title, description, username, password, submit = (
        ("Administration privée", "Connectez-vous pour gérer votre archive musicale.", "Identifiant", "Mot de passe", "Se connecter") if french else
        ("Private administration", "Sign in to manage your music archive.", "Username", "Password", "Sign in"))
    messages = {"invalid": "Identifiants incorrects." if french else "Invalid credentials.",
                "limited": "Trop de tentatives. Réessayez plus tard." if french else "Too many attempts. Try again later."}
    notice = f'<p class="error" role="alert">{messages[error]}</p>' if error else ""
    # Only fixed translations are interpolated; never echo a submitted value.
    html = f'''<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>Music Archive — {title}</title><style>
    *{{box-sizing:border-box}} body{{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#0B111C;color:#F1F5F9;font:16px system-ui,sans-serif}} main{{width:min(100%,400px);background:#131D2B;border:1px solid #253247;border-radius:12px;padding:clamp(20px,5vw,36px)}} .brand{{color:#42D9A0;font-weight:700;letter-spacing:-.03em}} h1{{font-size:1.55rem;line-height:1.2}} p{{color:#B0BED0;line-height:1.5}} form,label{{display:grid;gap:8px}} form{{gap:18px;margin-top:24px}} input,button{{font:inherit;width:100%;padding:12px;border:1px solid #708196;border-radius:7px;background:#0B111C;color:#F1F5F9}} button{{background:#42D9A0;color:#0B111C;font-weight:700;cursor:pointer}} :focus-visible{{outline:3px solid #42D9A0;outline-offset:3px}} .error{{color:#FCA5A5}}
    </style></head><body><main><div class="brand">musicarchive</div><h1>{title}</h1><p>{description}</p>{notice}<form action="/login" method="post"><label>{username}<input name="username" autocomplete="username" value="owner" maxlength="32" required></label><label>{password}<input name="password" type="password" autocomplete="current-password" maxlength="43" required></label><button type="submit">{submit}</button></form></main></body></html>'''
    response = HTMLResponse(html, status_code=status)
    if retry:
        response.headers["Retry-After"] = str(retry)
    return response


def _sessions_page(request, count, minutes):
    french = request.headers.get("accept-language", "").lower().startswith("fr")
    lang = "fr" if french else "en"
    title, active, remaining, explanation, revoke, logout, back = (
        ("Sessions de sécurité", f"Sessions actives : {count}", f"Durée maximale restante : {minutes} min",
         "Déconnecte les autres appareils et renouvelle le jeton de cet appareil, sans prolonger la session.",
         "Déconnecter les autres sessions", "Se déconnecter", "Retour à l’administration") if french else
        ("Security sessions", f"Active sessions: {count}", f"Maximum remaining lifetime: {minutes} min",
         "Sign out other devices and rotate this device's token without extending the session.",
         "Sign out other sessions", "Sign out", "Back to administration"))
    # Fixed translations and bounded integers only; no token or device metadata.
    return HTMLResponse(f'''<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>Music Archive — {title}</title><style>
    *{{box-sizing:border-box}}body{{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#0B111C;color:#F1F5F9;font:16px system-ui,sans-serif}}main{{width:min(100%,480px);background:#131D2B;border:1px solid #253247;border-radius:12px;padding:clamp(20px,5vw,36px)}}p{{color:#B0BED0;line-height:1.5}}form{{margin:16px 0}}button{{font:inherit;width:100%;padding:12px;border:1px solid #708196;border-radius:7px;background:#0B111C;color:#F1F5F9;cursor:pointer}}a{{color:#42D9A0}}:focus-visible{{outline:3px solid #42D9A0;outline-offset:3px}}
    </style></head><body><main><h1>{title}</h1><p>{active}</p><p>{remaining}</p><p>{explanation}</p><form method="post" action="/sessions/revoke-others"><button type="submit">{revoke}</button></form><form method="post" action="/logout"><button type="submit">{logout}</button></form><a href="/">{back}</a></main></body></html>''')


async def owner_gate(request, auth):
    """Return an early response or None for an authenticated app request."""
    path, method = request.url.path, request.method
    def reject(message, status):
        return JSONResponse({"detail": message}, status_code=status)
    if str(request.base_url).rstrip("/") != auth.origin:
        return reject("Not found", 404)
    if method not in ("GET", "HEAD", "OPTIONS") and (
            request.headers.get("origin") != auth.origin or request.headers.get("sec-fetch-site") == "cross-site"):
        return reject("Cross-site writes are not allowed", 403)
    token = request.cookies.get(cookie_name(auth))
    if path == "/login":
        if method == "GET":
            return RedirectResponse("/", 303) if auth.sessions.valid(token, touch=False) else _login_page(request)
        if method != "POST":
            return reject("Method not allowed", 405)
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/x-www-form-urlencoded":
            return reject("Invalid login request.", 400)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 2048:
                return reject("Request body too large.", 413)
            raw.extend(chunk)
        try:
            fields = parse_qs(raw.decode("utf-8"), max_num_fields=2, strict_parsing=True, errors="strict")
            if set(fields) != {"username", "password"} or any(len(value) != 1 for value in fields.values()):
                raise ValueError("Invalid form")
        except (ValueError, UnicodeError):
            return reject("Invalid login request.", 400)
        new_token, retry = auth.sessions.login(fields["username"][0], fields["password"][0], auth.digest, token)
        if new_token is None:
            return _login_page(request, "limited" if retry else "invalid", 429 if retry else 401, retry)
        return _cookie(RedirectResponse("/", 303), auth, new_token)
    if path == "/logout":
        if method != "POST":
            return reject("Method not allowed", 405)
        auth.sessions.revoke(token)
        return _cookie(RedirectResponse("/login", 303), auth, "", revoke=True)
    if path == "/sessions/revoke-others":
        if method != "POST":
            return reject("Method not allowed", 405)
        rotated = auth.sessions.revoke_others(token)
        if rotated is None:
            return reject("Owner authentication required.", 401)
        replacement, remaining = rotated
        return _cookie(RedirectResponse("/sessions", 303), auth, replacement, max_age=remaining)
    if path == "/sessions":
        if method != "GET":
            return reject("Method not allowed", 405)
        info = auth.sessions.summary(token)
        if info is None:
            return RedirectResponse("/login", 303)
        return _sessions_page(request, *info)
    # A passive browser check or asset load must not extend an idle session.
    passive = path == "/api/session" or path.startswith("/assets/")
    if not auth.sessions.valid(token, touch=not passive):
        if path == "/" and method in ("GET", "HEAD"):
            return RedirectResponse("/login", 303)
        return reject("Owner authentication required.", 401)
    if path == "/api/session":
        return Response(status_code=204) if method == "GET" else reject("Method not allowed", 405)
    return None
