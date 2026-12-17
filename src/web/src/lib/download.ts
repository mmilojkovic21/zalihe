import { ApiError } from '../api/errors'

/**
 * Downloads a file from the API (e.g. a CSV export) and saves it under the name the server gives.
 * Fetched rather than opened as a link, so a failed request throws ApiError for the screen to show
 * instead of opening a page with the error.
 */
export async function downloadFile(url: string): Promise<void> {
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) {
    throw await ApiError.fromResponse(response)
  }

  const blob = await response.blob()
  const href = URL.createObjectURL(blob)
  const link = Object.assign(document.createElement('a'), {
    href,
    download: fileName(response.headers.get('content-disposition')) ?? 'lagerko.csv',
  })
  document.body.append(link)
  link.click()
  link.remove()
  // After the click has started the download.
  setTimeout(() => URL.revokeObjectURL(href), 0)
}

/** The file name from a Content-Disposition header, preferring the UTF-8 form (filename*=UTF-8''…). */
export function fileName(header: string | null): string | null {
  if (!header) return null
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf8) return decodeURIComponent(utf8[1])
  const plain = /filename="?([^";]+)"?/i.exec(header)
  return plain ? plain[1] : null
}
