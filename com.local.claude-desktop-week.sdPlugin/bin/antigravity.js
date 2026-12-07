"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { UsageError } = require("./desktop");

function parseQuota(body, now = Date.now()) {
  let selected;
  for (const model of body?.clientModelConfigs || []) {
    const quota = model.quotaInfo;
    const reset = Date.parse(quota?.resetTime);
    if (!Number.isFinite(reset) || reset <= now) continue;
    // Protobuf JSON can omit a scalar when its value is zero.
    const fraction = quota.remainingFraction === undefined ? 0 : quota.remainingFraction;
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
    if (!selected || fraction < selected.fraction ||
        (fraction === selected.fraction && reset < selected.reset)) {
      selected = { fraction, reset, label: model.label };
    }
  }
  if (!selected) throw new UsageError("NO_QUOTA");
  return {
    remaining: selected.fraction * 100,
    resetsAt: new Date(selected.reset).toISOString(),
    fetchedAt: now,
    model: selected.label,
  };
}

function parseBankedResets(body, now = Date.now()) {
  const summary = body?.response;
  // ProtoJSON omits empty repeated fields in a populated quota summary.
  if (!summary || (!Array.isArray(summary.groups) && !Array.isArray(summary.bankedResets)))
    throw new UsageError("RESET_DATA");
  const resets = summary.bankedResets === undefined ? [] : summary.bankedResets;
  if (!Array.isArray(resets)) throw new UsageError("RESET_DATA");
  const grants = [], seen = new Set();
  for (const reset of resets) {
    if (!reset || typeof reset !== "object" || Array.isArray(reset))
      throw new UsageError("RESET_DATA");
    const count = reset.remainingCount === undefined ? 0 : reset.remainingCount;
    const expiry = reset.expireTime == null ? null : Date.parse(reset.expireTime);
    if (!Number.isSafeInteger(count) || count < 0 || (expiry !== null && !Number.isFinite(expiry)))
      throw new UsageError("RESET_DATA");
    if (!count || (expiry !== null && expiry <= now)) continue;
    if (reset.resetId && seen.has(reset.resetId)) continue;
    seen.add(reset.resetId);
    grants.push({ count, expiresAt: expiry === null ? null : new Date(expiry).toISOString() });
  }
  return { resetCredits: { known: true, reason: null, grants }, fetchedAt: now };
}

async function readDesktop(method) {
  const dir = path.join(os.homedir(), ".gemini/antigravity/daemon");
  const files = await fs.readdir(dir).catch(() => []);
  const hubs = [];
  for (const name of files.filter(name => /^hub_\d+\.json$/.test(name))) {
    try {
      const file = path.join(dir, name);
      const hub = JSON.parse(await fs.readFile(file, "utf8"));
      if (Number.isInteger(hub.httpPort) && hub.httpPort > 0 && hub.httpPort <= 65535 &&
          typeof hub.csrfToken === "string" && hub.csrfToken) {
        hubs.push({ ...hub, modified: (await fs.stat(file)).mtimeMs });
      }
    } catch { /* The desktop app can replace its discovery file during restart. */ }
  }
  for (const hub of hubs.sort((a, b) => b.modified - a.modified)) {
    let response;
    try {
      response = await fetch("http://127.0.0.1:" + hub.httpPort +
        "/exa.language_server_pb.LanguageServerService/" + method, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json", "x-codeium-csrf-token": hub.csrfToken },
        body: "{}",
      });
    } catch { continue; }
    if (response.status === 403 || response.status === 401) continue;
    if (!response.ok) throw new UsageError("API_ERROR");
    return response.json();
  }
  throw new UsageError("OPEN_ANTIGRAVITY");
}
async function fetchUsage() {
  return parseQuota(await readDesktop("GetCascadeModelConfigData"));
}
async function fetchResets() {
  return parseBankedResets(await readDesktop("RetrieveUserQuotaSummary"));
}
module.exports = { fetchUsage, fetchResets, parseQuota, parseBankedResets };
