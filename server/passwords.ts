import { dictionary } from '@zxcvbn-ts/language-common'
import { passwordLengthError } from '../src/password-policy'

const commonPasswords = new Set([
  ...dictionary['passwords-common'].map(passwordKey),
  '123456789012345',
  'passwordpassword',
  'krikbuzzlivepassword',
])

function passwordKey(value: string) {
  return value.normalize('NFC').trim().toLowerCase()
}

export function signupPasswordError(password: string, email: string, name: string, username: string | null = null) {
  const lengthError = passwordLengthError(password)
  if (lengthError) return lengthError
  const candidate = passwordKey(password)
  const expected = [email, email.split('@', 1)[0], name, username ?? ''].map(passwordKey)
  if (!candidate || commonPasswords.has(candidate) || expected.includes(candidate)) {
    return 'Choose a different password. This one is common or too easy to guess from your account details.'
  }
  return null
}
