import { digest, installationInputs, installationKeys } from '../../node/runtime/installations.js'
import { projectRoot } from '../../node/runtime/project-paths.js'
import { reportSetup } from './commands.js'
import { readReportSetup, saveReportSetup } from './storage.js'

// A working directory, pinned tool and matching dependency tree are all
// required. Compare against editor contents too, including unsaved edits.
// Ordinary changes to application code should never force an npm install.
export async function installedSetup(plan, files, installations) {
  const images = []
  if (plan.tool) {
    const cli = installations.find(image => image.dir === null)
    if (!cli) return
    images.push(cli)
  }
  if (plan.local) {
    const local = installations.find(image => image.dir === plan.dir)
    if (!local) return
    const inputs = []
    for (const [name, content] of files) {
      if (installationInputs.includes(name.slice(name.lastIndexOf('/') + 1))) inputs.push(['/' + name, content])
    }
    if (await digest(installationKeys(inputs)(plan.dir)) !== local.signature) return
    images.push(local)
  }
  const prepared = await digest(JSON.stringify([plan.dir, plan.setup, ...images.map(image => image.id)]))
  return { prepared, installations: images }
}

// A link always opens its original files. The only possible addition is a
// lockfile created by npm install, needed to verify the cached installation.
export async function openReportSetup(db, key, project) {
  const plan = reportSetup(project.command)
  if (!plan) return
  const lock = (plan.dir ? plan.dir.slice(1) + '/' : '') + 'package-lock.json'
  const original = new Map(project.files)
  let cached = await readReportSetup(db, key)
  const viteToken = cached?.viteToken ?? crypto.randomUUID()
  const sameSetup = current => current?.dir === plan.dir && current.setup === plan.setup
  async function environment(files, entry) {
    const sources = new Map(files)
    if (typeof entry.lock === 'string' && !sources.has(lock)) sources.set(lock, entry.lock)
    const valid = await installedSetup(plan, sources, entry.installations)
    if (valid && valid.prepared === entry.prepared) {
      return { ...valid, files: sources, cwd: projectRoot + plan.dir }
    }
  }
  if (cached) Object.assign(project, await environment(original, cached))
  return {
    viteToken,
    async restore(snapshot) {
      // Checkpoints saved before the first run can use the same local setup.
      // Never replace a checkpoint's own installations or its edited inputs.
      if (cached && !snapshot.installations?.length && snapshot.report?.installOnce &&
          sameSetup(reportSetup(snapshot.command))) {
        Object.assign(snapshot, await environment(snapshot.files, cached))
      }
    },
    async save(current, receipt, files) {
      // Experiments in this tab mustn't replace the original link's setup.
      if (!sameSetup(current)) return
      const generated = plan.local && !original.has(lock) ? files.get(lock) : undefined
      const entry = { ...receipt, viteToken, lock: generated }
      if (!await environment(original, entry)) return
      cached = entry
      await saveReportSetup(db, key, entry)
    },
  }
}
