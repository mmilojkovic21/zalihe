// Clip "Zaposleni i uloge": everyone gets a role, purchase prices only for those allowed, no wp-admin.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { seed } from '../seed-demo.js'
import { PHONE, startRecording } from '../lib/record.js'
import { printResult, renderVertical, scenesFromMarks } from '../lib/render.js'

const dir = dirname(fileURLToPath(import.meta.url))
seed('full')

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/settings/users', viewport: PHONE })
const { page } = clip

clip.mark('Korisnici')
await clip.caption('Zaposleni rade u Lagerku,\nbez ulaska u wp-admin.')
await clip.pause(2400)

clip.mark('Poziv')
await clip.type(page.getByLabel('Pozovi novog korisnika'), 'magacin@nit.rs', { after: 400 })
await clip.caption('Pozoveš ih emailom\ni biraš ulogu.')
await clip.pause(2200)

clip.mark('Nabavne cene')
await clip.hover(page.getByText('Zaposleni vide nabavne cene'))
await clip.caption('Nabavne cene\nvidi samo ko sme.')
await clip.pause(3000)

const timeline = await clip.stop()
const scenes = await scenesFromMarks(timeline)
printResult(
  await renderVertical({
    dir,
    name: 'uloge',
    timeline,
    scenes,
    phone: true,
    frame: { title: ['Imaš zaposlene', 'u magacinu?'], message: ['Svako dobija svoju ulogu.', 'Ti vidiš sve.'] },
  }),
)
