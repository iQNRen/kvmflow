cask "kvmflow" do
  version "0.0.2"

  on_arm do
    sha256 "5b4f9059db08b60ff8a49862fb79e92949fceaf9fbb69fe736fcd16a6c78ad95"
    url "https://github.com/iqnren/kvmflow/releases/download/v#{version}/KVMFlow_#{version}_universal.dmg"
  end

  on_intel do
    sha256 "5b4f9059db08b60ff8a49862fb79e92949fceaf9fbb69fe736fcd16a6c78ad95"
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
  depends_on macos: :monterey

  app "KVMFlow.app"

  zap trash: [
    "~/Library/Application Support/io.github.iqnren.kvmflow",
    "~/Library/Caches/io.github.iqnren.kvmflow",
    "~/Library/Logs/io.github.iqnren.kvmflow",
    "~/Library/Preferences/io.github.iqnren.kvmflow.plist",
  ]
end
