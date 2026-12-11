import { describe, expect, it } from 'vitest'
import { parseHash, sessionHref, trendHref } from './route.ts'

describe('parseHash', () => {
  it('defaults to overview', () => {
    expect(parseHash('').name).toBe('overview')
    expect(parseHash('#').name).toBe('overview')
    expect(parseHash('#/').name).toBe('overview')
    expect(parseHash('#/unknown/thing').name).toBe('overview')
  })
  it('never resolves a name inherited from Object.prototype (ui-02)', () => {
    for (const h of ['#/constructor', '#/__proto__', '#/toString', '#/hasOwnProperty', '#/valueOf', '#/nope']) {
      const r = parseHash(h)
      expect(typeof r.name).toBe('string')
      expect(r.name).toBe('overview')
      expect(r.notFound).toBe(h.slice(1))
    }
    expect(parseHash('#/timeline').notFound).toBeUndefined()
    expect(parseHash('#/').notFound).toBeUndefined()
  })
  it('maps the simple pages', () => {
    expect(parseHash('#/timeline').name).toBe('timeline')
    expect(parseHash('#/trends').name).toBe('trends')
    expect(parseHash('#/flow').name).toBe('flow')
    expect(parseHash('#/hydration').name).toBe('hydration')
    expect(parseHash('#/stool').name).toBe('stool')
    expect(parseHash('#/metrics').name).toBe('glossary')
  })
  it('parses a session id, decoding it', () => {
    expect(parseHash('#/session/demo-001')).toMatchObject({ name: 'session', id: 'demo-001' })
    expect(parseHash(sessionHref('a/b c'))).toMatchObject({ name: 'session', id: 'a/b c' })
  })
  it('sends a session route without an id to the overview', () => {
    expect(parseHash('#/session').name).toBe('overview')
    expect(parseHash('#/session/').name).toBe('overview')
  })
  it('reads the query string and survives malformed escapes', () => {
    expect(parseHash(trendHref('urine.day.volume')).query).toEqual({ m: 'urine.day.volume' })
    expect(parseHash('#/trends?m=%E0%A4%A').query).toEqual({})
  })
})
