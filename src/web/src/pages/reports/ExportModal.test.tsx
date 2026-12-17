import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileName } from '../../lib/download'
import { mockApi, renderPage } from '../../test/render'
import { ExportModal } from './ExportModal'

const csv = { status: 200, body: 'Šifra;Naziv' }

describe('ExportModal', () => {
  let saved: string[]

  beforeEach(() => {
    saved = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download)
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('Items_Click_DownloadsFile', async () => {
    // Arrange
    const fetchMock = mockApi({ 'GET /api/exports/items': csv })
    await renderPage(<ExportModal opened onClose={() => {}} />)

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Preuzmi artikle' }))

    // Assert
    await waitFor(() => expect(saved).toEqual(['lagerko.csv']))
    expect(fetchMock).toHaveBeenCalledWith('/api/exports/items', expect.objectContaining({ credentials: 'same-origin' }))
  })

  it('Movements_DefaultPeriod_IsThisMonthAndSentToServer', async () => {
    // Arrange
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 17, 10, 0) })
    const fetchMock = mockApi({ 'GET /api/exports/movements': csv })
    await renderPage(<ExportModal opened onClose={() => {}} />)

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Preuzmi kretanja' }))

    // Assert
    expect(screen.getByLabelText('Od')).toHaveValue('2026-12-01')
    expect(screen.getByLabelText('Do')).toHaveValue('2026-12-17')
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/exports/movements?from=2026-12-01&to=2026-12-17',
      expect.anything(),
    )
  })

  it('Movements_EndBeforeStart_ShowsErrorAndBlocksDownload', async () => {
    // Arrange
    const fetchMock = mockApi({})
    await renderPage(<ExportModal opened onClose={() => {}} />)

    // Act
    fireEvent.change(await screen.findByLabelText('Od'), { target: { value: '2026-12-10' } })
    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-12-09' } })

    // Assert
    expect(screen.getByText('Kraj perioda je pre početka.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preuzmi kretanja' })).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/exports'), expect.anything())
  })

  it('Items_ServerRefuses_ShowsTranslatedError', async () => {
    // Arrange
    mockApi({ 'GET /api/exports/items': { status: 403, body: { status: 403, code: 'auth.forbidden' } } })
    await renderPage(<ExportModal opened onClose={() => {}} />)

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Preuzmi artikle' }))

    // Assert
    expect(await screen.findByRole('alert')).toHaveTextContent('Nemaš pristup ovom delu aplikacije.')
    expect(saved).toEqual([])
  })
})

describe('fileName', () => {
  it.each([
    ["attachment; filename=lagerko-artikli-2026-12-17.csv; filename*=UTF-8''lagerko-artikli-2026-12-17.csv", 'lagerko-artikli-2026-12-17.csv'],
    ['attachment; filename="izvoz.csv"', 'izvoz.csv'],
    [null, null],
  ])('fileName_%s_ReadsName', (header, expected) => {
    expect(fileName(header)).toBe(expected)
  })
})
