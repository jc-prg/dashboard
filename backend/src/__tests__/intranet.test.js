'use strict'

const { isIntranet } = require('../twoFactor')

afterEach(() => { delete process.env.INTRANET_CIDR })

describe('isIntranet', () => {
  it('loopback is always trusted, nothing else without INTRANET_CIDR', () => {
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(isIntranet)).toEqual([true, true, true])
    expect(['192.168.1.5', 'fd00::1', '2a02:2455::1'].map(isIntranet)).toEqual([false, false, false])
  })

  it('IPv4 range, also for IPv4-mapped addresses', () => {
    process.env.INTRANET_CIDR = '192.168.1.0/24'
    expect(['192.168.1.5', '::ffff:192.168.1.5', '::FFFF:192.168.1.5'].map(isIntranet)).toEqual([true, true, true])
    expect(['192.168.2.5', '2a02:2455::1', '::2'].map(isIntranet)).toEqual([false, false, false])
  })

  it('several ranges, IPv4 and IPv6, any notation', () => {
    process.env.INTRANET_CIDR = '192.168.1.0/24, fd00::/8, 2a02:2455:1864:5d00::/56'
    expect(isIntranet('fd12:3456::7')).toBe(true)
    expect(isIntranet('2A02:2455:1864:5D42:0:0:0:1')).toBe(true)
    expect(isIntranet('fe80::1%eth0')).toBe(false)
    expect(isIntranet('2a02:2455:1864:5e00::1')).toBe(false)
  })

  it('invalid entries are ignored and never widen the range', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.INTRANET_CIDR = 'garbage, 10.0.0.0/33, 10.0.0.0/8/1, 192.168.1.0/x, 10.1.0.0/16'
    expect(isIntranet('10.1.2.3')).toBe(true)
    expect(['10.2.0.1', '192.168.1.5', '2'].map(isIntranet)).toEqual([false, false, false])
    expect(console.warn).toHaveBeenCalledTimes(4)
    console.warn.mockRestore()
  })

  it('a single address without prefix is a /32 or /128', () => {
    process.env.INTRANET_CIDR = '192.168.1.41, 2a02:2455::41'
    expect(['192.168.1.41', '2a02:2455::41'].map(isIntranet)).toEqual([true, true])
    expect(['192.168.1.42', '2a02:2455::42', '', null, 'x'].map(isIntranet)).toEqual([false, false, false, false, false])
  })
})
