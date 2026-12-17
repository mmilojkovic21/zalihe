import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useGetCurrentUser } from '../api/generated/auth/auth'
import { isLanguage, setLanguage } from '../i18n'

/**
 * The signed-in user, or `isAnonymous` when the API answers that nobody is signed in (204).
 * Also applies the user's saved language to the UI.
 */
export function useCurrentUser() {
  const { i18n } = useTranslation()
  const query = useGetCurrentUser({ query: { staleTime: 5 * 60 * 1000 } })

  const user = query.data || undefined
  const language = user?.language
  useEffect(() => {
    if (isLanguage(language) && language !== i18n.language) {
      void setLanguage(language)
    }
  }, [language, i18n.language])

  const isAnonymous = query.isSuccess && !user
  return { ...query, user, isAnonymous }
}
