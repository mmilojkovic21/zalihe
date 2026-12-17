import { Anchor, Group, Stack, Text, Title } from '@mantine/core'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { LanguageSwitch } from '../components/LanguageSwitch'
import { Logo } from '../components/Logo'
import { ThemeToggle } from '../components/ThemeToggle'
import { formatDate } from '../lib/format'
import { legal } from './legal'

/**
 * A public legal page (privacy policy, terms of use), readable signed in or not, so it can be read
 * before registering. Texts are under `<page>.title`, `<page>.intro` and `<page>.sections.<section>`.
 */
export function LegalPage({ page, sections }: { page: keyof typeof legal.updated; sections: readonly string[] }) {
  const { t, i18n } = useTranslation()
  const values = { controller: legal.controller, place: legal.place, email: legal.email }
  return (
    <Stack maw={720} mx="auto" px="md" py="xl" gap="lg">
      <Group justify="space-between">
        <Anchor component={Link} to="/" aria-label={t('common.appName')}>
          <Logo />
        </Anchor>
        <Group gap="xs">
          <LanguageSwitch />
          <ThemeToggle />
        </Group>
      </Group>

      <Stack gap={4}>
        <Title order={1} lts="-0.01em">
          {t(`${page}.title`)}
        </Title>
        <Text fz="xs" c="dimmed">
          {t(`${page}.updated`, { date: formatDate(legal.updated[page], i18n.language) })}
        </Text>
      </Stack>

      <Text>{t(`${page}.intro`)}</Text>

      {sections.map((section) => (
        <Stack key={section} component="section" gap={4}>
          <Title order={2}>{t(`${page}.sections.${section}.title`)}</Title>
          <Text style={{ whiteSpace: 'pre-line' }}>{t(`${page}.sections.${section}.body`, values)}</Text>
        </Stack>
      ))}
    </Stack>
  )
}
