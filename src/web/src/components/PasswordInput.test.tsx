import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderPage } from '../test/render'
import { PasswordInput } from './PasswordInput'

describe('PasswordInput', () => {
  it('Render_InSerbian_ToggleHasSerbianName', async () => {
    // Act
    await renderPage(<PasswordInput label="Lozinka" />)

    // Assert
    expect(screen.getByRole('button', { name: 'Prikaži lozinku' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Toggle password visibility' })).not.toBeInTheDocument()
  })

  it('Click_Toggle_ShowsPasswordAndMarksButtonPressed', async () => {
    // Arrange
    await renderPage(<PasswordInput label="Lozinka" />)
    const toggle = screen.getByRole('button', { name: 'Prikaži lozinku' })

    // Act
    await userEvent.click(toggle)

    // Assert
    expect(screen.getByLabelText('Lozinka')).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
  })

  it('Render_WithToggleLabel_UsesIt', async () => {
    // Act
    await renderPage(<PasswordInput label="Consumer secret" toggleLabel="Prikaži tajni ključ" />)

    // Assert
    expect(screen.getByRole('button', { name: 'Prikaži tajni ključ' })).toBeInTheDocument()
  })
})
