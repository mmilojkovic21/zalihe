import { PasswordInput as MantinePasswordInput, type PasswordInputProps } from '@mantine/core'
import { useTranslation } from 'react-i18next'

/**
 * Mantine's PasswordInput with a translated name on the show/hide button; Mantine's own is English.
 * The button carries aria-pressed, so one name ("Show password") covers both states.
 */
export function PasswordInput({ toggleLabel, visibilityToggleButtonProps, ...props }: PasswordInputProps & { toggleLabel?: string }) {
  const { t } = useTranslation()
  return (
    <MantinePasswordInput
      {...props}
      visibilityToggleButtonProps={{ 'aria-label': toggleLabel ?? t('common.showPassword'), ...visibilityToggleButtonProps }}
    />
  )
}
