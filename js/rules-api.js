// HTTP client wrapper for Per-Agent persistent rules and role templates API.
// Reuses dashboard session auth (credentials: same-origin, 401 -> /login) and
// degrades cleanly when backend returns 404/501.

import { state } from "./state.js";
import { isRulesApiUnsupportedStatus } from "./rules-core.js";

function withWorkspaceQuery(basePath, extraParams = {}) {
  const qs = new URLSearchParams();
  if (state.selectedWorkspace) qs.set("workspace", state.selectedWorkspace);
  for (const [k, v] of Object.entries(extraParams)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const query = qs.toString();
  return query ? `${basePath}?${query}` : basePath;
}

async function requestRulesApi(method, path, { body = null, query = {} } = {}) {
  const url = withWorkspaceQuery(path, query);
  const init = {
    method,
    credentials: "same-origin",
    headers: {},
  };
  if (body !== null) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify({
      workspace: state.selectedWorkspace || "",
      ...body,
    });
  }
  const res = await fetch(url, init);
  if (res.status === 401) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.assign(`/login?next=${next}`);
    throw new Error("需要登录验证");
  }
  if (isRulesApiUnsupportedStatus(res.status)) {
    return {
      ok: false,
      unsupported: true,
      status: res.status,
      error: "后端暂未启用规则接口",
    };
  }
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok || payload.ok === false) {
    const err = new Error(payload.error || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload;
}

export async function fetchRoleRules() {
  return requestRulesApi("GET", "/api/role-rules");
}

export async function saveRoleRule(roleKey, content) {
  return requestRulesApi("PUT", "/api/role-rules", {
    body: { role_key: roleKey, content },
  });
}

export async function deleteRoleRule(roleKey) {
  return requestRulesApi("DELETE", "/api/role-rules", {
    query: { role_key: roleKey },
  });
}

export async function fetchAgentRule(agentId) {
  const encoded = encodeURIComponent(agentId);
  return requestRulesApi("GET", `/api/agent-rules/${encoded}`);
}

export async function saveAgentRule(agentId, { role_key, content, enabled }) {
  const encoded = encodeURIComponent(agentId);
  return requestRulesApi("PUT", `/api/agent-rules/${encoded}`, {
    body: { role_key, content, enabled },
  });
}

export async function clearAgentRule(agentId) {
  const encoded = encodeURIComponent(agentId);
  return requestRulesApi("DELETE", `/api/agent-rules/${encoded}`);
}

export async function pushAgentRule(agentId) {
  const encoded = encodeURIComponent(agentId);
  return requestRulesApi("POST", `/api/agent-rules/${encoded}/push`, {
    body: {},
  });
}
