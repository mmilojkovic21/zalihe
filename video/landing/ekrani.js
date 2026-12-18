// Screenshots for the landing page's "Šta dobijaš" section, in both themes, from the demo shop "Nit":
//   artikal     the item page on a computer, as wide as it is shown on the landing page (1178 px)
//   porudzbina  a manual order on the phone, as wide as a card (378 px)
// Each one is taken at 1x and at 2x, both rendered by the browser: a 2x image scaled down on a 1x screen blurs
// small text. On a computer the landing page shows them pixel for pixel, without scaling.
// Writes PNGs to video/landing/ekrani/; video/landing/webp.sh turns them into landing/assets/images/*.webp.
//
//   node video/landing/ekrani.js            seeds the demo shop (stage "full") first
//   node video/landing/ekrani.js --no-seed  keeps the demo shop as it is
//   node video/landing/ekrani.js --full     whole pages instead of the crops, to choose a crop
//   PW_CHANNEL=msedge node ...              with the installed Edge, when Playwright's Chromium isn't downloaded
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { DEMO_LOGIN, seed } from '../seed-demo.js'
import { APP_URL } from '../lib/record.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'ekrani')
mkdirSync(dir, { recursive: true })
const ITEM = 'Majica Basic, bela – M'
const FULL = process.argv.includes('--full')
if (!process.argv.includes('--no-seed')) seed('full')

// The date field is the browser's own <input type="date">: its format follows the browser's language, not the page's.
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined, args: ['--lang=sr-Latn-RS'] })

async function open(theme, scale, viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    hasTouch: viewport.width < 768,
    locale: 'sr-Latn',
    colorScheme: theme,
    reducedMotion: 'reduce',
  })
  const response = await context.request.post(`${APP_URL}/api/auth/login`, { data: DEMO_LOGIN })
  if (!response.ok()) throw new Error(`Demo login failed (${response.status()}). Run: node video/seed-demo.js --stage=full`)
  await context.addInitScript((value) => localStorage.setItem('zalihe.colorScheme', value), theme)
  return { context, page: await context.newPage() }
}

async function settle(page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))))
  await page.mouse.move(0, 0)
  await page.waitForTimeout(900)
}

async function go(page, path) {
  await page.goto(`${APP_URL}${path}`, { waitUntil: 'networkidle' })
  await settle(page)
}

const scenes = {
  // The item page: stock, chart and history, the way it looks on a computer.
  artikal: {
    // Down to the first three rows of the history (who, when and why), in a window just as tall, so the
    // navigation beside it reaches the bottom of the picture.
    viewport: { width: 1178, height: 963 },
    crop: { x: 0, y: 0, width: 1178, height: 963 },
    run: async (page) => {
      await go(page, '/items?q=BELA-M')
      await page.getByRole('link', { name: new RegExp(ITEM) }).first().click()
      await page.getByRole('heading', { name: 'Istorija' }).waitFor()
      await settle(page)
    },
  },
  // Prodaja van sajta: an order from Instagram, filled in on the phone just before saving.
  porudzbina: {
    viewport: { width: 378, height: 844 },
    crop: { x: 0, y: 0, width: 378, height: 360 },
    run: async (page) => {
      await go(page, '/orders')
      await page.getByRole('button', { name: 'Nova porudžbina' }).click()
      const modal = page.getByRole('dialog')
      await modal.getByPlaceholder('Naziv, šifra ili barkod').fill('BELA-M')
      await page.getByRole('option', { name: new RegExp(ITEM) }).click()
      for (let count = 0; count < 3; count++) await modal.getByRole('button', { name: 'Povećaj za 1' }).click()
      await modal.getByLabel('Referenca').fill('IG 154')
      await modal.getByLabel('Referenca').blur()
      await settle(page)
      // The crop starts a little above the dialog's title.
      const title = await modal.getByText('Nova porudžbina').first().boundingBox()
      return { y: Math.max(0, title.y - 20) }
    },
  },
}

const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7).split(',')
for (const theme of ['dark', 'light']) {
  for (const scale of [1, 2]) {
    for (const [name, scene] of Object.entries(scenes)) {
      if (only && !only.includes(name)) continue
      const { context, page } = await open(theme, scale, scene.viewport)
      try {
        const offset = (await scene.run(page)) ?? {}
        const path = join(dir, `${name}-${theme}-${scale}x.png`)
        if (FULL) await page.screenshot({ path, fullPage: true })
        else await page.screenshot({ path, clip: { ...scene.crop, ...offset } })
      } finally {
        await context.close()
      }
    }
  }
}
await browser.close()
console.log(`Screenshots in ${dir}`)
