#!/usr/bin/env python3
"""Print package / versionName / versionCode of an Android App Bundle and check it before a Play upload.

Usage: python3 scripts/check-aab.py [path/to/app-release.aab]
With no path, checks the newest .aab under android/app/build/outputs and android/app/release.
Exits 1 if the bundle is stale or its versionCode is not above the last one built.
"""
import glob, os, re, sys, time, zipfile

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
gradle = os.path.join(root, "android", "app", "build.gradle")
built_file = os.path.join(root, "android", "last-built-versioncode.txt")

if len(sys.argv) > 1:
    path = sys.argv[1]
else:
    cands = glob.glob(os.path.join(root, "android/app/build/outputs/bundle/release/*.aab")) + \
            glob.glob(os.path.join(root, "android/app/release/*.aab"))
    if not cands:
        print("check-aab: no .aab found"); sys.exit(1)
    path = max(cands, key=os.path.getmtime)

manifest = zipfile.ZipFile(path).read("base/manifest/AndroidManifest.xml")
def attr(key):
    """Value of a manifest attribute: name, then field 3 (0x1a), a length byte and the text."""
    m = re.search(re.escape(key.encode()) + rb"\x1a([\x01-\x7f])", manifest)
    if not m:
        return None
    start = m.end()
    return manifest[start:start + m.group(1)[0]].decode("utf8", "replace")

code, name, pkg_name = attr("versionCode"), attr("versionName"), attr("package")
if not (code and name):
    print("check-aab: could not read version from", path); sys.exit(1)
bundle_code, bundle_name = int(code), name
age_min = (time.time() - os.path.getmtime(path)) / 60

print(f"check-aab: {path}")
print(f"  package      {pkg_name or '?'}")
print(f"  version      {bundle_name} ({bundle_code})")
print(f"  built        {age_min:.0f} min ago")

problems = []
g = open(gradle).read()
gc = int(re.search(r"versionCode (\d+)", g).group(1))
gn = re.search(r'versionName "([^"]+)"', g).group(1)
if (gc, gn) != (bundle_code, bundle_name):
    problems.append(f"bundle is {bundle_name} ({bundle_code}) but build.gradle says {gn} ({gc}): this bundle is stale, rebuild it")
if age_min > 120:
    problems.append("bundle is more than 2 hours old")
if os.path.exists(built_file):
    last = int(open(built_file).read().split()[0])
    if bundle_code < last:
        problems.append(f"versionCode {bundle_code} is below the last one built ({last})")
if " " in os.path.basename(path):
    problems.append("file name has a number in it (iCloud copy); use app-release.aab")

if problems:
    for p in problems: print("  PROBLEM:", p)
    sys.exit(1)
print("  OK to upload")
