/** 脱敏（规格 §5.3 v1 模式清单，送 LLM 与落 `_raw/` 前执行；config.sanitize.extra 可追加）。 */

interface Pattern {
  type: string
  regex: RegExp
}

const BASE_PATTERNS: Pattern[] = [
  { type: 'api-key', regex: /sk-[A-Za-z0-9_\-]{16,}/g },
  { type: 'bearer', regex: /(?i:bearer)\s+[A-Za-z0-9._\-]{16,}/gi },
  { type: 'kv-secret', regex: /\b(?:password|passwd|pwd|token|secret|apikey|api_key)\b\s*[=:：]\s*\S+/gi },
  { type: 'mobile', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { type: 'idcard', regex: /(?<!\d)\d{17}[\dXx](?!\d)/g },
]

export interface SanitizeResult {
  text: string
  hits: number
}

export function sanitize(text: string, extraPatterns: string[] = []): SanitizeResult {
  const patterns: Pattern[] = [
    ...BASE_PATTERNS,
    ...extraPatterns.map((p) => {
      try {
        return { type: 'extra', regex: new RegExp(p, 'g') }
      } catch {
        return { type: 'extra-invalid-ignored', regex: /$^/ }
      }
    }),
  ]
  let hits = 0
  let out = text
  for (const { type, regex } of patterns) {
    out = out.replace(regex, (match) => {
      hits += 1
      return `[REDACTED:${type}]`
    })
  }
  return { text: out, hits }
}
