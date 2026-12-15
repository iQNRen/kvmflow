cask "kvmflow" do
  version "0.0.3"

  on_arm do
    sha256 "b41b45ec1d5a6dc00d62d0df1216c714f93848f9cd456082778b2506dbf0feb1"
    url "https://github.com/iqnren/kvmflow/releases/download/v#{version}/KVMFlow_#{version}_universal.dmg"
  end

  on_intel do
    sha256 "b41b45ec1d5a6dc00d62d0df1216c714f93848f9cd456082778b2506dbf0feb1"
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
