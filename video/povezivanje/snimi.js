// Clip "Povezivanje prodavnice": the connected WooCommerce shop, what is linked, and the shop's orders taking stock off.
// The approval in WooCommerce itself (wc-auth) isn't recorded: it needs https and a click in the shop's wp-admin.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { seed } from '../seed-demo.js'
import { PHONE, startRecording } from '../lib/record.js'
import { printResult, renderVertical, scenesFromMarks } from '../lib/render.js'

const dir = dirname(fileURLToPath(import.meta.url))
seed('full')

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/channels', viewport: PHONE })
const { page } = clip

clip.mark('Prodavnica')
await clip.caption('Povežeš WooCommerce prodavnicu,\nbez kopiranja ključeva.')
await clip.pause(2600)

clip.mark('Šta je povezano')
await page.evaluate(() => scrollBy({ top: 220, behavior: 'smooth' }))
await clip.caption('Vidiš šta je povezano\ni da ništa ne čeka slanje.')
await clip.pause(2800)

clip.mark('Porudžbine sa sajta')
await clip.click(page.getByRole('link', { name: 'Porudžbine', exact: true }).last(), { after: 600 })
await page.getByText('#1146').first().waitFor()
await clip.caption('Porudžbine sa sajta skidaju stanje,\na novo stanje ide u prodavnicu.')
await clip.pause(3000)

const timeline = await clip.stop()
const scenes = await scenesFromMarks(timeline)
printResult(
  await renderVertical({
    dir,
    name: 'povezivanje',
    timeline,
    scenes,
    phone: true,
    frame: { title: ['Imaš WooCommerce', 'prodavnicu?'], message: ['Poveži je i vodi stanje', 'na jednom mestu.'] },
  }),
)
