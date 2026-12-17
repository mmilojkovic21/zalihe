import { LegalPage } from './LegalPage'

const sections = ['controller', 'data', 'notStored', 'purposes', 'platform', 'processors', 'retention', 'cookies', 'security', 'rights'] as const

/** The privacy policy: public, signed in or not, so it can be read before registering. */
export function PrivacyPage() {
  return <LegalPage page="privacy" sections={sections} />
}
