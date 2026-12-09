/**
 * 社交分享文本清洗（v1.3，抖音分享口令事故驱动）：
 * 「6.48 复制打开抖音，看看【标题】…https://v.douyin.com/xxx/ xSl:/ 03/10 :3pm F@U.lC」
 * 这类口令串 → 提取【标题】+ 链接 + 干净描述，噪声口令全剥掉。
 */

const URL_PATTERN = /https?:\/\/\S+/

export interface CleanShare {
  url: string | null
  /** 【】内或首行提炼的标题；没有则 null */
  title: string | null
  /** 去噪后的描述文本（不含链接） */
  description: string
  /** 是否命中社交分享模式（决定媒体链接特殊处理） */
  isShareBlob: boolean
}

const SHARE_MARKERS = [/复制打开/u, /x\s*[A-Za-z]\s*:\//u, /口令/u]

/** 已知媒体短链域（视频内容 bot 抓不到正文，走媒体指针素材） */
const MEDIA_HOST_SUFFIXES = ['v.douyin.com', 'douyin.com', 'iesdouyin.com', 'b23.tv']

export function isMediaHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return MEDIA_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix))
  } catch {
    return false
  }
}

export function cleanShareText(text: string): CleanShare {
  const url = text.match(URL_PATTERN)?.[0] ?? null
  let t = text
  if (url) t = t.replace(url, ' ')
  const bracketMatch = t.match(/【([^】]+)】/u)
  const title = bracketMatch?.[1]?.trim() ?? null

  const isShareBlob = SHARE_MARKERS.some((m) => m.test(text))

  // 剥噪声：分享码前缀、口令串、平台引导语、时间戳碎片
  t = t
    .replace(/【[^】]*】/gu, ' ')
    .replace(/^[0-9.]+\s*复制打开\S*[，,]?\s*/u, '')
    .replace(/[A-Za-z]{2,4}\s*:\s*\/?/gu, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}\b/gu, ' ')
    .replace(/\b\d{1,2}:\d{2}\s*(?:am|pm)?\s*/giu, ' ')
    .replace(/\b[A-Z@.][A-Z@.\s]{6,}\b/gu, ' ')
    .replace(/复制打开\S*/gu, ' ')
    .replace(/看看\s*/gu, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()

  return { url, title, description: t, isShareBlob }
}
