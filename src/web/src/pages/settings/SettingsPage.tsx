import { Box, Group, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core'
import { useQueryClient } from '@tanstack/react-query'
import { type CSSProperties, type ReactNode, type SubmitEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, NavLink, useParams } from 'react-router'
import { fieldErrorMessages, formErrorMessage } from '../../api/errors'
import { useChangePassword, useUpdateCompany, useUpdateProfile } from '../../api/generated/account/account'
import { getGetCurrentUserQueryKey } from '../../api/generated/auth/auth'
import type { CurrentUserResponse } from '../../api/generated/model'
import { type Permissions, usePermissions } from '../../auth/permissions'
import { useCurrentUser } from '../../auth/useCurrentUser'
import { Eyebrow } from '../../components/Eyebrow'
import { SaveButton } from '../../components/feedback'
import { PasswordInput } from '../../components/PasswordInput'
import feedbackClasses from '../../components/feedback.module.css'
import { languages } from '../../i18n'
import { useSaved } from '../../lib/useSaved'
import { useSlidingBox } from '../../lib/useSlidingBox'
import { useShake } from '../../lib/useShake'
import classes from './SettingsPage.module.css'
import { StockCheckSection } from './StockCheckSection'
import { UsersSection } from './UsersSection'

const sectionStyle = { borderRadius: 'var(--mantine-radius-md)' }

/**
 * The parts of the settings, by group, each at its own address (/settings/users). A group with
 * `requires` is shown only to users with that permission; everyone has their own account.
 */
const groups = [
  { key: 'company', sections: ['company', 'users'], requires: 'manageCompany' },
  { key: 'account', sections: ['profile', 'password'] },
  { key: 'maintenance', sections: ['stock-check'], requires: 'manage' },
] as const satisfies readonly { key: string; sections: readonly string[]; requires?: keyof Permissions }[]

type SettingsSection = (typeof groups)[number]['sections'][number]

const groupsFor = (permissions: Permissions) => groups.filter((group) => !('requires' in group) || permissions[group.requires])

const sectionTitleKeys: Record<SettingsSection, string> = {
  company: 'settings.company.title',
  users: 'settings.users.title',
  profile: 'settings.profile.title',
  password: 'settings.password.title',
  'stock-check': 'settings.stockCheck.title',
}

const isSection = (value: string | undefined): value is SettingsSection => !!value && value in sectionTitleKeys

/**
 * Settings of the company and of the signed-in user, one part at a time beside a menu of all parts
 * (DESIGN.md "Podešavanja"). Each form is saved on its own. An unknown address opens the first part.
 */
export function SettingsPage() {
  const { t } = useTranslation()
  const { user } = useCurrentUser()
  const { section } = useParams()
  const visible = groupsFor(usePermissions())
  const allowed: readonly SettingsSection[] = visible.flatMap((group) => group.sections)

  // The parts depend on the role, so nothing is decided before the user is known.
  if (!user) return null
  // An unknown part, or one the user's role doesn't include, opens the first part the user has.
  if (!isSection(section) || !allowed.includes(section)) return <Navigate to={`/settings/${allowed[0]}`} replace />

  return (
    <Stack gap="lg">
      <Title order={1} lts="-0.01em">
        {t('settings.title')}
      </Title>
      <div className={classes.layout}>
        <SettingsMenu groups={visible} />
        {/* Keyed by the part, so a newly chosen one rises into place (DESIGN.md "Pokret"). */}
        <div key={section} className={`${classes.content} ${feedbackClasses.rise}`}>
          <SectionContent section={section} user={user} />
        </div>
      </div>
    </Stack>
  )
}

function SectionContent({ section, user }: { section: SettingsSection; user: CurrentUserResponse }) {
  switch (section) {
    case 'company':
      return <CompanyForm user={user} />
    case 'users':
      return <UsersSection user={user} />
    case 'profile':
      return <ProfileForm user={user} />
    case 'password':
      return <PasswordForm />
    case 'stock-check':
      return <StockCheckSection />
  }
}

/** Links to every part, grouped; the current one's background slides to the chosen link. */
function SettingsMenu({ groups }: { groups: ReturnType<typeof groupsFor> }) {
  const { t } = useTranslation()
  const menu = useRef<HTMLElement>(null)
  const current = useSlidingBox(menu, '[aria-current="page"]')

  return (
    <nav ref={menu} className={classes.menu} aria-label={t('settings.sections')}>
      {current.box && (
        <span
          className={classes.current}
          data-placed={current.placed || undefined}
          style={
            {
              '--x': `${current.box.x}px`,
              '--y': `${current.box.y}px`,
              width: current.box.width,
              height: current.box.height,
            } as CSSProperties
          }
          aria-hidden
        />
      )}
      {groups.map((group) => (
        <div key={group.key} className={classes.group}>
          <span className={classes.groupLabel}>
            <Eyebrow>{t(`settings.groups.${group.key}`)}</Eyebrow>
          </span>
          {group.sections.map((section) => (
            <NavLink key={section} to={`/settings/${section}`} className={`z-focus ${classes.link}`}>
              {t(sectionTitleKeys[section])}
            </NavLink>
          ))}
        </div>
      ))}
      <Link to="/privacy" target="_blank" className={`z-focus ${classes.link}`}>
        {t('settings.privacy')}
      </Link>
    </nav>
  )
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} p="lg" bg="var(--z-surface)" bd="1px solid var(--z-line)" style={sectionStyle}>
      <Stack gap="md">
        <Stack gap={2}>
          <Title order={2}>{title}</Title>
          <Text fz="sm" c="dimmed">
            {description}
          </Text>
        </Stack>
        {children}
      </Stack>
    </Box>
  )
}

/** The form's fields, at most 480 px wide, with its error and save button under them. */
function Form({
  onSubmit,
  shakeClass,
  error,
  saving,
  saved,
  children,
}: {
  onSubmit: () => void
  shakeClass: string | undefined
  error: string | null
  saving: boolean
  saved: boolean
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <form
      noValidate
      className={shakeClass}
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <Stack gap="md" maw={480}>
        {children}
        {error && (
          <Text role="alert" fz="sm" c="var(--mantine-color-error)">
            {error}
          </Text>
        )}
        <Group>
          <SaveButton type="submit" loading={saving} saved={saved}>
            {t('settings.save')}
          </SaveButton>
        </Group>
      </Stack>
    </form>
  )
}

/** Puts the answer in place of "me", so the menu, the name and the language change at once. */
function useShowUser() {
  const queryClient = useQueryClient()
  return (user: CurrentUserResponse) => queryClient.setQueryData(getGetCurrentUserQueryKey(), user)
}

function CompanyForm({ user }: { user: CurrentUserResponse }) {
  const { t } = useTranslation()
  const [name, setName] = useState(user.tenantName)
  const saved = useSaved()
  const shake = useShake()
  const showUser = useShowUser()
  const save = useUpdateCompany({
    mutation: {
      onSuccess: async (updated) => {
        showUser(updated)
        setName(updated.tenantName)
        await saved.confirm()
      },
      onError: shake.shake,
    },
  })
  const fieldErrors = fieldErrorMessages(t, save.error)

  return (
    <Section title={t('settings.company.title')} description={t('settings.company.description')}>
      <Form
        onSubmit={() => save.mutate({ data: { name } })}
        shakeClass={shake.className}
        error={formErrorMessage(t, save.error)}
        saving={save.isPending}
        saved={saved.saved}
      >
        <TextInput
          label={t('settings.company.name')}
          autoComplete="organization"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          error={fieldErrors.name}
        />
      </Form>
    </Section>
  )
}

function ProfileForm({ user }: { user: CurrentUserResponse }) {
  const { t } = useTranslation()
  const [name, setName] = useState(user.name)
  const [language, setLanguageChoice] = useState(user.language)
  const saved = useSaved()
  const shake = useShake()
  const showUser = useShowUser()
  const save = useUpdateProfile({
    mutation: {
      onSuccess: async (updated) => {
        // The new language applies through "me" (useCurrentUser), right after saving.
        showUser(updated)
        setName(updated.name)
        await saved.confirm()
      },
      onError: shake.shake,
    },
  })
  const fieldErrors = fieldErrorMessages(t, save.error)

  return (
    <Section title={t('settings.profile.title')} description={t('settings.profile.description')}>
      <Form
        onSubmit={() => save.mutate({ data: { name, language } })}
        shakeClass={shake.className}
        error={formErrorMessage(t, save.error)}
        saving={save.isPending}
        saved={saved.saved}
      >
        <TextInput
          label={t('settings.profile.name')}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          error={fieldErrors.name}
        />
        {/* Not a field: it can't be changed, so it shouldn't look like one. */}
        <Stack gap={2}>
          <Text fz="sm" fw={500}>
            {t('settings.profile.email')}
          </Text>
          <Text>{user.email}</Text>
          <Text fz="xs" c="dimmed">
            {t('settings.profile.emailNote')}
          </Text>
        </Stack>
        <Stack gap={4}>
          <Text component="span" id="settings-language" fz="sm" fw={500}>
            {t('common.language')}
          </Text>
          <SegmentedControl
            aria-labelledby="settings-language"
            value={language}
            onChange={setLanguageChoice}
            data={languages.map((value) => ({ value, label: t(`common.languages.${value}`) }))}
            style={{ alignSelf: 'flex-start' }}
          />
          {fieldErrors.language && (
            <Text fz="xs" c="var(--mantine-color-error)">
              {fieldErrors.language}
            </Text>
          )}
        </Stack>
      </Form>
    </Section>
  )
}

function PasswordForm() {
  const { t } = useTranslation()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const saved = useSaved()
  const shake = useShake()
  const save = useChangePassword({
    mutation: {
      onSuccess: async () => {
        setCurrentPassword('')
        setNewPassword('')
        await saved.confirm()
      },
      onError: shake.shake,
    },
  })
  const fieldErrors = fieldErrorMessages(t, save.error)

  return (
    <Section title={t('settings.password.title')} description={t('settings.password.description')}>
      <Form
        onSubmit={() => save.mutate({ data: { currentPassword, newPassword } })}
        shakeClass={shake.className}
        error={formErrorMessage(t, save.error)}
        saving={save.isPending}
        saved={saved.saved}
      >
        <PasswordInput
          label={t('settings.password.current')}
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.currentTarget.value)}
          error={fieldErrors.currentPassword}
        />
        <PasswordInput
          label={t('settings.password.new')}
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.currentTarget.value)}
          error={fieldErrors.newPassword}
          description={t('settings.password.rule')}
        />
      </Form>
    </Section>
  )
}
