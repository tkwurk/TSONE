#!/usr/bin/env node
/**
 * Deploy the Apps Script backend (apps-script-source/) to one or all outlets.
 *
 * Every outlet has its own Google Sheet with its own bound Apps Script project.
 * They all run the SAME code; only the script ID / deployment ID differ. Those
 * IDs live in outlets.local.json (committed for the shared TS3 project).
 *
 *   npm run deploy /all          push + redeploy every outlet
 *   npm run deploy all           (same)
 *   npm run deploy TS1           only TS1
 *   npm run deploy TS1 TS3       TS1 and TS3
 *   npm run deploy TS1 --push-only   push code, skip the Web App redeploy
 *   npm run outlets:secret       print the VITE_OUTLETS value for GitHub
 *
 *   npm run deploy AA1 script=<scriptId> timezone=Asia/Karachi
 *                                          first deploy of a NEW outlet's script
 *                                          (prints the deployment ID to register)
 *   npm run deploy AA1 script=<scriptId> timezone=<zone> deployment=<id>
 *                                          same, but update a deployment you already
 *                                          made in the editor (keeps its /exec URL)
 *
 * For each outlet: `clasp push --force`, then update the existing Web App
 * deployment in place (so its /exec URL never changes). If an outlet has no
 * deploymentId yet, a new deployment is created and its ID is saved back to
 * outlets.local.json.
 *
 * Time zone: each outlet's script runs in the outlet's own zone. It is written into
 * the manifest of that outlet's copy of the code (.clasp-outlets/<name>/), never into
 * apps-script-source/. An existing outlet keeps its zone: it is read from the outlet
 * before every push, and the outlet is skipped if that fails.
 *
 * Outlets registered in the app (Admin ▸ New outlet ▸ Register) are read from
 * the registry outlet (the first outlet in outlets.local.json, or REGISTRY_OUTLET)
 * and deployed too — no need to add them to outlets.local.json.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG_FILE = join(ROOT, 'outlets.local.json')
const SOURCE_DIR = join(ROOT, 'apps-script-source')
const PROJECT_DIR = join(ROOT, '.clasp-outlets')

function fail(msg) {
  console.error(`\n✖ ${msg}\n`)
  process.exit(1)
}

function loadOutlets() {
  if (!existsSync(CONFIG_FILE)) {
    fail('outlets.local.json not found. Copy outlets.example.json to outlets.local.json and fill in your outlets.')
  }
  const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
  const outlets = Object.fromEntries(Object.entries(raw).filter(([name]) => !name.startsWith('_')))
  for (const [name, o] of Object.entries(outlets)) {
    if (!o || !o.scriptId || o.scriptId.startsWith('PASTE_')) fail(`Outlet "${name}" has no scriptId in outlets.local.json.`)
  }
  return outlets
}

function saveOutlets(outlets) {
  const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
  // Registered / one-off outlets live in the registry, not in this file.
  for (const [name, o] of Object.entries(outlets)) if (!o.fromRegistry && !o.oneOff) raw[name] = o
  writeFileSync(CONFIG_FILE, JSON.stringify(raw, null, 2) + '\n')
}

function execUrl(deploymentId) {
  return `https://script.google.com/macros/s/${deploymentId}/exec`
}

function clasp(project, args) {
  // shell:true so Windows finds clasp.cmd; args are fixed strings + IDs from our own config.
  return execFileSync('clasp', ['-P', project.file, ...args], {
    // Run inside the source folder so pushed file names are relative to it
    // (from the repo root clasp would prefix them with "apps-script-source\").
    cwd: project.source,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['inherit', 'pipe', 'pipe'],
  })
}

const isTimeZone = (zone) => {
  try {
    return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(zone) && !!new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    return false
  }
}

const DEFAULT_TIME_ZONE = JSON.parse(readFileSync(join(SOURCE_DIR, 'appsscript.json'), 'utf8')).timeZone

/** The outlet's health answer: { timeZone, scriptTimeZone, … }; servers from before time zones send neither. */
async function fetchHealth(outlet) {
  const res = await fetch(execUrl(outlet.deploymentId), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ eventType: 'health', payload: {} }),
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  })
  const r = await res.json()
  if (!r?.success) throw new Error(r?.error || 'health check failed')
  return r.data
}

/** Which zone to deploy an outlet with. Throws rather than guess. */
export function pickTimeZone(health, asked) {
  if (health?.timeZoneError) throw new Error(`Could not read the outlet's time zone: ${health.timeZoneError}`)
  if (health?.timeZone) {
    if (asked && asked !== health.timeZone) throw new Error(`This outlet's time zone is ${health.timeZone} and cannot be changed to ${asked}.`)
    return health.timeZone
  }
  return asked || health?.scriptTimeZone || DEFAULT_TIME_ZONE
}

/** A copy of the code for one outlet, with its own time zone in the manifest. */
function prepareSource(name, timeZone) {
  // This folder is cleared: never let a name point outside .clasp-outlets.
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new Error(`Invalid outlet name "${name}".`)
  const dir = join(PROJECT_DIR, name)
  rmSync(dir, { recursive: true, force: true })
  cpSync(SOURCE_DIR, dir, { recursive: true, filter: (p) => basename(p) !== '.clasp.json' })
  const manifest = join(dir, 'appsscript.json')
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), timeZone }, null, 2) + '\n')
  return dir
}

function writeProjectFile(name, scriptId, source) {
  mkdirSync(PROJECT_DIR, { recursive: true })
  // clasp requires the project settings filename to start with a dot.
  const file = join(PROJECT_DIR, `.${name}.json`)
  writeFileSync(
    file,
    JSON.stringify(
      {
        scriptId,
        rootDir: source,
        scriptExtensions: ['.js', '.gs'],
        htmlExtensions: ['.html'],
        jsonExtensions: ['.json'],
        filePushOrder: [],
        skipSubdirectories: false,
      },
      null,
      2,
    ),
  )
  return { file, source }
}

async function deployOutlet(name, outlet, { pushOnly, timeZone: asked }) {
  // A one-off first deploy may have no live Web App yet: main() made sure timezone= was given.
  const health = outlet.deploymentId ? await fetchHealth(outlet).catch((err) => {
    if (outlet.oneOff) return null
    throw new Error(`Could not ask ${name} for its time zone (${err.message}). Nothing was deployed; try again.`)
  }) : null
  const timeZone = pickTimeZone(health, asked)
  const project = writeProjectFile(name, outlet.scriptId, prepareSource(name, timeZone))
  console.log(`\n==> ${name}: pushing code (${timeZone})…`)
  process.stdout.write(clasp(project, ['push', '--force']))

  if (pushOnly) return
  // No spaces: on Windows the args go through a shell.
  const description = `deploy-${new Date().toISOString()}`
  // clasp 2.x: `deploy -i <id>` updates in place; bare `deploy` creates a new deployment.
  if (outlet.deploymentId) {
    console.log(`==> ${name}: updating Web App deployment…`)
    process.stdout.write(clasp(project, ['deploy', '-i', outlet.deploymentId, '-d', description]))
  } else {
    console.log(`==> ${name}: creating Web App deployment…`)
    const out = clasp(project, ['deploy', '-d', description])
    process.stdout.write(out)
    const id = out.match(/AKfy[\w-]+/)?.[0]
    if (!id) throw new Error('Could not read the new deployment ID from clasp output.')
    outlet.deploymentId = id
    if (!outlet.oneOff && !outlet.fromRegistry) console.log(`==> ${name}: saved deploymentId to outlets.local.json`)
  }
  console.log(`==> ${name}: ${execUrl(outlet.deploymentId)}`)
}

/** Outlets registered in the app, read from the registry outlet's public list. */
async function fetchRegistry(local) {
  const regName = process.env.REGISTRY_OUTLET || Object.keys(local)[0]
  const reg = local[regName]
  if (!reg?.deploymentId) return {}
  try {
    const res = await fetch(execUrl(reg.deploymentId), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ eventType: 'outlet.registry.requested', payload: {} }),
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    })
    const step = (await res.json())?.data?.steps?.outletRegistry
    if (!step?.success) throw new Error(step?.error || 'no registry in the response')
    const out = {}
    for (const o of step.data.outlets || []) {
      if (o.name && o.scriptId && o.deploymentId) out[o.name] = { scriptId: o.scriptId, deploymentId: o.deploymentId, fromRegistry: true }
    }
    return out
  } catch (err) {
    console.error(`(could not read the outlet registry from ${regName}: ${err.message} — using outlets.local.json only)`)
    return {}
  }
}

function printSecret(outlets) {
  const list = Object.entries(outlets)
    .filter(([, o]) => o.deploymentId)
    .map(([name, o]) => ({ name, url: execUrl(o.deploymentId) }))
  const missing = Object.keys(outlets).filter((n) => !outlets[n].deploymentId)
  if (missing.length) console.error(`(skipped, not deployed yet: ${missing.join(', ')})`)
  console.log(JSON.stringify(list))
}

async function main() {
  const args = process.argv.slice(2)
  const local = loadOutlets()
  // Local entries win on a name clash: they are the developer's explicit config.
  const outlets = { ...(await fetchRegistry(local)), ...local }

  if (args.includes('--secret')) return printSecret(local)

  // First deploy of a new outlet: "script=<id>" (npm swallows unknown --flags).
  const scriptArg = args.find((a) => /^(--)?script=/.test(a))?.split('=')[1] || process.env.npm_config_script
  const deploymentArg = args.find((a) => /^(--)?deployment=/.test(a))?.split("=")[1] || process.env.npm_config_deployment

  const timeZone = args.find((a) => /^(--)?timezone=/.test(a))?.split('=')[1] || process.env.npm_config_timezone
  if (timeZone && !isTimeZone(timeZone)) fail(`Unknown time zone "${timeZone}". Use a name like Asia/Jakarta or Asia/Karachi.`)

  const pushOnly = args.includes('--push-only')
  // Keep only the last path segment: "/all" → "all". Git Bash on Windows rewrites
  // a leading-slash argument into a path (e.g. "C:/Program Files/Git/all").
  const targets = args.filter((a) => !a.startsWith('--') && !a.includes('=')).map((a) => a.split(/[\\/]/).pop())
  if (scriptArg) {
    if (targets.length !== 1) fail('Give exactly one outlet name with script=<id>, e.g. npm run deploy AA1 script=1AbC…')
    if (!timeZone) fail('Add the new outlet\'s time zone (as chosen in the wizard), e.g. timezone=Asia/Karachi')
    if (outlets[targets[0]]) fail(`${targets[0]} is already known (scriptId ${outlets[targets[0]].scriptId}). Drop script= to update it.`)
    outlets[targets[0]] = { scriptId: scriptArg, deploymentId: deploymentArg || undefined, oneOff: true }
  }
  if (!targets.length) {
    fail(`Say which outlet(s) to deploy: npm run deploy /all  |  npm run deploy ${Object.keys(outlets)[0] ?? 'TS1'}\nOutlets: ${Object.keys(outlets).join(', ')}`)
  }

  const names = targets.some((t) => t.toLowerCase() === 'all') ? Object.keys(outlets) : targets
  const unknown = names.filter((n) => !outlets[n])
  if (unknown.length) fail(`Unknown outlet(s): ${unknown.join(', ')}. Known: ${Object.keys(outlets).join(', ')}`)

  if (timeZone && names.length !== 1) fail('timezone= works for one outlet at a time.')

  const failed = []
  for (const name of names) {
    try {
      await deployOutlet(name, outlets[name], { pushOnly, timeZone })
    } catch (err) {
      failed.push(name)
      console.error(`✖ ${name} failed:\n${err.stderr || err.message}`)
    }
  }
  saveOutlets(outlets)
  for (const name of ok0(names, failed)) {
    if (outlets[name].oneOff) {
      console.log(`\n==> ${name} is deployed but not registered yet. In the app (signed in to ${Object.keys(local)[0]}):`)
      console.log(`    Admin ▸ New outlet ▸ Register: script ID ${outlets[name].scriptId}, deployment ID ${outlets[name].deploymentId}`)
    }
  }

  const ok = names.filter((n) => !failed.includes(n))
  console.log(`\nDone. OK: ${ok.join(', ') || '-'}${failed.length ? `  FAILED: ${failed.join(', ')}` : ''}`)
  if (failed.length) process.exit(1)
}

function ok0(names, failed) {
  return names.filter((n) => !failed.includes(n))
}

// Not when imported (tests of pickTimeZone).
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase() // "c:" vs "C:" on Windows
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) main().catch((err) => fail(err.message))
