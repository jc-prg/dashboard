import { useState } from 'react'

export default function LoginForm({ onLogin }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!password) return
    setLoading(true)
    setError('')
    const token = btoa(`user:${password}`)
    try {
      const res = await fetch('api/auth/check', {
        headers: { Authorization: `Basic ${token}` },
      })
      if (res.ok) {
        onLogin(token)
      } else if (res.status === 429) {
        setError('Too many failed attempts — please try again later')
      } else {
        setError('Invalid password')
      }
    } catch {
      setError('Connection error — is the backend running?')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div id="login-page" className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-8 w-full max-w-sm">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white mb-6 text-center">
          jc://dashboard/
        </h1>

        <form id="login-form" onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-password-input" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Password
            </label>
            <input
              id="login-password-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              required
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}

          <button
            id="login-submit-btn"
            type="submit"
            disabled={loading}
            className="w-full bg-blue-600 text-white rounded px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}
