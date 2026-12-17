import { LegalPage } from './LegalPage'

const sections = ['provider', 'beta', 'price', 'data', 'export', 'deletion', 'use', 'changes'] as const

/** The terms of use: public, signed in or not, so they can be read before registering. */
export function TermsPage() {
  return <LegalPage page="terms" sections={sections} />
}
