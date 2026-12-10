"""Optional token-based authentication for Concord Web Dashboard.

Design goals:
- Zero external dependencies (Python stdlib only).
- Opt-in on loopback binds (`127.0.0.1`, `localhost`, `::1`) so local use has zero friction.
- Automatic ephemeral token generation when binding non-loopback addresses (e.g. `0.0.0.0`)
  unless `--no-auth` is explicitly passed.
- Works seamlessly with browser SSE (`EventSource`) via an `HttpOnly; SameSite=Lax`
  HMAC-signed session cookie, plus `Authorization: Bearer` / `X-Concord-Token` for API clients.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import html
from http.cookies import CookieError, SimpleCookie
import ipaddress
import os
import secrets
from urllib.parse import parse_qsl, urlencode, urlsplit

AUTH_COOKIE_NAME = "concord_auth"
AUTH_ENV_VAR = "CONCORD_DASHBOARD_TOKEN"
_COOKIE_CONTEXT = b"concord-dashboard-session-v1"


@dataclass(frozen=True)
class AuthConfig:
    """Resolved authentication configuration for a dashboard server instance."""

    token: str | None = None
    auto_generated: bool = False
    disabled_explicitly: bool = False

    @property
    def enabled(self) -> bool:
        return bool(self.token)

    def cookie_value(self) -> str:
        if not self.token:
            return ""
        return hmac.new(
            self.token.encode("utf-8"),
            _COOKIE_CONTEXT,
            hashlib.sha256,
        ).hexdigest()

    def verify_token(self, candidate: str | None) -> bool:
        if not self.token:
            return True
        if not candidate:
            return False
        return hmac.compare_digest(candidate.encode("utf-8"), self.token.encode("utf-8"))

    def verify_cookie(self, cookie_header: str | None) -> bool:
        if not self.token:
            return True
        if not cookie_header:
            return False
        jar = SimpleCookie()
        try:
            jar.load(cookie_header)
        except CookieError:
            return False
        morsel = jar.get(AUTH_COOKIE_NAME)
        if morsel is None or not morsel.value:
            return False
        expected = self.cookie_value()
        return hmac.compare_digest(morsel.value.encode("utf-8"), expected.encode("utf-8"))

    def is_authenticated(
        self,
        *,
        authorization: str | None = None,
        token_header: str | None = None,
        cookie_header: str | None = None,
        query_token: str | None = None,
    ) -> bool:
        if not self.enabled:
            return True
        if self.verify_cookie(cookie_header):
            return True
        if token_header and self.verify_token(token_header.strip()):
            return True
        if authorization:
            scheme, _, value = authorization.strip().partition(" ")
            if scheme.lower() == "bearer" and self.verify_token(value.strip()):
                return True
        if query_token and self.verify_token(query_token):
            return True
        return False

    def build_set_cookie_header(self, *, secure: bool = False, clear: bool = False) -> str:
        if clear:
            parts = [
                f"{AUTH_COOKIE_NAME}=",
                "Path=/",
                "HttpOnly",
                "SameSite=Lax",
                "Max-Age=0",
            ]
        else:
            parts = [
                f"{AUTH_COOKIE_NAME}={self.cookie_value()}",
                "Path=/",
                "HttpOnly",
                "SameSite=Lax",
            ]
        if secure:
            parts.append("Secure")
        return "; ".join(parts)


def is_loopback_host(host: str) -> bool:
    """Return True if *host* refers to a local loopback interface."""
    normalized = host.strip().lower().strip("[]")
    if normalized in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        return ipaddress.ip_address(normalized).is_loopback
    except ValueError:
        return False


def resolve_auth_config(
    *,
    host: str,
    cli_token: str | None = None,
    no_auth: bool = False,
    env: dict[str, str] | None = None,
) -> AuthConfig:
    """Resolve effective AuthConfig from CLI args, environment, and bind host."""
    if no_auth:
        return AuthConfig(token=None, auto_generated=False, disabled_explicitly=True)

    env_map = os.environ if env is None else env
    raw_token = cli_token if (isinstance(cli_token, str) and cli_token.strip()) else env_map.get(AUTH_ENV_VAR)
    cleaned = raw_token.strip() if isinstance(raw_token, str) else ""
    if cleaned:
        return AuthConfig(token=cleaned, auto_generated=False, disabled_explicitly=False)

    if not is_loopback_host(host):
        return AuthConfig(
            token=secrets.token_urlsafe(24),
            auto_generated=True,
            disabled_explicitly=False,
        )

    return AuthConfig(token=None, auto_generated=False, disabled_explicitly=False)


def sanitize_next_path(raw_next: str | None) -> str:
    """Ensure redirect targets stay relative to this server (prevent open redirects)."""
    if not raw_next:
        return "/"
    candidate = raw_next.strip()
    if (
        "\\" in candidate
        or any(ord(ch) <= 0x20 or ord(ch) == 0x7F for ch in candidate)
        or not candidate.startswith("/")
        or candidate.startswith("//")
    ):
        return "/"
    parsed = urlsplit(candidate)
    if parsed.scheme or parsed.netloc:
        return "/"
    return candidate


def strip_token_from_path(raw_path: str) -> str:
    """Return *raw_path* with any `token` query parameter removed."""
    parsed = urlsplit(raw_path)
    filtered = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "token"]
    path = parsed.path or "/"
    if not filtered:
        return path
    return f"{path}?{urlencode(filtered)}"


def render_login_page(*, next_path: str = "/", error: str | None = None) -> bytes:
    """Render a self-contained, zero-dependency login page matching Concord's slate aesthetic."""
    safe_next = html.escape(sanitize_next_path(next_path), quote=True)
    error_html = (
        f'<div class="error" role="alert">{html.escape(error)}</div>'
        if error
        else ""
    )
    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in · Concord Dashboard</title>
  <style>
    :root {{
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --accent: #0f172a;
      --accent-text: #ffffff;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --danger-text: #b91c1c;
    }}
    @media (prefers-color-scheme: dark) {{
      :root {{
        --bg: #0b1120;
        --surface: #111827;
        --border: #1e293b;
        --text: #f8fafc;
        --muted: #94a3b8;
        --accent: #f8fafc;
        --accent-text: #0f172a;
        --danger-bg: rgba(127, 29, 29, 0.3);
        --danger-border: rgba(248, 113, 113, 0.35);
        --danger-text: #fca5a5;
      }}
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      padding: 24px;
    }}
    .card {{
      width: 100%;
      max-width: 380px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 28px 24px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
    }}
    .badge {{
      display: inline-block;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
      margin-bottom: 8px;
    }}
    h1 {{
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }}
    p {{
      margin: 0 0 20px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--muted);
    }}
    label {{
      display: block;
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 6px;
    }}
    input[type="password"] {{
      width: 100%;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
      outline: none;
      margin-bottom: 14px;
    }}
    input[type="password"]:focus {{
      border-color: var(--muted);
    }}
    button {{
      width: 100%;
      padding: 10px 14px;
      border-radius: 8px;
      border: 0;
      background: var(--accent);
      color: var(--accent-text);
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }}
    button:hover {{
      opacity: 0.92;
    }}
    .error {{
      margin-bottom: 14px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
      font-size: 13px;
    }}
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Concord Dashboard</div>
    <h1>Access Token Required</h1>
    <p>Enter the dashboard token from your terminal startup log or environment configuration.</p>
    {error_html}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="{safe_next}" />
      <label for="token">Token</label>
      <input id="token" name="token" type="password" autocomplete="current-password" required autofocus />
      <button type="submit">Continue</button>
    </form>
  </main>
</body>
</html>
"""
    return page.encode("utf-8")
