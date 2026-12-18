// Clip "Izvoz u Excel": items with stock, or stock movements for a period, as a CSV that opens in Excel.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { seed } from '../seed-demo.js'
import { PHONE, startRecording } from '../lib/record.js'
import { printResult, renderVertical, scenesFromMarks } from '../lib/render.js'

const dir = dirname(fileURLToPath(import.meta.url))
seed('full')

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/reports', viewport: PHONE })
const { page } = clip

clip.mark('Izveštaji')
await clip.caption('Treba ti tabela za\nknjigovođu ili dobavljača?')
await clip.pause(2000)

clip.mark('Izvoz')
await clip.click(page.getByRole('button', { name: 'Izvezi u Excel' }), { after: 700 })
await page.getByRole('dialog').waitFor()
await clip.caption('Artikli sa stanjem ili kretanja,\nu fajlu koji se otvara u Excelu.')
await clip.pause(3000)

clip.mark('Preuzimanje')
await clip.hover(page.getByRole('dialog').getByRole('button', { name: 'Preuzmi artikle' }))
await clip.caption('Podaci su tvoji.\nNosiš ih kad god hoćeš.')
await clip.pause(2800)

const timeline = await clip.stop()
const scenes = await scenesFromMarks(timeline)
printResult(
  await renderVertical({
    dir,
    name: 'izvoz',
    timeline,
    scenes,
    phone: true,
    frame: { title: ['Ne odustaješ', 'od Excela?'], message: ['Izvezi lager jednim klikom,', 'kad god ti treba.'] },
  }),
)
