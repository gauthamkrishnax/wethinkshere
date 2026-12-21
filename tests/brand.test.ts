import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Brand } from '../src/components/Brand'

describe('Brand', () => {
  it('renders the visible wethinkshere wordmark as text', () => {
    const markup = renderToStaticMarkup(createElement(Brand))

    expect(markup).toContain('>wethinkshere</h1>')
    expect(markup).not.toContain('<svg')
  })
})
