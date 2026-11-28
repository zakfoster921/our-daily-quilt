#!/usr/bin/env node
/**
 * iOS marketing version helpers.
 *
 * Apple closes a version train after it ships (e.g. 2.0.2). The next App Store
 * upload needs a higher MARKETING_VERSION, not just a higher build number.
 *
 *   npm run ios              # runs check before prep (blocks if version stale)
 *   npm run ios:bump-version # 2.1 → 2.2 in Xcode + app-config
 *   npm run ios:shipped      # run after a version goes live on the App Store
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pbxproj = path.join(root, "ios", "App", "App.xcodeproj", "project.pbxproj");
const appConfig = path.join(root, "lib", "app-config.js");
const lastShippedFile = path.join(root, "ios", "last-shipped-version.txt");

function readMarketingVersion() {
  if (!fs.existsSync(pbxproj)) {
    console.warn("ios-version: project.pbxproj not found");
    return null;
  }
  const match = fs.readFileSync(pbxproj, "utf8").match(/MARKETING_VERSION = ([^;]+);/);
  return match ? match[1].trim() : null;
}

function writeMarketingVersion(next) {
  const text = fs.readFileSync(pbxproj, "utf8");
  fs.writeFileSync(
    pbxproj,
    text.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${next};`)
  );
  if (fs.existsSync(appConfig)) {
    const cfg = fs.readFileSync(appConfig, "utf8");
    fs.writeFileSync(
      appConfig,
      cfg.replace(/(version: )'[^']+'/, `$1'${next}'`)
    );
  }
}

function parseParts(version) {
  return String(version)
    .trim()
    .split(".")
    .map((part) => parseInt(part, 10) || 0);
}

/** @returns {-1 | 0 | 1} */
function compareVersions(a, b) {
  const left = parseParts(a);
  const right = parseParts(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const lv = left[i] ?? 0;
    const rv = right[i] ?? 0;
    if (lv < rv) return -1;
    if (lv > rv) return 1;
  }
  return 0;
}

function readLastShipped() {
  if (!fs.existsSync(lastShippedFile)) return null;
  const line = fs
    .readFileSync(lastShippedFile, "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s && !s.startsWith("#"));
  return line || null;
}

function writeLastShipped(version) {
  fs.writeFileSync(lastShippedFile, `${version}\n`);
}

function bumpPatch(version) {
  const parts = parseParts(version);
  if (parts.length === 2) {
    parts[1] += 1;
    return parts.join(".");
  }
  if (parts.length < 3) parts.push(0);
  parts[parts.length - 1] += 1;
  return parts.join(".");
}

async function fetchLiveAppStoreVersion() {
  try {
    if (typeof fetch !== "function") return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch(
      "https://itunes.apple.com/lookup?bundleId=com.zakfoster.ourdailyquilt&country=us",
      { signal: ctl.signal, headers: { "Cache-Control": "no-cache" } }
    );
    clearTimeout(timer);
    const data = await res.json();
    const v = data && data.results && data.results[0] && data.results[0].version;
    return v ? String(v).trim() : null;
  } catch (_) {
    return null;
  }
}

async function cmdCheck() {
  const current = readMarketingVersion();
  if (!current) {
    console.warn("ios-version: skipping check (no MARKETING_VERSION)");
    return;
  }
  // Ask the App Store what is live, so nobody has to run `npm run ios:shipped` by hand after a release.
  const live = await fetchLiveAppStoreVersion();
  let lastShipped = readLastShipped();
  if (live && (!lastShipped || compareVersions(live, lastShipped) > 0)) {
    writeLastShipped(live);
    console.log(`ios-version: App Store lists ${live} as live; recorded as last shipped${lastShipped ? ` (was ${lastShipped})` : ""}`);
    lastShipped = live;
  } else if (!live) {
    console.warn("ios-version: could not reach the App Store to check the live version; using ios/last-shipped-version.txt");
  }
  if (!lastShipped) {
    console.warn("ios-version: no live version known; skipping check");
    return;
  }
  if (compareVersions(current, lastShipped) <= 0) {
    const next = bumpPatch(lastShipped);
    writeMarketingVersion(next);
    console.log(`ios-version: ${current} is already live or shipped; bumped to ${next} automatically`);
    return;
  }
  console.log(`ios-version: OK (${current} > last shipped ${lastShipped})`);
}

function cmdBump() {
  const current = readMarketingVersion();
  if (!current) {
    console.error("ios-version: MARKETING_VERSION not found");
    process.exit(1);
  }
  const next = bumpPatch(current);
  writeMarketingVersion(next);
  console.log(`ios-version: ${current} → ${next}`);
}

function cmdShipped() {
  const current = readMarketingVersion();
  if (!current) {
    console.error("ios-version: MARKETING_VERSION not found");
    process.exit(1);
  }
  const prev = readLastShipped();
  writeLastShipped(current);
  console.log(`ios-version: recorded last shipped ${current}${prev ? ` (was ${prev})` : ""}`);
  console.log("  Run this after the version is live on the App Store.");
}

const cmd = process.argv[2];
if (cmd === "check") cmdCheck().catch((e) => { console.error(e); process.exit(1); });
else if (cmd === "bump") cmdBump();
else if (cmd === "shipped") cmdShipped();
else {
  console.error("Usage: node scripts/ios-version.cjs check|bump|shipped");
  process.exit(1);
}
