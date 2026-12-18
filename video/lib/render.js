// Cuts a recording into scenes and joins them (STIL.md "Izvoz"): every scene becomes its own .mp4 under
// a temporary name, renamed only once ffmpeg exits with 0, and the scenes are joined with -c copy.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { renderEndcard, ENDCARD_SECONDS } from './endcard.js'
import { renderLogoPng } from './html.js'

const here = dirname(fileURLToPath(import.meta.url))
const exec = promisify(execFile)

export const encodeArgs = ['-r', '30', '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']

export const run = async (command, args, env) => {
  // Windows can't execute a shell script itself; bash (Git Bash) runs it.
  if (process.platform === 'win32' && command.endsWith('.sh')) [command, args] = ['bash', [command, ...args]]
  await exec(command, args, { maxBuffer: 1 << 26, env: { ...process.env, ...env } })
}

export async function probeDuration(file) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
  return Number(stdout.trim())
}

/** Cuts [from, to] of the recording to a 1920x1080 scene, sped up by `speed` (at most 3x). */
export async function cutScene(raw, { from, to, speed = 1 }, target) {
  if (speed > 3) throw new Error('STIL.md: never faster than 3x.')
  const temporary = `${target}.part.mp4`
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(from), '-to', String(to), '-i', raw, '-vf', `setpts=PTS/${speed}`, '-an', ...encodeArgs, temporary])
  renameSync(temporary, target)
}

/** Joins finished scenes without encoding them again. */
export async function concat(scenes, target) {
  const list = `${target}.txt`
  writeFileSync(list, scenes.map((file) => `file '${resolve(file).replaceAll("'", "'\\''")}'`).join('\n'))
  const temporary = `${target}.part.mp4`
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', temporary])
  renameSync(temporary, target)
  rmSync(list)
}

/**
 * Scenes between record.js's marks. The recording starts a moment after the clock, so the marks are
 * shifted by that difference. `options` holds { speed, crop, zoom } per mark name.
 */
export async function scenesFromMarks(timeline, options = {}) {
  const shift = (await probeDuration(timeline.raw)) - timeline.duration
  return timeline.marks.map((mark, index) => ({
    name: mark.name,
    from: mark.at + shift,
    to: (timeline.marks[index + 1]?.at ?? timeline.duration) + shift,
    ...options[mark.name],
  }))
}

/** Frame by frame evidence for the check before handing a clip over. */
export async function extractCheckFrames(file, dir, count = 8) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const duration = await probeDuration(file)
  await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vf', `fps=${count / duration}`, '-q:v', '3', join(dir, 'kadar-%02d.jpg')])
  return readdirSync(dir).map((name) => join(dir, name))
}

export async function extractPoster(file, target, at) {
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(at ?? (await probeDuration(file)) / 2), '-i', file, '-frames:v', '1', '-q:v', '2', target])
}

/**
 * Renders a vertical clip with its end card.
 *   dir       the clip's folder; the result is <dir>/<name>.mp4 and <dir>/<name>-poster.jpg
 *   timeline  what record.js returned
 *   frame     { title: [line, line], message: [line, line] }
 *   scenes    [{ name, from, to, speed, crop, zoom }] with times in seconds of the recording
 *   phone     the recording is record.js's PHONE window, shown whole in a phone's screen
 */
export async function renderVertical({ dir, name, timeline, frame, scenes, posterAt, phone = false }) {
  const work = join(dir, 'scenes')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })

  const logoPng = join(here, 'assets/logo.png')
  if (!existsSync(logoPng)) await renderLogoPng(logoPng)
  const framePng = join(work, 'okvir.png')
  await run(process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'), [join(here, 'vertical_frame.py'), framePng, logoPng, ...frame.title, ...frame.message, ...(phone ? ['phone'] : [])])

  const parts = []
  const chapters = []
  let clock = 0
  for (const [index, scene] of scenes.entries()) {
    const wide = join(work, `${index}-16x9.mp4`)
    await cutScene(timeline.raw, scene, wide)
    const part = join(work, `${index}.mp4`)
    await run(join(here, 'vertical.sh'), [wide, part, framePng, String(scene.crop ?? 232)], {
      ZOOM: scene.zoom ?? '',
      FADE_IN: index === 0 ? '1' : '0',
      PHONE: phone ? '1' : '0',
    })
    parts.push(part)
    chapters.push({ at: clock, name: scene.name })
    clock += await probeDuration(part)
  }

  const endcard = await renderEndcard({ phone })
  const closing = join(work, 'kraj.mp4')
  await run(join(here, 'vertical.sh'), [endcard, closing, framePng, '240'], { FADE_OUT: '1', PHONE: phone ? '1' : '0' })
  parts.push(closing)
  chapters.push({ at: clock, name: 'Završna kartica' })

  const output = join(dir, `${name}.mp4`)
  await concat(parts, output)
  await extractPoster(output, join(dir, `${name}-poster.jpg`), posterAt)
  const duration = await probeDuration(output)
  const frames = await extractCheckFrames(output, join(dir, 'kadrovi'))
  writeFileSync(join(dir, 'poglavlja.json'), JSON.stringify({ duration, chapters, endcard: ENDCARD_SECONDS }, null, 2))
  return { output, duration, chapters, frames }
}

export const printResult = ({ output, duration, chapters }) => {
  console.log(`${output}\n${duration.toFixed(1)} s`)
  for (const { at, name } of chapters) console.log(`${at.toFixed(1).padStart(5)} s  ${name}`)
}


const vttTime = (seconds) => {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const pad = (value, size = 2) => String(value).padStart(size, '0')
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`
}
const vtt = (cues) => `WEBVTT\n\n${cues.map((cue, i) => `${i + 1}\n${vttTime(cue.from)} --> ${vttTime(cue.to)}\n${cue.text}`).join('\n\n')}\n`

/**
 * Renders a 16:9 clip (STIL.md "16:9 klip") with its end card, chapters and transcript.
 *   dir       the clip's folder; the result is <dir>/<name>.mp4, -poster.jpg, -poglavlja.vtt, -prevod.vtt and poglavlja.json
 *   timeline  what record.js returned, with `captions` ([{ at, text }] in the recorder's clock) for the transcript
 *   scenes    from scenesFromMarks; a scene whose name starts with "-" is a wait and is left out
 *   chapter   scene name → chapter name; scenes with the same chapter name are one chapter
 */
export async function renderWide({ dir, name, timeline, scenes, posterAt, chapter = (scene) => scene, endcardScale = 1 }) {
  const work = join(dir, 'scenes')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const shift = (await probeDuration(timeline.raw)) - timeline.duration
  const kept = scenes.filter((scene) => !scene.name.startsWith('-'))

  const parts = []
  const placed = []
  let clock = 0
  for (const [index, scene] of kept.entries()) {
    const part = join(work, `${index}.mp4`)
    const temporary = `${part}.part.mp4`
    const fade = index === 0 ? ',fade=t=in:s=0:n=10' : ''
    await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(scene.from), '-to', String(scene.to), '-i', timeline.raw,
      '-vf', `setpts=PTS/${scene.speed ?? 1}${fade}`, '-an', ...encodeArgs, temporary])
    renameSync(temporary, part)
    const length = await probeDuration(part)
    placed.push({ ...scene, start: clock, length })
    parts.push(part)
    clock += length
  }

  const closing = join(work, 'kraj.mp4')
  await run('ffmpeg', ['-y', '-v', 'error', '-i', await renderEndcard({ scale: endcardScale }), '-vf', `fade=t=out:st=${ENDCARD_SECONDS - 0.5}:d=0.5`, '-an', ...encodeArgs, closing])
  parts.push(closing)

  const output = join(dir, `${name}.mp4`)
  await concat(parts, output)
  const duration = await probeDuration(output)

  // Recording time → time in the finished clip; null inside a left-out wait.
  const toOutput = (at) => {
    const t = at + shift
    const scene = placed.find((s) => t >= s.from && t < s.to)
    return scene ? scene.start + Math.min(scene.length, (t - scene.from) / (scene.speed ?? 1)) : null
  }

  const chapters = []
  for (const scene of placed) {
    const title = chapter(scene.name)
    if (chapters.at(-1)?.name !== title) chapters.push({ at: scene.start, name: title })
  }
  chapters.push({ at: clock, name: 'Završna kartica' })

  const captions = (timeline.captions ?? [])
    .map((caption) => ({ at: toOutput(caption.at), text: caption.text }))
    .filter((caption) => caption.at !== null)
  const transcript = captions
    .map((caption, i) => ({ from: caption.at, to: captions[i + 1]?.at ?? clock, text: caption.text }))
    .filter((cue) => cue.text && cue.to - cue.from > 0.3)
  const chapterCues = chapters.map((c, i) => ({ from: c.at, to: chapters[i + 1]?.at ?? duration, text: c.name }))

  writeFileSync(join(dir, `${name}-prevod.vtt`), vtt(transcript))
  writeFileSync(join(dir, `${name}-poglavlja.vtt`), vtt(chapterCues))
  writeFileSync(join(dir, 'poglavlja.json'), JSON.stringify({ duration, chapters, transcript, endcard: ENDCARD_SECONDS }, null, 2))
  await extractPoster(output, join(dir, `${name}-poster.jpg`), posterAt)
  const frames = await extractCheckFrames(output, join(dir, 'kadrovi'), 16)
  return { output, duration, chapters, frames }
}
