import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'

export interface UrlExtractResult {
  title: string
  body: string
  sourceHost: string
}

const PAYWALL_MARKERS = ['付费', '订阅后', '开通会员', '登录后查看', '加入专栏']

export class FetchError extends Error {
  constructor(readonly httpStatus?: number) {
    super(httpStatus ? `抓取 HTTP ${httpStatus}` : '抓取失败')
  }
}

export async function fetchHtml(url: string, timeoutS: number): Promise<{ html: string; status: number }> {
  const resp = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(timeoutS * 1000),
    redirect: 'follow',
  })
  if (!resp.ok) throw new FetchError(resp.status)
  const html = await resp.text()
  return { html, status: resp.status }
}

/** 付费墙判定（规格 E1）：正文 <200 字且命中付费标记，或 401/403。 */
export function detectPaywall(bodyText: string, httpStatus: number | undefined): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true
  if (bodyText.length >= 200) return false
  return PAYWALL_MARKERS.some((m) => bodyText.includes(m)) || bodyText.length < 20
}

/** readability 正文抽取（规格 §4.4；库选型变更走规格修订）。 */
export function extractFromHtml(html: string, url: string): UrlExtractResult {
  const dom = new JSDOM(html, { url })
  const article = new Readability(dom.window.document).parse()
  const docTitle = dom.window.document.querySelector('title')?.textContent?.trim() ?? ''
  const title = (article?.title ?? '').trim() || docTitle || url
  const body = (article?.textContent ?? dom.window.document.body?.textContent ?? '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  const sourceHost = new URL(url).hostname
  return { title, body, sourceHost }
}
