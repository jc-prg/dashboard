import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WarningList } from '../components/WarningBadge'
import { SecuritySourcesField } from '../components/ItemFormModal'

afterEach(() => vi.restoreAllMocks())

describe('security warnings on items', () => {
  it('a security warning links to its alert, storage warnings stay plain text', () => {
    render(<WarningList warnings={[
      { type: 'storage', mount: '/', message: 'Low storage on /' },
      { type: 'security', alert_id: 7, severity: 'high', message: 'Security alert (HIGH): Verdächtiger Login' },
      { type: 'security', alert_id: 8, severity: 'medium', message: 'Security alert (MEDIUM): Scan' },
    ]} />)
    expect(screen.getByRole('link', { name: 'Security alert (HIGH): Verdächtiger Login' })).toHaveAttribute('href', '#security/alert/7')
    expect(screen.getByRole('link', { name: /Scan/ })).toHaveAttribute('href', '#security/alert/8')
    expect(screen.getByText('Low storage on /').tagName).toBe('SPAN')
  })
})

describe('SecuritySourcesField', () => {
  function Harness() {
    const [value, setValue] = useState('todo')
    return <SecuritySourcesField token="t" value={value} onChange={setValue} inputClassName="" />
  }

  it('suggests known apps and domains from seclog, a click appends one', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ available: true, apps: ['nextcloud-home', 'todo'], vhosts: ['todo.example.com'] }) }))
    render(<Harness />)
    expect(global.fetch).toHaveBeenCalledWith('api/security/source-names', expect.anything())
    await userEvent.click(await screen.findByRole('button', { name: '+ todo.example.com' }))
    expect(screen.getByRole('textbox', { name: 'Security log sources' })).toHaveValue('todo, todo.example.com')
    expect(screen.queryByRole('button', { name: '+ todo' })).toBeNull()
    expect(screen.getByRole('button', { name: '+ nextcloud-home' })).toBeInTheDocument()
  })

  it('works without suggestions when seclog is not available', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ available: false }) }))
    render(<Harness />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Security log sources' }), ', host')
    expect(screen.getByRole('textbox', { name: 'Security log sources' })).toHaveValue('todo, host')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
