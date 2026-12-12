import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CategoryFilter from '../components/CategoryFilter'

const categories = ['all', 'project', 'server', 'tool', 'workplace']

describe('CategoryFilter phone menu', () => {
  it('shows the selected category and offers the others in a menu', async () => {
    const onChange = vi.fn()
    render(<CategoryFilter categories={categories} active="server" onChange={onChange} />)
    const trigger = screen.getByRole('button', { name: /Server/, expanded: false })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await userEvent.click(trigger)
    const menu = screen.getByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['all', 'Project', 'Tool', 'Workplace'])
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Workplace' }))
    expect(onChange).toHaveBeenCalledWith('workplace')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})
