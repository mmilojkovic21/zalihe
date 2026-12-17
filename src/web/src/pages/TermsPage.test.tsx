import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { mockApi, renderRoutes } from '../test/render'
import { legal } from './legal'
import { TermsPage } from './TermsPage'

const routes = [{ path: '/terms', element: <TermsPage /> }]

describe('TermsPage', () => {
  it('Render_NotSignedIn_ShowsTheTermsWithBetaExportAndDeletion', async () => {
    // Arrange
    mockApi({ 'GET /api/auth/me': { status: 204 } })

    // Act
    await renderRoutes(routes, '/terms')

    // Assert
    expect(await screen.findByRole('heading', { name: 'Uslovi korišćenja' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Beta, bez garancije' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Podaci pripadaju firmi' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Izvoz podataka' })).toBeInTheDocument()
    expect(screen.getByText(/u roku od 30 dana/)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`${legal.controller}, ${legal.place}`))).toBeInTheDocument()
    expect(screen.getByText(/^Poslednja izmena: .*2026/)).toBeInTheDocument()
  })

  it('Render_InEnglish_ShowsTheEnglishTerms', async () => {
    // Arrange
    mockApi({ 'GET /api/auth/me': { status: 204 } })

    // Act
    await renderRoutes(routes, '/terms', 'en')

    // Assert
    expect(await screen.findByRole('heading', { name: 'Terms of use' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Deleting your account and data' })).toBeInTheDocument()
    expect(screen.getAllByText(/kontakt@lagerko\.com/).length).toBeGreaterThan(0)
  })
})
