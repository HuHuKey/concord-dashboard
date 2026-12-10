"""Unit and HTTP integration tests for optional Concord Dashboard authentication."""

from __future__ import annotations

import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.parse import urlencode

from auth import (
    AUTH_COOKIE_NAME,
    AUTH_ENV_VAR,
    AuthConfig,
    is_loopback_host,
    resolve_auth_config,
    sanitize_next_path,
    strip_token_from_path,
)
from server import ConcordHTTPServer, WorkspaceRegistry, make_handler


class AuthPolicyTests(unittest.TestCase):
    def test_loopback_defaults_to_disabled(self) -> None:
        for host in ("127.0.0.1", "localhost", "::1"):
            self.assertTrue(is_loopback_host(host))
            cfg = resolve_auth_config(host=host, env={})
            self.assertFalse(cfg.enabled)
            self.assertFalse(cfg.auto_generated)

    def test_non_loopback_auto_generates_token(self) -> None:
        self.assertFalse(is_loopback_host("0.0.0.0"))
        cfg = resolve_auth_config(host="0.0.0.0", env={})
        self.assertTrue(cfg.enabled)
        self.assertTrue(cfg.auto_generated)
        self.assertIsNotNone(cfg.token)
        self.assertGreaterEqual(len(cfg.token or ""), 24)

    def test_cli_token_and_env_precedence_and_no_auth(self) -> None:
        env_cfg = resolve_auth_config(
            host="127.0.0.1",
            env={AUTH_ENV_VAR: "env-secret-123"},
        )
        self.assertTrue(env_cfg.enabled)
        self.assertEqual(env_cfg.token, "env-secret-123")
        self.assertFalse(env_cfg.auto_generated)

        cli_cfg = resolve_auth_config(
            host="127.0.0.1",
            cli_token="cli-secret-456",
            env={AUTH_ENV_VAR: "env-secret-123"},
        )
        self.assertEqual(cli_cfg.token, "cli-secret-456")

        blank_cli_cfg = resolve_auth_config(
            host="127.0.0.1",
            cli_token="  ",
            env={AUTH_ENV_VAR: "env-secret-123"},
        )
        self.assertEqual(blank_cli_cfg.token, "env-secret-123")

        disabled_cfg = resolve_auth_config(
            host="0.0.0.0",
            no_auth=True,
            env={AUTH_ENV_VAR: "env-secret-123"},
        )
        self.assertFalse(disabled_cfg.enabled)
        self.assertTrue(disabled_cfg.disabled_explicitly)

    def test_sanitize_next_path_prevents_open_redirect(self) -> None:
        self.assertEqual(sanitize_next_path("/"), "/")
        self.assertEqual(sanitize_next_path("/?channel=dev"), "/?channel=dev")
        self.assertEqual(sanitize_next_path("//evil.example/phish"), "/")
        self.assertEqual(sanitize_next_path(r"/\evil.example/phish"), "/")
        self.assertEqual(sanitize_next_path("/\t/evil.example/phish"), "/")
        self.assertEqual(sanitize_next_path("/ok\r\nLocation: https://evil.example"), "/")
        self.assertEqual(sanitize_next_path("https://evil.example/phish"), "/")
        self.assertEqual(sanitize_next_path("javascript:alert(1)"), "/")

    def test_strip_token_from_path_preserves_other_params(self) -> None:
        self.assertEqual(strip_token_from_path("/?token=abc"), "/")
        self.assertEqual(
            strip_token_from_path("/?workspace=demo&token=abc&channel=lab"),
            "/?workspace=demo&channel=lab",
        )


class AuthHttpIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.repo_path = Path(self._tmpdir.name) / "demo-repo"
        self.repo_path.mkdir(parents=True, exist_ok=True)
        self.token = "super-secret-dashboard-token"
        self.registry = WorkspaceRegistry([self.repo_path])
        self.server = ConcordHTTPServer(
            ("127.0.0.1", 0),
            make_handler(self.registry, auth_config=AuthConfig(token=self.token)),
        )
        self.port = self.server.server_address[1]
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.registry.stop_all()
        self._tmpdir.cleanup()

    def _request(
        self,
        method: str,
        path: str,
        *,
        headers: dict[str, str] | None = None,
        body: bytes | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, data
        finally:
            conn.close()

    def test_unauthenticated_api_blocked_and_health_sanitized(self) -> None:
        status, headers, body = self._request("GET", "/api/state")
        self.assertEqual(status, 401)
        self.assertIn("bearer", headers.get("www-authenticate", "").lower())
        self.assertEqual(json.loads(body), {"error": "Unauthorized", "auth_required": True})

        for endpoint in ("/api/workspaces", "/api/templates", "/api/stream"):
            st, _, _ = self._request("GET", endpoint)
            self.assertEqual(st, 401, msg=f"Expected 401 for {endpoint}")

        health_status, _, health_body = self._request("GET", "/api/health")
        self.assertEqual(health_status, 200)
        health = json.loads(health_body)
        self.assertEqual(health, {"ok": True, "auth_required": True})
        self.assertNotIn("repo", health)

    def test_url_token_bootstrap_sets_httponly_hmac_cookie_and_strips_token(self) -> None:
        status, headers, _ = self._request("GET", f"/?token={self.token}&channel=lab")
        self.assertEqual(status, 302)
        self.assertEqual(headers.get("location"), "/?channel=lab")
        set_cookie = headers.get("set-cookie", "")
        self.assertIn(f"{AUTH_COOKIE_NAME}=", set_cookie)
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Lax", set_cookie)
        self.assertNotIn(self.token, set_cookie)

        cookie_pair = set_cookie.split(";", 1)[0]
        state_status, _, _ = self._request("GET", "/api/state", headers={"Cookie": cookie_pair})
        self.assertEqual(state_status, 200)

        health_status, _, health_body = self._request("GET", "/api/health", headers={"Cookie": cookie_pair})
        self.assertEqual(health_status, 200)
        health = json.loads(health_body)
        self.assertTrue(health["auth_required"])
        self.assertIn("repo", health)

    def test_browser_redirect_login_form_and_logout_flow(self) -> None:
        status, headers, _ = self._request("GET", "/?channel=ops")
        self.assertEqual(status, 302)
        self.assertEqual(headers.get("location"), "/login?next=%2F%3Fchannel%3Dops")

        login_status, _, login_body = self._request("GET", "/login?next=%2F%3Fchannel%3Dops")
        self.assertEqual(login_status, 200)
        self.assertIn(b"Access Token Required", login_body)

        bad_status, _, bad_body = self._request(
            "POST",
            "/login",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            body=urlencode({"token": "wrong-token", "next": "/?channel=ops"}).encode("utf-8"),
        )
        self.assertEqual(bad_status, 401)
        self.assertIn(b"Invalid access token.", bad_body)

        ok_status, ok_headers, _ = self._request(
            "POST",
            "/login",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            body=urlencode({"token": self.token, "next": r"/\evil.example/phish"}).encode("utf-8"),
        )
        self.assertEqual(ok_status, 302)
        self.assertEqual(ok_headers.get("location"), "/")
        cookie_pair = ok_headers.get("set-cookie", "").split(";", 1)[0]

        logout_status, logout_headers, _ = self._request(
            "POST",
            "/logout",
            headers={"Cookie": cookie_pair},
        )
        self.assertEqual(logout_status, 302)
        self.assertEqual(logout_headers.get("location"), "/login")
        self.assertIn("Max-Age=0", logout_headers.get("set-cookie", ""))

    def test_bearer_and_custom_header_auth_for_api(self) -> None:
        bearer_status, _, _ = self._request(
            "GET",
            "/api/workspaces",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(bearer_status, 200)

        custom_status, _, _ = self._request(
            "GET",
            "/api/workspaces",
            headers={"X-Concord-Token": self.token},
        )
        self.assertEqual(custom_status, 200)


if __name__ == "__main__":
    unittest.main()
