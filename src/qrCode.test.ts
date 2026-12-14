import assert from 'node:assert/strict'
import test from 'node:test'
import { generateQrMatrix } from './qrCode.ts'

test('generates valid QR matrix with finder patterns for LAN display URL', () => {
  const qr = generateQrMatrix('http://192.168.8.138:47845/?token=a1b2c3d4')
  assert.ok(qr.size >= 29)
  assert.equal(qr.modules.length, qr.size)
  assert.equal(qr.modules[0].length, qr.size)
  // Top-left finder pattern center (3,3) is always dark
  assert.equal(qr.modules[3][3], true)
  // Dark module at (size - 8, 8) is always true
  assert.equal(qr.modules[qr.size - 8][8], true)
})
