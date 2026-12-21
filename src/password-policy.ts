export const minimumPasswordLength = 8
export const maximumPasswordLength = 128

export function passwordLengthError(password: string) {
  const length = [...password.normalize('NFC')].length
  if (length < minimumPasswordLength) return `Use at least ${minimumPasswordLength} characters.`
  if (length > maximumPasswordLength) return `Use at most ${maximumPasswordLength} characters.`
  return null
}
