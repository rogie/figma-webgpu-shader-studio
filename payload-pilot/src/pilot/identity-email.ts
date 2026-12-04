export function verifiedStudioEmail(value: string): string | null {
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@]+@figma\.com$/.test(email) ? email : null
}
