cask "kvmflow" do
  version "0.0.1"

  on_arm do
    sha256 "17c34d05cbff881cd69894489ce35a711c3b05d3a2b841a952313716e1569f64"
    url "https://github.com/iqnren/kvmflow/releases/download/v#{version}/KVMFlow_#{version}_aarch64.dmg"
  end

  on_intel do
    sha256 :no_check
    url "https://github.com/iqnren/kvmflow/releases/download/v#{version}/KVMFlow_#{version}_universal.dmg"
  end

  name "KVMFlow"
  desc "Share keyboard, mouse, clipboard, files, and wireless display across devices"
  homepage "https://github.com/iqnren/kvmflow"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: ">= :monterey"

  app "KVMFlow.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-cr", "#{appdir}/KVMFlow.app"],
                   sudo: false
  end

  zap trash: [
    "~/Library/Application Support/io.github.iqnren.kvmflow",
    "~/Library/Caches/io.github.iqnren.kvmflow",
    "~/Library/Logs/io.github.iqnren.kvmflow",
    "~/Library/Preferences/io.github.iqnren.kvmflow.plist",
  ]
end
