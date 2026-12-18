// Clip "Uvoz iz CSV-a" on a phone: the same import as csv-uvoz, in the app's mobile layout.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seed } from '../seed-demo.js'
import { MOBILE, startRecording } from '../lib/record.js'
import { printResult, renderVertical, scenesFromMarks } from '../lib/render.js'

const dir = dirname(fileURLToPath(import.meta.url))
// The same 15 items as the desktop clip.
const CSV = join(dir, '../csv-uvoz/demo-artikli.csv')
seed('base')

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/items', viewport: MOBILE })
const { page } = clip

/** Eases the page until `locator`'s center is `y` px from the top, clear of the caption and the bottom navigation. */
const bringTo = async (locator, y, duration) => {
  const box = await locator.first().boundingBox()
  const scrolled = await page.evaluate(() => scrollY)
  await clip.scrollTo(scrolled + box.y + box.height / 2 - y, duration)
}

clip.mark('Artikli')
await clip.caption('Već imaš artikle u tabeli?\nNe kucaš ih ponovo.')
await clip.pause(650)
await clip.click(page.getByRole('link', { name: 'Uvezi CSV' }).or(page.getByRole('button', { name: 'Uvezi CSV' })), { after: 500 })

clip.mark('Izbor fajla')
// The phone's own file picker isn't recorded: the tap opens it and the file arrives at once (NAPOMENE.md).
const chooser = page.waitForEvent('filechooser', { timeout: 10_000 })
await clip.click(page.getByRole('button', { name: 'CSV fajl' }), { after: 0 })
await (await chooser).setFiles(CSV)
const check = page.getByRole('button', { name: /Proveri/ })
await check.waitFor()

clip.mark('Kolone')
// The recognized columns are at the top of a long form; the check button is below the file's preview.
// The buttons are the page's last row and can't be scrolled above the caption, so the caption goes.
await clip.caption('')
await clip.pause(1100)

clip.mark('Provera')
await bringTo(check, 340, 1600)
await clip.pause(200)
await clip.click(check, { after: 300 })
const confirm = page.getByRole('button', { name: 'Uvezi 15 artikala' })
await confirm.waitFor()
await bringTo(confirm, 340, 500)
await clip.pause(600)

clip.mark('Potvrda')
await clip.click(confirm, { after: 300 })
const toItems = page.getByRole('link', { name: 'Idi na artikle' })
await toItems.waitFor()
await clip.caption('Uvezeno: 15 artikala\nsa stanjem i minimumom.')
await clip.pause(500)
await clip.click(toItems, { after: 200 })

clip.mark('Novi artikli')
await page.getByText('57', { exact: true }).first().waitFor()
await clip.pause(350)
// New items sort among the old ones: the first of them, Haljina letnja – M, is a few rows down.
const firstNew = page.getByText('Haljina letnja, teget – M')
await firstNew.waitFor()
// The finger leaves the list, to the empty part of the header, so it covers no row.
await clip.moveTo(250, 28)
await bringTo(firstNew, 110, 1000)
await clip.pause(950)

const timeline = await clip.stop()
const fast = { speed: 1.5 }
const scenes = await scenesFromMarks(timeline, { 'Izbor fajla': fast, Provera: { speed: 2 } })
printResult(
  await renderVertical({
    dir,
    name: 'csv-uvoz-mobilni',
    timeline,
    scenes,
    phone: true,
    frame: { title: ['Imaš lager', 'u Excelu?'], message: ['Uvezi ga za minut,', 'i kreni od prvog dana.'] },
  }),
)
