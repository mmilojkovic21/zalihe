// Puts the long demo (video/demo/demo.mp4) on the landing page: copies the video, its chapters (WebVTT)
// and a webp poster to landing/assets/video/, and writes the chapter list and the transcript into
// landing/index.html between the <!-- demo:… --> markers, so they are in the page without JavaScript.
//
//   node video/demo/snimi.js && node video/landing/video.js
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from '../lib/render.js'
import { VIDEO_ROOT } from '../lib/record.js'

const demo = join(VIDEO_ROOT, 'demo')
const landing = join(VIDEO_ROOT, '..', 'landing')
const target = join(landing, 'assets', 'video')
mkdirSync(target, { recursive: true })

const { duration, chapters, transcript } = JSON.parse(readFileSync(join(demo, 'poglavlja.json'), 'utf8'))
copyFileSync(join(demo, 'demo.mp4'), join(target, 'demo.mp4'))
copyFileSync(join(demo, 'demo-poglavlja.vtt'), join(target, 'demo-poglavlja.vtt'))
await run('ffmpeg', ['-y', '-v', 'error', '-i', join(demo, 'demo-poster.jpg'), '-vf', 'scale=1280:-1', '-c:v', 'libwebp', '-quality', '78', join(target, 'demo-poster.webp')])

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const at = (seconds) => Number(seconds.toFixed(2))
// Without JavaScript a link opens the video itself at that moment (media fragment).
const item = (seconds, text, indent) =>
  `${indent}<li><a href="assets/video/demo.mp4#t=${at(seconds)}" data-at="${at(seconds)}"><span class="t">${clock(seconds)}</span><span>${escape(text)}</span></a></li>`

let html = readFileSync(join(landing, 'index.html'), 'utf8')
const eol = html.includes('\r\n') ? '\r\n' : '\n'
const replaceBlock = (name, lines) => {
  const pattern = new RegExp(`(<!-- demo:${name} -->)[\\s\\S]*?(\\s*)(<!-- /demo:${name} -->)`)
  if (!pattern.test(html)) throw new Error(`landing/index.html has no <!-- demo:${name} --> … <!-- /demo:${name} --> block.`)
  html = html.replace(pattern, (_, open, space, close) => {
    const indent = space.replace(/^[\r\n]+/, '')
    return [open, ...lines.map((line) => line(indent)), `${indent}${close}`].join(eol)
  })
}
replaceBlock('poglavlja', chapters.filter((c) => c.name !== 'Završna kartica').map((c) => (indent) => item(c.at, c.name, indent)))
replaceBlock('tekst', transcript.map((cue) => (indent) => item(cue.from, cue.text, indent)))
html = html.replace(/data-duration="[\d.]+"/, `data-duration="${at(duration)}"`).replace(/(<span class="tour-length">)[^<]*(<\/span>)/g, `$1${clock(duration)}$2`)
writeFileSync(join(landing, 'index.html'), html)
console.log(`landing/assets/video/demo.mp4, ${clock(duration)}, ${chapters.length - 1} chapters, ${transcript.length} transcript lines`)
