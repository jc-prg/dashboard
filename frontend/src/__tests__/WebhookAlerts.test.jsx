import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MarkdownReport, { safeUrl } from '../components/security/MarkdownReport'
import AlertHookKeys, { curlExample } from '../components/security/AlertHookKeys'
import AlertDetail from '../components/security/AlertDetail'

afterEach(() => vi.restoreAllMocks())

describe('MarkdownReport', () => {
  it('renders headings, tables and lists', () => {
    const { container } = render(<MarkdownReport text={'# SSH audit\n\n| check | result |\n|---|---|\n| root login | **allowed** |\n\n- one\n- two'} />)
    expect(screen.getByRole('heading', { name: 'SSH audit' })).toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByText('allowed').tagName).toBe('STRONG')
    expect(container.querySelectorAll('li')).toHaveLength(2)
  })

  it('shows no raw HTML, no images and only safe links', () => {
    const { container } = render(<MarkdownReport text={
      '<script>alert(1)</script><b>bold</b>\n\n![tracker](https://evil.example/pixel.png)\n\n[docs](https://example.com) [bad](javascript:alert(1))'} />)
    expect(container.querySelector('script, b, img')).toBeNull()
    expect(screen.getByText('[image: tracker]')).toBeInTheDocument()
    const docs = screen.getByRole('link', { name: 'docs' })
    expect(docs).toHaveAttribute('href', 'https://example.com')
    expect(docs).toHaveAttribute('target', '_blank')
    expect(docs).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull()
    expect(screen.getByText('bad')).toBeInTheDocument()
  })

  it.each([['https://a', 'https://a'], ['mailto:x@y', 'mailto:x@y'], ['#top', '#top'], ['javascript:x', ''], ['data:text/html,x', '']])('safeUrl(%s)', (url, out) => {
    expect(safeUrl(url)).toBe(out)
  })
})

describe('AlertHookKeys', () => {
  function mockApi() {
    let hooks = [{ name: 'tls-check', createdAt: '2026-12-12T12:00:00Z', lastUsedAt: null }]
    global.fetch = vi.fn((url, opts = {}) => {
      const method = opts.method || 'GET'
      let status = 200
      let body
      if (url === 'api/alert-hooks' && method === 'GET') body = { hooks }
      else if (url === 'api/alert-hooks' && method === 'POST') {
        const { name } = JSON.parse(opts.body)
        hooks = [...hooks, { name, createdAt: '2026-12-15T12:00:00Z', lastUsedAt: null }]
        status = 201
        body = { name, key: 'dah_secretkey' }
      } else if (url.startsWith('api/alert-hooks/') && method === 'DELETE') {
        hooks = hooks.filter(h => h.name !== decodeURIComponent(url.split('/').pop()))
        body = {}
      }
      return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) })
    })
  }

  it('lists keys, creates one that is shown once, deletes keys', async () => {
    mockApi()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<AlertHookKeys token="t" />)
    expect(await screen.findByText('tls-check')).toBeInTheDocument()
    expect(screen.getByText(/never used/)).toBeInTheDocument()

    await userEvent.type(screen.getByRole('textbox', { name: 'Key name' }), 'SSH-Audit')
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }))
    expect(await screen.findByText('dah_secretkey')).toBeInTheDocument()
    expect(global.fetch).toHaveBeenCalledWith('api/alert-hooks', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'ssh-audit' }) }))
    expect(await screen.findByRole('button', { name: 'Delete key ssh-audit' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText('dah_secretkey')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Delete key tls-check' }))
    await waitFor(() => expect(screen.queryByText('tls-check')).toBeNull())
  })

  it('only allows valid names', async () => {
    mockApi()
    render(<AlertHookKeys token="t" />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Key name' }), 'a b')
    expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled()
  })

  it('curl example uses the dashboard url and the key header', () => {
    expect(curlExample('dah_x')).toMatch(/api\/hooks\/alerts'[\s\S]*X-API-Key: dah_x/)
  })
})

describe('AlertDetail of a webhook alert', () => {
  it('shows origin, target and the rendered report with copy and download', async () => {
    const alert = {
      id: 9, rule_id: 'ext.ssh-hardening', group_key: 'nas', severity: 'high', status: 'open', title: 'Root login allowed',
      summary: 'Check ssh-hardening: nas', first_ts: '2026-12-15T10:00:00Z', last_ts: '2026-12-15T11:00:00Z', count: 2,
      event_ids: [], origin: 'ssh-audit', report: '## Findings\n\n- PermitRootLogin yes', report_ts: '2026-12-15T11:00:00Z', mail_state: 'sent',
    }
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve({ available: true, alert, events: [], ips: [], users: [], apps: [], rule: { id: alert.rule_id, advice: null } }),
    }))
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    render(<AlertDetail token="t" id={9} onBack={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'Findings' })).toBeInTheDocument()
    expect(screen.getByText('ssh-audit')).toBeInTheDocument()
    expect(screen.getByText('PermitRootLogin yes')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Download .md' }))
    expect(URL.createObjectURL).toHaveBeenCalled()
  })
})
