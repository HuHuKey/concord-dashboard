from __future__ import annotations

from http import HTTPStatus
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen

import sys

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import server  # noqa: E402


class TemplateCatalogApiTests(unittest.TestCase):
    def test_builtin_catalog_contains_research_and_engineering_formations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo_dir = Path(tmp) / "demo-repo"
            user_dir = Path(tmp) / "empty-user-templates"
            repo_dir.mkdir()

            catalog = server.load_template_catalog(repo_dir, user_templates_dir=user_dir)
            formation_ids = {f["id"] for f in catalog["formations"]}
            self.assertTrue(
                {
                    "co-scientist",
                    "ai-scientist-v2",
                    "dual-review-multi-worker",
                    "virtual-lab",
                    "hub-spoke",
                    "panel-debate",
                    "relay-pipeline",
                    "peer-council",
                }.issubset(formation_ids)
            )
            self.assertGreaterEqual(len(catalog["roles"]), 16)
            self.assertGreaterEqual(len(catalog["runtimes"]), 10)
            self.assertGreaterEqual(len(catalog["recipes"]), 5)
            self.assertEqual(catalog["warnings"], [])

    def test_workspace_override_precedence_over_user_and_builtin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            user_tpl = tmp_path / "user_templates"
            repo_dir = tmp_path / "repo"
            ws_tpl = repo_dir / ".concord" / "templates"
            (user_tpl / "roles").mkdir(parents=True)
            (ws_tpl / "roles").mkdir(parents=True)
            (ws_tpl / "topics").mkdir(parents=True)

            (user_tpl / "roles" / "custom-auditor.md").write_text(
                "---\n"
                "id: custom-auditor\n"
                "name: 用户级审计员\n"
                "default_alias: 用户审计\n"
                "access_mode: read_only\n"
                "capabilities:\n"
                "  - 静态检查\n"
                "output_contract:\n"
                "  must_record:\n"
                "    - finding\n"
                "---\n"
                "你是用户级 {{alias}}。\n",
                encoding="utf-8",
            )
            (ws_tpl / "roles" / "custom-auditor.md").write_text(
                "---\n"
                "id: custom-auditor\n"
                "name: 工作区级审计员\n"
                "default_alias: 仓库审计\n"
                "access_mode: read_only\n"
                "---\n"
                "你是工作区级 {{alias}}。\n",
                encoding="utf-8",
            )
            (ws_tpl / "topics" / "custom-topic.json").write_text(
                json.dumps(
                    {
                        "id": "custom-topic",
                        "task_prefix": "CUST-01",
                        "title": "自定义工作区议题",
                        "goal": "验证只读合并优先级",
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            catalog = server.load_template_catalog(repo_dir, user_templates_dir=user_tpl)
            auditor = next(r for r in catalog["roles"] if r["id"] == "custom-auditor")
            self.assertEqual(auditor["name"], "工作区级审计员")
            self.assertEqual(auditor["defaultAlias"], "仓库审计")
            self.assertEqual(auditor["source"], "workspace")

            custom_topic = next(t for t in catalog["topics"] if t["id"] == "custom-topic")
            self.assertEqual(custom_topic["task_prefix"], "CUST-01")
            self.assertEqual(custom_topic["source"], "workspace")

    def test_http_endpoints_and_path_traversal_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo_dir = Path(tmp)
            broadcaster = server.StateBroadcaster(repo_dir)
            httpd = server.ConcordHTTPServer(("127.0.0.1", 0), server.make_handler(repo_dir, broadcaster))
            port = httpd.server_address[1]
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{port}"
            try:
                with urlopen(f"{base_url}/api/templates", timeout=5) as resp:
                    self.assertEqual(resp.status, HTTPStatus.OK)
                    payload = json.loads(resp.read().decode("utf-8"))
                    self.assertGreaterEqual(len(payload["formations"]), 8)

                for path in ("/", "/style.css", "/composer.css", "/app.js", "/js/composer.js", "/js/template-engine.js", "/assets/templates-catalog.json"):
                    with urlopen(f"{base_url}{path}", timeout=5) as resp:
                        self.assertEqual(resp.status, HTTPStatus.OK, f"Failed GET {path}")

                for bad_path in ("/js/../server.py", "/assets/../server.py", "/assets/unknown.txt"):
                    with self.assertRaises(HTTPError) as ctx:
                        urlopen(f"{base_url}{bad_path}", timeout=5)
                    self.assertEqual(ctx.exception.code, HTTPStatus.NOT_FOUND)
            finally:
                broadcaster.stop()
                httpd.shutdown()
                httpd.server_close()

    def test_no_native_select_elements_in_ui(self) -> None:
        index_html = (ROOT_DIR / "index.html").read_text(encoding="utf-8")
        composer_js = (ROOT_DIR / "js" / "composer.js").read_text(encoding="utf-8")
        self.assertNotIn("<select", index_html.lower())
        self.assertNotIn("<select", composer_js.lower())


if __name__ == "__main__":
    unittest.main()
