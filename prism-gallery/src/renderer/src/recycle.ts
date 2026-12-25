import { t } from './i18n'

// The main process sends sync-db only for successful moves.
export async function recycleImages(paths: string[]): Promise<string> {
  let failed = 0
  for (const path of new Set(paths)) {
    try {
      const result = await window.picrand.deleteImage(path)
      if (!result?.success) failed++
    } catch {
      failed++
    }
  }
  return failed ? t('delete.failed', { count: failed }) : t('context.deleted')
}
