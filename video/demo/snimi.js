// "Kako radi" (16:9, about 2 min): the whole day of a shop in one recording, for the landing page.
// Chapters and a transcript (from the captions) are written beside the video, for the player's chapter
// bar, its chapter list and the transcript that follows the video.
//
//   PW_CHANNEL=msedge node video/demo/snimi.js
//
// Needs the shop's key in video/.tmp/wc-setup.txt (see lib/shop.js) and the API, Vite and Docker running.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHANNEL, MAIN_SKU, seed } from '../seed-demo.js'
import { DEMO, startRecording } from '../lib/record.js'
import { printResult, renderWide, scenesFromMarks } from '../lib/render.js'
import { connectShop, placeOrder, productUrl, setShopStock, shopStock } from '../lib/shop.js'

const dir = dirname(fileURLToPath(import.meta.url))
const ITEM = 'Majica Basic, bela – M'
// Captions sit in the middle of the content, beside the navigation (232 px).
const CAPTION_X = 232 + (DEMO.width - 232) / 2
const SHOP_X = DEMO.width / 2

seed('base')
setShopStock(MAIN_SKU, 8)
const shopPage = productUrl(MAIN_SKU)

const clip = await startRecording({ dir: join(dir, 'raw'), path: '/', viewport: DEMO })
const { page } = clip
await connectShop(page, CHANNEL)
const say = (text, x = CAPTION_X) => clip.caption(text, x)
const nav = (name) => page.getByRole('navigation').getByRole('link', { name, exact: true }).first()
const modal = page.getByRole('dialog')
/** Waits off camera (the scene is cut), e.g. for the shop to get the new stock. */
// A failed step leaves a screenshot, so the scenario can be fixed without watching the recording.
process.on('uncaughtException', async (error) => {
  console.error(error)
  await page.screenshot({ path: join(dir, 'greska.png') }).catch(() => {})
  process.exit(1)
})
/** A new chapter starts without the last chapter's caption. */
const chapter = async (name) => {
  clip.mark(name)
  await clip.caption('')
}
/** Opens a page off camera, so a scene never starts on a blank page that is still loading. */
const open = async (to) => {
  clip.mark('-učitavanje')
  // The marks run up to a second ahead of the recording at this size: the old page stays still meanwhile.
  await clip.pause(1200)
  await clip.caption('')
  await (to.startsWith('http') ? page.goto(to, { waitUntil: 'networkidle' }) : clip.goto(to))
  await page.evaluate(() => document.fonts.ready)
  await clip.pause(400)
}
const offCamera = async (until, seconds = 90) => {
  clip.mark('-čekanje')
  for (let i = 0; i < seconds && !(await until()); i++) await clip.pause(1000)
}

clip.mark('Početna')
await say('Lagerko vodi stanje robe za sajt, Instagram, telefon i lokal.')
await clip.moveTo(760, 300)
await clip.pause(3200)

await chapter('Uvoz iz Excela')
await clip.click(nav('Artikli'), { after: 500 })
await say('Već imaš artikle u Excelu? Ne kucaš ih ponovo.')
await clip.click(page.getByRole('link', { name: 'Uvezi CSV' }).or(page.getByRole('button', { name: 'Uvezi CSV' })), { after: 500 })
await page.locator('input[type=file]').setInputFiles(join(dir, '..', 'csv-uvoz', 'demo-artikli.csv'))
await page.getByRole('button', { name: /Proveri/ }).waitFor()
await clip.pause(500)
await say('Lagerko prepozna kolone: šifru, naziv, stanje i minimum.')
await clip.click(page.getByRole('button', { name: /Proveri/ }), { after: 400 })
await page.getByRole('button', { name: 'Uvezi 15 artikala' }).waitFor()
await clip.pause(1600)
await clip.click(page.getByRole('button', { name: 'Uvezi 15 artikala' }), { after: 300 })
await page.getByRole('link', { name: 'Idi na artikle' }).waitFor()
await say('Uvezeno: 15 artikala sa stanjem i minimumom.')
await clip.pause(1800)

await chapter('Povezivanje prodavnice')
await clip.click(nav('Kanali prodaje'), { after: 600 })
await say('WooCommerce prodavnicu povežeš jednim klikom, bez kopiranja ključeva.')
await clip.pause(2400)
await say('Proizvodi se povežu po šifri, a stanje se šalje na sajt.')
await clip.moveTo(900, 420)
await clip.pause(2600)

await open(shopPage)
await chapter('Porudžbina sa sajta')
await say('Na sajtu kupac bira veličinu M.', SHOP_X)
const size = page.locator('form.variations_form select').first()
await clip.hover(size)
await clip.pause(800)
await size.selectOption({ label: 'M' })
await clip.pause(1200)
await clip.hover(page.locator('.stock').first())
await say('Na stanju je 8 majica. Kupac naruči dve.', SHOP_X)
await clip.pause(2400)
await offCamera(async () => (placeOrder(MAIN_SKU, 2), true), 1)

await open('/orders')
clip.mark('Porudžbina sa sajta · u Lagerku')
await say('Porudžbina sa sajta stiže sama i skida stanje: sada je 6.')
await clip.hover(page.getByText(ITEM.replace('–', '-')).or(page.getByText(ITEM)).first())
await clip.pause(3200)

clip.mark('Ručna porudžbina')
await say('Neko kupi 4 majice preko Instagrama? Upišeš ručnu porudžbinu.')
await clip.click(page.getByRole('button', { name: 'Nova porudžbina' }), { after: 500 })
await clip.type(modal.getByPlaceholder('Naziv, šifra ili barkod'), 'BELA-M', { after: 400 })
await clip.click(page.getByRole('option', { name: new RegExp(ITEM) }), { after: 400 })
const increase = modal.getByRole('button', { name: 'Povećaj za 1' })
for (let count = 0; count < 3; count++) await clip.click(increase, { after: 160 })
await clip.type(modal.getByLabel('Referenca'), 'IG 154', { after: 400 })
await clip.click(modal.getByRole('button', { name: 'Sačuvaj porudžbinu' }), { after: 200 })
await modal.waitFor({ state: 'hidden' })
await page.getByText('R-0002').first().waitFor()
await say('Upisano. Ostale su 2 majice, a sajt dobija novo stanje.')
await clip.pause(2600)
await offCamera(async () => shopStock(MAIN_SKU) === 2)

await open(shopPage)
clip.mark('Ručna porudžbina · na sajtu')
await say('Na sajtu je sada 2 na zalihama, bez ulaska u wp-admin.', SHOP_X)
await size.selectOption({ label: 'M' })
await clip.hover(page.locator('.stock').first())
await clip.pause(3000)

await open('/items')
await chapter('Minimum')
await say('Šta je pri kraju? Jedan klik i vidiš šta treba naručiti.')
await clip.click(page.getByRole('button', { name: /Ispod minimuma/ }).first(), { after: 600 })
await clip.hover(page.getByRole('link', { name: `Otvori artikal ${ITEM}` }))
await clip.pause(1800)
await say('Svako jutro stiže i email sa spiskom za naručivanje.')
await clip.pause(2600)

await chapter('Prijem robe')
await clip.click(nav('Prijem robe'), { after: 400 })
await say('Stigne roba? Prijem upišeš jednom, sa fakture.')
await clip.click(page.getByRole('link', { name: 'Novi prijem' }).or(page.getByRole('button', { name: 'Novi prijem' })), { after: 500 })
await clip.type(page.getByLabel('Dobavljač'), 'Tekstil Niš', { after: 250 })
await page.keyboard.press('Escape')
await clip.type(page.getByLabel('Broj fakture ili otpremnice'), '118', { after: 300 })
await clip.type(page.getByPlaceholder('Naziv, šifra ili barkod'), 'BELA-M', { after: 400 })
await clip.click(page.getByRole('option', { name: new RegExp(ITEM) }), { after: 400 })
await clip.replace(page.getByLabel(`Količina za ${ITEM}`), '24', { after: 250 })
await clip.replace(page.getByLabel(`Nabavna cena za ${ITEM}`), '850', { after: 400 })
await clip.caption('')
await clip.click(page.getByRole('button', { name: 'Proknjiži prijem' }), { after: 700 })
await page.getByText('Tekstil Niš').first().waitFor()
await say('Proknjiženo: +24 komada, i sajt opet ima stanje.')
await clip.pause(2600)

await chapter('Izveštaji i Excel')
await page.keyboard.press('Escape')
await clip.click(nav('Izveštaji'), { after: 400 })
await page.getByText('Najprodavaniji u poslednjih 30 dana').waitFor()
await say('Izveštaji: šta se prodaje, a šta stoji na polici.')
await clip.pause(1800)
await clip.click(page.getByRole('button', { name: 'Roba koja stoji', exact: true }), { after: 1800 })
await say('Treba ti tabela za knjigovođu? Izvezeš je u Excel.')
await clip.click(page.getByRole('button', { name: 'Izvezi u Excel' }), { after: 600 })
await clip.hover(modal.getByRole('button', { name: 'Preuzmi artikle' }))
await clip.pause(2400)
await page.keyboard.press('Escape')
await clip.pause(300)

await chapter('Istorija artikla')
await clip.click(nav('Artikli'), { after: 400 })
await clip.type(page.getByPlaceholder('Naziv, šifra ili barkod').first(), 'BELA-M', { after: 500 })
await clip.click(page.getByRole('link', { name: `Otvori artikal ${ITEM}` }), { after: 300 })
const history = page.getByRole('heading', { name: 'Istorija' })
await history.waitFor()
await say('Svaka promena ostaje zapisana: ko, kada i zašto.')
await clip.pause(1200)
await clip.scrollTo((await history.evaluate((element) => element.getBoundingClientRect().top + scrollY)) - 90, 1000)
await clip.pause(3400)

await chapter('Zaposleni i uloge')
await clip.click(nav('Podešavanja'), { after: 400 })
if (!page.url().includes('/settings/users')) await clip.goto('/settings/users')
await say('Zaposleni rade u Lagerku, bez pristupa wp-adminu.')
await clip.type(page.getByLabel('Pozovi novog korisnika'), 'magacin@nit.rs', { after: 600 })
await say('Pozoveš ih emailom, a nabavne cene vidi samo ko sme.')
await clip.hover(page.getByText('Zaposleni vide nabavne cene'))
await clip.pause(3000)

const timeline = await clip.stop()
printResult(
  await renderWide({
    dir,
    name: 'demo',
    timeline,
    scenes: await scenesFromMarks(timeline),
    chapter: (scene) => scene.split(' · ')[0],
    posterAt: 2.5,
    endcardScale: DEMO.scale * (DEMO.width / 1920),
  }),
)
