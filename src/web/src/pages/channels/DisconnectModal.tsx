import { Button, Group, Modal, Stack, Text } from '@mantine/core'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formErrorMessage } from '../../api/errors'
import { getListChannelsQueryKey, useDisconnectChannel } from '../../api/generated/channels/channels'
import type { SalesChannelDto } from '../../api/generated/model'

/**
 * Asks before cutting the shop's connection and says what goes and what stays. `onDisconnected` gets
 * whether the shop's webhooks were deleted; when it couldn't be reached they may still be there.
 */
export function DisconnectModal({
  channel,
  opened,
  onClose,
  onDisconnected,
}: {
  channel: SalesChannelDto
  opened: boolean
  onClose: () => void
  onDisconnected: (webhooksRemoved: boolean) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const disconnect = useDisconnectChannel({
    mutation: {
      onSuccess: (result) => {
        queryClient.setQueryData<SalesChannelDto[]>(getListChannelsQueryKey(), (list) =>
          list?.map((c) => (c.id === result.channel.id ? result.channel : c)),
        )
        onDisconnected(result.webhooksRemoved)
        close()
      },
    },
  })

  function close() {
    disconnect.reset()
    onClose()
  }

  const host = new URL(channel.baseUrl).host
  const error = formErrorMessage(t, disconnect.error)

  return (
    <Modal opened={opened} onClose={close} title={t('channels.disconnect.title')}>
      <Stack gap="md">
        <Text fw={500}>{host}</Text>
        <Text fz="sm">{t('channels.disconnect.body')}</Text>
        <Text fz="sm" c="var(--z-text-2)">
          {t('channels.disconnect.kept')}
        </Text>
        <Text fz="sm" c="dimmed">
          {t('channels.disconnect.keyNote')}
        </Text>
        {error && (
          <Text role="alert" c="var(--mantine-color-error)" fz="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end" gap="sm" className="z-modal-actions">
          <Button variant="default" className="z-modal-cancel" onClick={close}>
            {t('common.cancel')}
          </Button>
          {/* Secondary button with the "out" status color as text: readable in both themes, and nothing shouts (DESIGN.md). */}
          <Button
            variant="default"
            c="var(--z-status-out)"
            loading={disconnect.isPending}
            onClick={() => disconnect.mutate({ id: channel.id })}
          >
            {t('channels.disconnect.submit')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}
