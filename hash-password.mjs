import { pbkdf2Sync, randomBytes } from 'node:crypto'
const password = process.argv[2]
if (!password) throw new Error('Password required')
const salt = randomBytes(16).toString('hex')
console.log(`ADMIN_SALT=${salt}\nADMIN_PASSWORD_HASH=${pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex')}`)
