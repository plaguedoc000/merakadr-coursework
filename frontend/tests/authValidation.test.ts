import { test } from 'node:test'
import assert from 'node:assert/strict'
import { passwordChecks, validateEmail, validateRegistrationPassword } from '../src/lib/authValidation.ts'

test('validateEmail accepts standard addresses and rejects malformed inputs', () => {
  assert.equal(validateEmail('student@bmstu.ru'), null)
  assert.equal(validateEmail('  nikita.kuzin+lab@sub.example.com  '), null)
  assert.notEqual(validateEmail(''), null)
  assert.notEqual(validateEmail('plainaddress'), null)
  assert.notEqual(validateEmail('user@localhost'), null)
  assert.notEqual(validateEmail('user..name@example.com'), null)
  assert.notEqual(validateEmail('@example.com'), null)
  assert.notEqual(validateEmail('user@.com'), null)
})

test('passwordChecks enforces length >= 8 and letter+digit mix', () => {
  assert.deepEqual(passwordChecks('short1'), { minLen: false, hasMix: true })
  assert.deepEqual(passwordChecks('onlyletters'), { minLen: true, hasMix: false })
  assert.deepEqual(passwordChecks('12345678'), { minLen: true, hasMix: false })
  assert.deepEqual(passwordChecks('LabPass2026'), { minLen: true, hasMix: true })
  assert.deepEqual(passwordChecks('Пароль2026'), { minLen: true, hasMix: true })
})

test('validateRegistrationPassword verifies rules and confirmation match', () => {
  assert.notEqual(validateRegistrationPassword('abc123', 'abc123'), null)
  assert.notEqual(validateRegistrationPassword('abcdefgh', 'abcdefgh'), null)
  assert.notEqual(validateRegistrationPassword('LabPass2026', ''), null)
  assert.notEqual(validateRegistrationPassword('LabPass2026', 'LabPass2025'), null)
  assert.equal(validateRegistrationPassword('LabPass2026', 'LabPass2026'), null)
})
