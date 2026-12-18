// The local test shop (http://localhost:8080) for clips that show the site itself.
//
// The seed copies the channel's keys from the local company "Nit", encrypted with that machine's Data
// Protection key ring. On another machine they can't be read, so a clip that talks to the shop first
// replaces them with a fresh key from the shop: `docker compose run --rm wpcli bash /scripts/setup.sh`
// prints one; save its output to video/.tmp/wc-setup.txt (gitignored).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { VIDEO_ROOT } from './record.js'

export const SHOP_URL = 'http://localhost:8080'

function readKeys() {
  const file = join(VIDEO_ROOT, '.tmp', 'wc-setup.txt')
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new Error(`No shop key in ${file}. Save the output of: docker compose run --rm wpcli bash /scripts/setup.sh`)
  }
  const consumerKey = text.match(/ck_\w+/)?.[0]
  const consumerSecret = text.match(/cs_\w+/)?.[0]
  if (!consumerKey || !consumerSecret) throw new Error(`${file} has no "ck_…" and "cs_…" key.`)
  return { consumerKey, consumerSecret }
}

/** Replaces the channel's keys through the API, in the logged in page (the cookie and its antiforgery token). */
export async function connectShop(page, channelId) {
  const status = await page.evaluate(
    async ([id, keys]) => {
      const token = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]*)/)?.[1]
      const response = await fetch(`/api/channels/${id}/credentials`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(token && { 'X-XSRF-TOKEN': decodeURIComponent(token) }) },
        body: JSON.stringify(keys),
      })
      return `${response.status} ${response.ok ? '' : await response.text()}`
    },
    [channelId, readKeys()],
  )
  if (!status.startsWith('2')) throw new Error(`The shop's keys were not accepted: ${status}`)
}

const wp = (php) =>
  execFileSync('docker', ['compose', 'run', '--rm', '-T', 'wpcli', 'wp', 'eval', php], {
    cwd: join(VIDEO_ROOT, '..'),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  }).trim()

/** The product page of a SKU in the shop (a variation's page is its parent's). */
export const productUrl = (sku) =>
  wp(`$p = wc_get_product(wc_get_product_id_by_sku('${sku}')); $id = $p->get_parent_id() ?: $p->get_id(); echo get_permalink($id);`)

/** The shop's stock of a SKU, as WooCommerce has it now. */
export const shopStock = (sku) => Number(wp(`echo wc_get_product(wc_get_product_id_by_sku('${sku}'))->get_stock_quantity();`))

/**
 * An order on the site, the way a customer's checkout ends: paid on delivery and "processing". Returns
 * its number. No customer details: the clip never shows them and Lagerko doesn't keep them.
 */
export const placeOrder = (sku, quantity) =>
  wp(`$o = wc_create_order(); $o->add_product(wc_get_product(wc_get_product_id_by_sku('${sku}')), ${quantity});
      $o->set_payment_method('cod'); $o->set_payment_method_title('Plaćanje pouzećem'); $o->calculate_totals();
      $o->update_status('processing'); echo $o->get_order_number();`)

/** Sets the shop's stock of a SKU, so the site and the freshly seeded app agree before a clip starts. */
export const setShopStock = (sku, quantity) =>
  wp(`$p = wc_get_product(wc_get_product_id_by_sku('${sku}')); $p->set_stock_quantity(${quantity}); $p->save(); echo $p->get_stock_quantity();`)
