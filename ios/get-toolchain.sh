#!/bin/bash
# Fetches what build-linux.sh needs into a folder (about 4 GB): bash get-toolchain.sh FOLDER
# Afterwards: SWIFT=FOLDER/swift-6.1-RELEASE-ubuntu24.04 SDK=FOLDER/sdks/iPhoneOS16.5.sdk RES=FOLDER/res CACHE=FOLDER/cache ./build-linux.sh
set -euo pipefail
mkdir -p "$1"; cd "$1"; HERE=$PWD
curl -fsSL https://download.swift.org/swift-6.1-release/ubuntu2404/swift-6.1-RELEASE/swift-6.1-RELEASE-ubuntu24.04.tar.gz | tar xz
git clone -q --depth 1 --filter=blob:none --no-checkout https://github.com/theos/sdks sdks
git -C sdks sparse-checkout set --no-cone '/iPhoneOS16.5.sdk/'
git -C sdks checkout -q
S=$HERE/swift-6.1-RELEASE-ubuntu24.04/usr/lib SDK=$HERE/sdks/iPhoneOS16.5.sdk
mkdir -p res/apinotes
ln -sfn "$S/swift/shims" res/shims
ln -sfn "$S/clang/$(ls "$S/clang" | head -1)" res/clang
ln -sfn "$SDK/usr/lib/swift" res/iphoneos
for f in Dispatch os; do curl -fsSL "https://raw.githubusercontent.com/swiftlang/swift/swift-6.1-RELEASE/apinotes/$f.apinotes" -o "res/apinotes/$f.apinotes"; done
# One log message in this SDK does not compile outside Xcode.
python3 - "$SDK/System/Library/Frameworks/SwiftUI.framework/Modules/SwiftUI.swiftmodule/arm64-apple-ios.swiftinterface" <<'P'
import re, sys
p = sys.argv[1]; s = open(p).read()
s = re.sub(r'(os_log\([^"\n]*)"""(.*?)"""', lambda m: m[1] + '"SwiftUI runtime issue"' if '\\(' in m[2] else m[0], s, flags=re.S)
open(p, 'w').write(s)
P
