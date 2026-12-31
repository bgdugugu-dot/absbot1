#!/bin/bash
# Builds the unsigned IPA on Linux. SWIFT: folder of a Swift toolchain. SDK: an iPhoneOS SDK.
# RES: a folder with links to the toolchain's clang and shims, and "iphoneos" leading to $SDK/usr/lib/swift.
set -euo pipefail
cd "$(dirname "$0")"
value() { sed -n "s/.*$1: \"\{0,1\}\([^\"]*\)\"\{0,1\}.*/\1/p" project.yml | head -1; }
VERSION=$(value CFBundleShortVersionString) BUILD=$(value CFBundleVersion)
OUT=build/linux APP=build/linux/Payload/CloudBrowser.app
rm -rf $OUT; mkdir -p $APP
"$SWIFT/usr/bin/swiftc" -target arm64-apple-ios16.0 -sdk "$SDK" -swift-version 5 -O -wmo -parse-as-library \
  -module-name CloudBrowser -module-cache-path "${CACHE:-build/cache}" -resource-dir "$RES" \
  -emit-object -o $OUT/app.o Sources/*.swift
"${LD:-ld64.lld-18}" -arch arm64 -platform_version ios 16.0 16.5 -syslibroot "$SDK" -L "$SDK/usr/lib/swift" -L "$SDK/usr/lib" \
  -execute -e _main -dead_strip -headerpad 0x1000 -adhoc_codesign -rpath /usr/lib/swift -lobjc -lSystem -o $APP/CloudBrowser $OUT/app.o
python3 - "$APP" "$VERSION" "$BUILD" <<'P'
import plistlib, sys
app, version, build = sys.argv[1:]
plistlib.dump({
    'CFBundleDevelopmentRegion': 'en', 'CFBundleDisplayName': 'Cloud Browser', 'CFBundleExecutable': 'CloudBrowser',
    'CFBundleIdentifier': 'com.example.cloudbrowser', 'CFBundleInfoDictionaryVersion': '6.0', 'CFBundleName': 'CloudBrowser',
    'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': version, 'CFBundleVersion': build,
    'CFBundleSupportedPlatforms': ['iPhoneOS'], 'DTPlatformName': 'iphoneos', 'DTPlatformVersion': '16.5', 'DTSDKName': 'iphoneos16.5',
    'MinimumOSVersion': '16.0', 'LSRequiresIPhoneOS': True, 'UIDeviceFamily': [1, 2], 'UIRequiredDeviceCapabilities': ['arm64'],
    'UILaunchScreen': {}, 'ITSAppUsesNonExemptEncryption': False, 'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
    'UISupportedInterfaceOrientations': ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'],
}, open(f'{app}/Info.plist', 'wb'), fmt=plistlib.FMT_BINARY)
P
printf 'APPL????' > $APP/PkgInfo
(cd $OUT && zip -qry "CloudBrowser-$VERSION.ipa" Payload)
ls -l "$OUT/CloudBrowser-$VERSION.ipa"
