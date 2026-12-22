import { spawnSync } from 'node:child_process'

const windows = process.platform === 'win32'
const result = spawnSync(windows ? 'gradlew.bat' : './gradlew', [':app:assembleDebug'], {
  cwd: new URL('../android/', import.meta.url),
  shell: windows,
  stdio: 'inherit',
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
