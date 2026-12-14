import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { updateHomebrewCaskContent } from './update-homebrew-cask.mjs'

test('updates Homebrew cask version and arm sha256 cleanly', () => {
  const initial = fs.readFileSync(new URL('../Casks/kvmflow.rb', import.meta.url), 'utf8')
  const updated = updateHomebrewCaskContent(initial, {
    version: '0.2.0',
    sha256: 'deadbeef0123456789abcdefdeadbeef0123456789abcdefdeadbeef01234567',
    arch: 'arm',
  })
  assert.match(updated, /version "0\.2\.0"/)
  assert.match(updated, /on_arm\s+do\s*\n\s*sha256 "deadbeef0123456789abcdefdeadbeef0123456789abcdefdeadbeef01234567"/)
  assert.match(updated, /KVMFlow_#\{version\}_aarch64\.dmg"/)
})
