#!/usr/bin/env node

// Deploy gate for the post-cloud-retirement Cloudflare configs (2026-07).
// The production Worker serves static assets plus consent-gated encrypted
// recovery backups; simulations still run in the browser with OpenFEA Core. This script fails the deploy if a config or
// package script quietly reintroduces the retired OpenCAE Core Cloud
// infrastructure (container, Durable Object, R2 artifact bucket) or drops
// the production domain/asset wiring. See docs/cloud-retirement.md.
// The only Durable Object allowed is the production encrypted-backup daily
// quota ledger, whose migration must extend the recorded history unchanged.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const productionDomains = ["fea.esau.app"];
const productionWorkerName = "openfea";
const legacySolverToken = ["calcu", "lix"].join("");
const retiredCloudTokens = ["CORE_CLOUD_CONTAINER", "CORE_CLOUD_ARTIFACTS", "opencae-core-cloud-artifacts"];
const retiredContainerMigrations = [
  { tag: "v3-opencae-core-cloud-container", new_sqlite_classes: ["OpenCaeCoreCloudContainer"] },
  { tag: "v4-retire-opencae-core-cloud-container", deleted_classes: ["OpenCaeCoreCloudContainer"] }
];
export const backupQuotaBinding = { name: "PROJECT_BACKUP_DAILY_QUOTA", class_name: "ProjectBackupDailyQuota" };
export const backupQuotaMigration = { tag: "v5-project-backup-daily-quota", new_sqlite_classes: ["ProjectBackupDailyQuota"] };
export const productionMigrations = [...retiredContainerMigrations, backupQuotaMigration];
const backupDailyCapVar = "PROJECT_BACKUP_DAILY_CAP_BYTES";

export function parseJsonc(source, label = "JSONC input") {
  try {
    return JSON.parse(stripJsoncComments(source));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} is not valid JSONC: ${message}`);
  }
}

export function readCloudflareConfigs(baseDir = rootDir) {
  return {
    defaultConfig: readWranglerConfig(resolve(baseDir, "wrangler.jsonc")),
    retiredDoCleanupConfig: readWranglerConfig(resolve(baseDir, "wrangler.retired-do-cleanup.jsonc")),
    staticConfig: readWranglerConfig(resolve(baseDir, "wrangler.static.jsonc")),
    packageJson: JSON.parse(readFileSync(resolve(baseDir, "package.json"), "utf8"))
  };
}

export function validateCloudflareConfigs({ defaultConfig, retiredDoCleanupConfig, staticConfig, packageJson }) {
  const failures = [];

  if (defaultConfig) validateProductionConfig("default", defaultConfig, failures);
  if (retiredDoCleanupConfig) validateRetiredDoCleanupConfig(retiredDoCleanupConfig, defaultConfig, failures);
  if (packageJson) validateDeployScripts(packageJson, failures);
  if (staticConfig) {
    validateRetiredCloudAbsent("static", staticConfig, failures);
    validateNonProductionConfig("static", staticConfig, defaultConfig, failures);
    validateWorkerFirstRoutes("static", staticConfig, failures);
  }

  if (failures.length > 0) {
    throw new Error(`Cloudflare config verification failed:\n- ${failures.join("\n- ")}`);
  }
}

function validateProductionConfig(label, config, failures) {
  const preview = config.previews;
  if (!preview || preview.vars?.GLIMPSE_BASIC_ENABLED !== "false" || preview.vars?.GLIMPSE_USAGE_ENABLED !== "false") {
    failures.push(`${label} config must define Preview settings with analytics disabled`);
  }
  for (const binding of ["services", "r2_buckets", "ratelimits"]) {
    if (!Array.isArray(preview?.[binding]) || preview[binding].length !== 0) {
      failures.push(`${label} Preview must not bind production ${binding}`);
    }
  }
  // Previews have no backup bucket, so they must not bind the quota ledger.
  if (JSON.stringify(preview?.durable_objects) !== JSON.stringify({ bindings: [] })) {
    failures.push(`${label} Preview must not bind production durable_objects`);
  }

  validateProductionTarget(label, config, failures);
  validateRetiredCloudAbsent(label, config, failures);
  const expectedBackupBinding = [{ binding: "PROJECT_BACKUPS", bucket_name: "opencae-project-backups" }];
  if (JSON.stringify(config.r2_buckets) !== JSON.stringify(expectedBackupBinding)) {
    failures.push(`${label} config must bind only PROJECT_BACKUPS to opencae-project-backups`);
  }
  if (JSON.stringify(config.triggers?.crons) !== JSON.stringify(["17 3 * * *"])) {
    failures.push(`${label} config must schedule the daily encrypted-backup retention cleanup`);
  }

  // The daily backup cap needs exactly one Durable Object binding: the
  // global quota ledger. Any other binding (notably the retired container DO)
  // also fails validateRetiredCloudAbsent.
  if (JSON.stringify(config.durable_objects) !== JSON.stringify({ bindings: [backupQuotaBinding] })) {
    failures.push(`${label} config must bind only ${backupQuotaBinding.name} to the ${backupQuotaBinding.class_name} Durable Object`);
  }
  const dailyCap = config.vars?.[backupDailyCapVar];
  if (typeof dailyCap !== "string" || !/^[1-9][0-9]*$/u.test(dailyCap) || !Number.isSafeInteger(Number(dailyCap))) {
    failures.push(`${label} config vars.${backupDailyCapVar} must be a positive integer byte count string`);
  }

  // Migration tags are an append-only history: the recorded v3/v4 container
  // tags stay verbatim and the quota class is added under its own new tag.
  // Wrangler applies only the tags after the Worker's recorded one, and a
  // pending migration can only be applied by `wrangler deploy`.
  const migrations = Array.isArray(config.migrations) ? config.migrations : [];
  if (JSON.stringify(migrations) !== JSON.stringify(productionMigrations)) {
    failures.push(`${label} config migrations must be the recorded v3/v4 container history followed by ${backupQuotaMigration.tag} (append-only; never rewrite a tag)`);
  }
}

function validateProductionTarget(label, config, failures) {
  if (config.name !== productionWorkerName) {
    failures.push(`${label} config name must be "${productionWorkerName}", got "${String(config.name)}"`);
  }

  for (const productionDomain of productionDomains) {
    if (!hasCustomDomainRoute(config, productionDomain)) {
      failures.push(`${label} config must route ${productionDomain} as a custom domain`);
    }
  }

  validateWorkerFirstRoutes(label, config, failures);
  if (config.assets?.binding !== "ASSETS") {
    failures.push(`${label} config must bind Workers Static Assets as ASSETS`);
  }
}

// "/" is here for the POST that a reload can repeat; static assets refuse it.
function validateWorkerFirstRoutes(label, config, failures) {
  const routes = config.assets?.run_worker_first;
  if (!Array.isArray(routes) || !["/", "/api/*", "/health", "/healthz"].every((route) => routes.includes(route))) {
    failures.push(`${label} config assets.run_worker_first must include "/", "/api/*", "/health", and "/healthz"`);
  }
}

function validateRetiredDoCleanupConfig(config, productionConfig, failures) {
  const label = "retired DO cleanup";
  validateProductionTarget(label, config, failures);
  validateRetiredCloudAbsent(label, config, failures);

  if (productionConfig?.account_id !== undefined && config.account_id !== productionConfig.account_id) {
    failures.push(`${label} config account_id must match the production config`);
  }
  if (config.main !== productionConfig?.main) {
    failures.push(`${label} config main must match the production config`);
  }

  const migrations = Array.isArray(config.migrations) ? config.migrations : [];
  if (JSON.stringify(migrations) !== JSON.stringify(retiredContainerMigrations)) {
    failures.push(`${label} config must contain only the recorded creation tag and the v4 delete-class migration for OpenCaeCoreCloudContainer`);
  }
}

function validateRetiredCloudAbsent(label, config, failures) {
  if (config.containers !== undefined) {
    failures.push(`${label} config must not define containers — the Core Cloud container was retired in 2026-07 (docs/cloud-retirement.md)`);
  }
  const doBindings = config.durable_objects?.bindings;
  const onlyQuotaLedger = label === "default" && Array.isArray(doBindings) &&
    doBindings.every((binding) => JSON.stringify(binding) === JSON.stringify(backupQuotaBinding));
  if (config.durable_objects !== undefined && !onlyQuotaLedger) {
    failures.push(`${label} config must not bind Durable Objects other than the production backup quota ledger — the Core Cloud container DO was retired in 2026-07`);
  }
  if (label !== "default" && config.r2_buckets !== undefined) {
    failures.push(`${label} config must not bind R2 buckets`);
  }
  const serialized = JSON.stringify(config);
  if (serialized.toLowerCase().includes(legacySolverToken)) {
    failures.push(`${label} config must not reference legacy solver containers`);
  }
  for (const token of retiredCloudTokens) {
    if (serialized.includes(token)) {
      failures.push(`${label} config must not reference the retired ${token} cloud binding`);
    }
  }
}

function validateDeployScripts(packageJson, failures) {
  const scripts = packageJson?.scripts ?? {};
  if (!String(scripts["deploy:cloudflare"] ?? "").includes("verify:cloudflare-config")) {
    failures.push("deploy:cloudflare must run verify:cloudflare-config before production deployment");
  }
  const cleanupScript = String(scripts["deploy:cloudflare:retired-do-cleanup"] ?? "");
  if (!cleanupScript.includes("verify:cloudflare-config") || !cleanupScript.includes("wrangler deploy --config wrangler.retired-do-cleanup.jsonc")) {
    failures.push("deploy:cloudflare:retired-do-cleanup must verify config and deploy wrangler.retired-do-cleanup.jsonc");
  }
  const serializedScripts = JSON.stringify(scripts);
  if (serializedScripts.includes("wrangler.containers.jsonc") || serializedScripts.includes("wrangler.local-first.jsonc")) {
    failures.push("package scripts must not reference the removed wrangler.containers.jsonc / wrangler.local-first.jsonc configs");
  }
  for (const retiredScript of ["deploy:core-cloud", "deploy:core-cloud:dry-run", "containers:build:core-cloud", "containers:push:core-cloud", "verify:runner-version", "test:core-cloud", "test:core-cloud-container"]) {
    if (scripts[retiredScript] !== undefined) {
      failures.push(`package script ${retiredScript} was retired with the cloud solver and must not return`);
    }
  }
  if (serializedScripts.toLowerCase().includes(legacySolverToken)) {
    failures.push("package scripts must not reference legacy solver containers");
  }
  if (packageJson?.dependencies?.["@cloudflare/containers"] !== undefined) {
    failures.push("@cloudflare/containers must stay removed — the Worker hosts no container");
  }
}

function validateNonProductionConfig(label, config, productionConfig, failures) {
  if (config.name === productionConfig?.name || config.name === productionWorkerName) {
    failures.push(`${label} config must not share the production Worker name "${productionConfig?.name ?? productionWorkerName}"`);
  }

  for (const productionDomain of productionDomains) {
    if (hasRoutePattern(config, productionDomain)) {
      failures.push(`${label} config must not route ${productionDomain}`);
    }
  }
}

function readWranglerConfig(path) {
  return parseJsonc(readFileSync(path, "utf8"), path);
}

function hasCustomDomainRoute(config, pattern) {
  return Array.isArray(config.routes) && config.routes.some((route) => route?.pattern === pattern && route?.custom_domain === true);
}

function hasRoutePattern(config, pattern) {
  return Array.isArray(config.routes) && config.routes.some((route) => route?.pattern === pattern);
}

function stripJsoncComments(source) {
  let output = "";
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        inString = false;
        quote = "";
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      inString = true;
      quote = char;
      output += char;
      continue;
    }

    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }

    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 1;
      output += " ";
      continue;
    }

    output += char;
  }

  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    validateCloudflareConfigs(readCloudflareConfigs());
    console.log("Cloudflare config verification passed.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
