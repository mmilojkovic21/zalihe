// Clip "Upozorenja za minimum": what is running out, in one click, and the daily email with the list.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { seed } from '../seed-demo.js'
import { PHONE, startRecording } from '../lib/record.js'
import { printResult, renderVertical, scenesFromMarks } from '../lib/render.js'

const dir = dirname(fileURLToPath(import.meta.url))
seed('full')

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/items', viewport: PHONE })
const { page } = clip

clip.mark('Artikli')
await clip.caption('Šta je pri kraju,\na treba da se naruči?')
await clip.pause(2000)

clip.mark('Ispod minimuma')
await clip.click(page.getByRole('button', { name: /Ispod minimuma/ }).first(), { after: 600 })
await clip.caption('Jedan klik i vidiš\nšta je ispod minimuma.')
await clip.pause(2400)

clip.mark('Artikal')
await clip.click(page.getByRole('link', { name: /Duks sa kapuljačom, plavi – M/ }).first(), { after: 500 })
await page.getByRole('heading', { name: 'Istorija' }).waitFor()
await clip.pause(600)
// The stock and the minimum come up to the middle, above the caption.
await page.evaluate(() => scrollBy({ top: 250, behavior: 'smooth' }))
await clip.pause(500)
await clip.caption('Minimum biraš za svaki artikal,\na svako jutro stiže email sa spiskom.')
await clip.pause(3000)

const timeline = await clip.stop()
const scenes = await scenesFromMarks(timeline)
printResult(
  await renderVertical({
    dir,
    name: 'minimum',
    timeline,
    scenes,
    phone: true,
    frame: { title: ['Šta treba', 'da naručiš?'], message: ['Lagerko ti kaže', 'šta je pri kraju.'] },
  }),
)
