#!/usr/bin/env node
/**
 * Android marketing version helpers.
 *
 * Google Play closes a version train after it ships. The next Play Store
 * upload needs a higher versionName, not just a higher versionCode.
 *
 *   npm run android:prep          # runs check before prep (blocks if version stale)
 *   npm run android:bump-version  # 3.11 → 3.12 in build.gradle + app-config
 *   npm run android:shipped       # run after a version goes live on the Play Store
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const buildGradle = path.join(root, "android", "app", "build.gradle");
const appConfig = path.join(root, "lib", "app-config.js");
const lastShippedFile = path.join(root, "android", "last-shipped-version.txt");

function readVersionName() {
  if (!fs.existsSync(buildGradle)) {
    console.warn("android-version: build.gradle not found");
    return null;
  }
  const match = fs.readFileSync(buildGradle, "utf8").match(/versionName "([^"]+)"/);
  return match ? match[1].trim() : null;
}

function writeVersionName(next) {
  const text = fs.readFileSync(buildGradle, "utf8");
  fs.writeFileSync(buildGradle, text.replace(/versionName "[^"]+"/, `versionName "${next}"`));
  if (fs.existsSync(appConfig)) {
    const cfg = fs.readFileSync(appConfig, "utf8");
    fs.writeFileSync(appConfig, cfg.replace(/(version: )'[^']+'/, `$1'${next}'`));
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
  const current = readVersionName();
  if (!current) {
    console.warn("android-version: skipping check (no versionName)");
    return;
  }
  // Google Play has no public lookup, so use the higher of the recorded Play version and the live App Store
  // version. Over-bumping only changes the version label; under-bumping would get the upload rejected.
  const live = await fetchLiveAppStoreVersion();
  const lastShipped = readLastShipped();
  let floor = lastShipped || null;
  if (live && (!floor || compareVersions(live, floor) > 0)) floor = live;
  if (!floor) {
    console.warn("android-version: no live version known; skipping check");
    return;
  }
  if (compareVersions(current, floor) <= 0) {
    const next = bumpPatch(floor);
    writeVersionName(next);
    console.log(`android-version: ${current} is not above ${floor} (already shipped on a store); bumped to ${next} automatically`);
    return;
  }
  console.log(`android-version: OK (${current} > ${floor})`);
}

function cmdBump() {
  const current = readVersionName();
  if (!current) {
    console.error("android-version: versionName not found");
    process.exit(1);
  }
  const next = bumpPatch(current);
  writeVersionName(next);
  console.log(`android-version: ${current} → ${next}`);
}

function cmdShipped() {
  const current = readVersionName();
  if (!current) {
    console.error("android-version: versionName not found");
    process.exit(1);
  }
  const prev = readLastShipped();
  writeLastShipped(current);
  console.log(`android-version: recorded last shipped ${current}${prev ? ` (was ${prev})` : ""}`);
  console.log("  Run this after the version is live on the Play Store.");
}

const cmd = process.argv[2];
if (cmd === "check") cmdCheck().catch((e) => { console.error(e); process.exit(1); });
else if (cmd === "bump") cmdBump();
else if (cmd === "shipped") cmdShipped();
else {
  console.error("Usage: node scripts/android-version.cjs check|bump|shipped");
  process.exit(1);
}
