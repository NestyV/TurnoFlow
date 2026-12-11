const { join } = require('node:path')
const { existsSync } = require('node:fs')

// Keep this path static so @vercel/nft and Turbopack include the worker in standalone output.
const worker = join(__dirname, 'safe-image-optimization-worker.linux-x64-musl')
if (!existsSync(worker)) {
  throw new Error('Missing safe-image-optimization worker')
}
module.exports = worker
