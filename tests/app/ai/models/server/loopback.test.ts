import { describe, expect, test } from 'bun:test'

import { isLoopbackURL } from '@/app/ai/models/server/loopback'

describe('isLoopbackURL', () => {
  test('is true for a server on this computer, whatever its port and path', () => {
    for (const url of [
      'http://localhost:11434/v1',
      'http://127.0.0.1:8421/v1',
      'https://localhost/v1',
      'http://[::1]:8080/v1',
      '  http://localhost:1234/v1  '
    ]) {
      expect(isLoopbackURL(url)).toBe(true)
    }
  })

  test('is false for any other host, however it is dressed', () => {
    for (const url of [
      'https://api.openai.com/v1',
      'http://192.168.1.20:11434/v1',
      'http://localhost.evil.example/v1',
      'http://evil.example/localhost',
      'http://localhost@evil.example/',
      'ftp://localhost/v1',
      'localhost:11434',
      ''
    ]) {
      expect(isLoopbackURL(url)).toBe(false)
    }
  })
})
