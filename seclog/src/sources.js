'use strict'

// State of every input: ok | missing | gone | silent | error (used by the api and the digest)
function sourceStates({ inputs, rulesStore, now = Date.now() }) {
  const absence = (rulesStore.rules?.detect || []).filter(r => r.active && r.type === 'absence').flatMap(r => r.sources)
  return inputs.sources().map(s => {
    const max = absence.find(a => a.app === s.app)?.maxSilenceMs || null
    const silence = s.last_line_at ? now - Date.parse(s.last_line_at) : null
    let state = 'ok'
    if (!s.present && !s.last_line_at) state = 'missing'
    else if (!s.present) state = 'gone'
    else if (max && (silence === null || silence > max)) state = 'silent'
    else if (s.error) state = 'error'
    return { ...s, max_silence_s: max ? max / 1000 : null, silence_s: silence === null ? null : Math.round(silence / 1000), state }
  })
}

const isProblem = s => s.state === 'silent' || s.state === 'error' || s.state === 'gone'

module.exports = { sourceStates, isProblem }
