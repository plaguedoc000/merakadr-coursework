const EMAIL_RE =
  /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/i
const HAS_LETTER = /[A-Za-zА-Яа-яЁё]/
const HAS_DIGIT = /\d/

export function validateEmail(raw: string): string | null {
  const v = raw.trim()
  if (!v) return 'Введите адрес электронной почты'
  if (v.length > 128 || v.includes('..') || !EMAIL_RE.test(v)) {
    return 'Введите корректный email, например name@example.com'
  }
  return null
}

export function passwordChecks(pw: string) {
  return {
    minLen: pw.length >= 8 && pw.length <= 128,
    hasMix: HAS_LETTER.test(pw) && HAS_DIGIT.test(pw),
  }
}

export function validateRegistrationPassword(pw: string, confirm: string): string | null {
  const c = passwordChecks(pw)
  if (!c.minLen) return 'Пароль должен содержать от 8 до 128 символов'
  if (!c.hasMix) return 'Пароль должен содержать буквы и цифры'
  if (!confirm) return 'Повторите пароль для проверки'
  if (pw !== confirm) return 'Пароли не совпадают'
  return null
}
