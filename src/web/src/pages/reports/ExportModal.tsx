import { Button, Divider, Modal, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fieldErrorMessages, formErrorMessage } from '../../api/errors'
import { getExportItemsUrl, getExportMovementsUrl } from '../../api/generated/exports/exports'
import { downloadFile } from '../../lib/download'
import { todayIso } from '../../lib/format'

/** The first day of the current month, as "2026-12-01". */
function startOfMonthIso(now = new Date()): string {
  return `${todayIso(now).slice(0, 8)}01`
}

/**
 * Downloads the company's data as CSV files for Excel: every item with its stock, and the stock
 * movements of a chosen period (this month by default).
 */
export function ExportModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [from, setFrom] = useState(startOfMonthIso)
  const [to, setTo] = useState(todayIso)
  const items = useMutation({ mutationFn: () => downloadFile(getExportItemsUrl()) })
  const movements = useMutation({ mutationFn: () => downloadFile(getExportMovementsUrl({ from, to })) })

  // Checked here too, so the button can't send a period the server would refuse.
  const fromError = from ? null : t('errors.validation.required')
  const toError = !to ? t('errors.validation.required') : from && to < from ? t('errors.export.range_invalid') : null
  const serverErrors = fieldErrorMessages(t, movements.error)

  function close() {
    items.reset()
    movements.reset()
    onClose()
  }

  return (
    <Modal opened={opened} onClose={close} title={t('reports.export.title')}>
      <Stack gap="lg">
        <Text fz="sm" c="var(--z-text-2)">
          {t('reports.export.intro')}
        </Text>

        <Stack gap="xs" component="section" aria-labelledby="export-items">
          <Title order={3} id="export-items" fz="md">
            {t('reports.export.items.title')}
          </Title>
          <Text fz="sm" c="dimmed">
            {t('reports.export.items.body')}
          </Text>
          {items.error && (
            <Text role="alert" c="var(--mantine-color-error)" fz="sm">
              {formErrorMessage(t, items.error)}
            </Text>
          )}
          <Button variant="default" loading={items.isPending} onClick={() => items.mutate()} style={{ alignSelf: 'flex-start' }}>
            {t('reports.export.items.submit')}
          </Button>
        </Stack>

        <Divider color="var(--z-line)" />

        <Stack gap="xs" component="section" aria-labelledby="export-movements">
          <Title order={3} id="export-movements" fz="md">
            {t('reports.export.movements.title')}
          </Title>
          <Text fz="sm" c="dimmed">
            {t('reports.export.movements.body')}
          </Text>
          <SimpleGrid cols={2} spacing="sm">
            <TextInput
              type="date"
              label={t('reports.export.movements.from')}
              value={from}
              max={to || undefined}
              onChange={(e) => {
                setFrom(e.currentTarget.value)
                movements.reset()
              }}
              error={fromError ?? serverErrors.from}
            />
            <TextInput
              type="date"
              label={t('reports.export.movements.to')}
              value={to}
              min={from || undefined}
              onChange={(e) => {
                setTo(e.currentTarget.value)
                movements.reset()
              }}
              error={toError ?? serverErrors.to}
            />
          </SimpleGrid>
          {movements.error && formErrorMessage(t, movements.error) && (
            <Text role="alert" c="var(--mantine-color-error)" fz="sm">
              {formErrorMessage(t, movements.error)}
            </Text>
          )}
          <Button
            variant="default"
            loading={movements.isPending}
            disabled={fromError !== null || toError !== null}
            onClick={() => movements.mutate()}
            style={{ alignSelf: 'flex-start' }}
          >
            {t('reports.export.movements.submit')}
          </Button>
        </Stack>
      </Stack>
    </Modal>
  )
}
