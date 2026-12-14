import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export function updateHomebrewCaskContent(content, { version, sha256, arch = 'universal' }) {
  let next = content.replace(/^(\s*version\s+)"[^"]+"/m, `$1"${version}"`)
  if (!sha256) {
    return next
  }

  if (arch === 'arm' || arch === 'aarch64') {
    next = next.replace(
      /(on_arm\s+do\s*\n\s*sha256\s+)(?::no_check|"[^"]+")/,
      `$1"${sha256}"`,
    )
  } else if (arch === 'intel' || arch === 'x64') {
    next = next.replace(
      /(on_intel\s+do\s*\n\s*sha256\s+)(?::no_check|"[^"]+")/,
      `$1"${sha256}"`,
    )
  } else {
    next = next.replace(/(sha256\s+)(?::no_check|"[^"]+")/g, `$1"${sha256}"`)
    next = next.replace(/KVMFlow_#\{version\}_aarch64\.dmg/g, 'KVMFlow_#{version}_universal.dmg')
  }
  return next
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function main() {
  const args = process.argv.slice(2)
  const getArg = (name) => {
    const idx = args.indexOf(name)
    return idx >= 0 ? args[idx + 1] : undefined
  }
  const version = getArg('--version')
  const dmgPath = getArg('--dmg')
  const arch = getArg('--arch') || (dmgPath?.includes('aarch64') ? 'arm' : 'universal')
  const caskPath = getArg('--cask') || path.resolve('Casks/kvmflow.rb')

  if (!version) {
    throw new Error('Missing --version <x.y.z>')
  }

  const sha256 = dmgPath && fs.existsSync(dmgPath) ? sha256File(dmgPath) : undefined
  const current = fs.readFileSync(caskPath, 'utf8')
  const updated = updateHomebrewCaskContent(current, { version, sha256, arch })
  fs.writeFileSync(caskPath, updated)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
