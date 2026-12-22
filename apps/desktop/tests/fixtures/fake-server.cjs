// A stand-in for the Watchtower server process: it speaks the launcher's stdio protocol and accepts any WebSocket.
// The bootstrap's appVersion picks how it behaves.
const { createHash } = require('node:crypto')
const { existsSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const emit = line => process.stdout.write(`${JSON.stringify(line)}\n`)

createInterface({ input: process.stdin }).once('line', line => {
  const { appVersion: mode, dataDir } = JSON.parse(line)
  if (mode === 'silent') return
  if (mode === 'exits') process.exit(3)
  if (mode === 'locked') {
    emit({ _tag: 'Fatal', code: 'data-dir-locked' })
    process.exitCode = 1
    process.stdin.destroy()
    return
  }
  const crashed = join(dataDir, 'crashed')
  let upgrades = 0
  const server = createServer()
  server.on('upgrade', (request, socket) => {
    socket.on('error', () => undefined)
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    const protocol = request.headers['sec-websocket-protocol'].split(',')[0].trim()
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`,
    )
    upgrades += 1
    // Crashes once, after the shell opened both of its connections.
    if (mode === 'crashes-once' && upgrades === 2 && !existsSync(crashed)) {
      writeFileSync(crashed, '')
      setTimeout(() => process.exit(3), 50)
    }
  })
  server.listen(0, '127.0.0.1', () => emit({ _tag: 'Listening', port: server.address().port }))
  if (mode !== 'ignores-stdin') process.stdin.on('end', () => process.exit(0))
})
