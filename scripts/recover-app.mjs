import fs from 'fs'

const transcriptPath =
  'C:/Users/sing1/.cursor/projects/c-Users-sing1-Desktop-network-visualizer/agent-transcripts/24d5ac2a-d0b7-4142-a179-fa394281e373/24d5ac2a-d0b7-4142-a179-fa394281e373.jsonl'
const appPath = 'C:/Users/sing1/Desktop/network-visualizer/src/App.jsx'
/** jsonl 줄 번호(0-based) 미만만 적용 — 1314부터 5/18 변경(포트22·하단패널·복구) */
const MAX_LINE = Number(process.env.MAX_LINE ?? 1314)

function applyUnifiedPatch(content, patchText) {
  const lines = patchText.split('\n')
  let i = 0
  while (i < lines.length && !lines[i].startsWith('@@')) i++
  let out = content
  while (i < lines.length) {
    if (!lines[i].startsWith('@@')) {
      i++
      continue
    }
    i++
    const remove = []
    const add = []
    while (i < lines.length && !lines[i].startsWith('@@')) {
      const line = lines[i]
      if (line.startsWith('***')) break
      if (line.startsWith('-')) remove.push(line.slice(1))
      else if (line.startsWith('+')) add.push(line.slice(1))
      else if (line.startsWith(' ')) {
        remove.push(line.slice(1))
        add.push(line.slice(1))
      }
      i++
    }
    if (!remove.length) continue
    const block = remove.join('\n')
    const idx = out.indexOf(block)
    if (idx === -1) throw new Error(`Patch context not found (${remove.length} lines)`)
    out = out.slice(0, idx) + add.join('\n') + out.slice(idx + block.length)
  }
  return out
}

function bootstrapFromPatch(patchText) {
  const add = []
  for (const line of patchText.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) add.push(line.slice(1))
  }
  return add.join('\n')
}

const raw = fs.readFileSync(transcriptPath, 'utf8').split('\n')
const ops = []
for (let li = 0; li < raw.length; li++) {
  const line = raw[li]
  if (!line.trim()) continue
  let o
  try {
    o = JSON.parse(line)
  } catch {
    continue
  }
  const content = o.message?.content
  if (!Array.isArray(content)) continue
  for (const c of content) {
    if (c.type !== 'tool_use') continue
    const input = c.input ?? {}
    const patchRaw = typeof input === 'string' ? input : input.input ?? ''
    if (c.name === 'ApplyPatch') {
      if (!patchRaw.includes('App.jsx')) continue
      ops.push({ line: li, kind: 'patch', patch: patchRaw })
      continue
    }
    const p = String(input.path || '').toLowerCase()
    if (!p.includes('app.jsx')) continue
    if (c.name === 'StrReplace') {
      ops.push({
        line: li,
        kind: 'replace',
        old: input.old_string ?? '',
        new: input.new_string ?? '',
        all: !!input.replace_all,
      })
    } else if (c.name === 'Write' && (input.contents ?? '').length > 1000) {
      ops.push({ line: li, kind: 'write', content: input.contents })
    }
  }
}
ops.sort((a, b) => a.line - b.line)

const patch36 = fs.readFileSync(
  'C:/Users/sing1/Desktop/network-visualizer/recovery-patch-36.txt',
  'utf8',
)
let content = bootstrapFromPatch(patch36)

let applied = 0
let skipped = 0
let failed = 0

for (const op of ops) {
  if (op.line >= MAX_LINE) continue
  try {
    if (op.kind === 'write') {
      content = op.content
      applied++
    } else if (op.kind === 'patch') {
      content = applyUnifiedPatch(content, op.patch)
      applied++
    } else if (op.kind === 'replace') {
      if (!op.old) continue
      const old = op.old.replace(/\r\n/g, '\n')
      const neu = op.new.replace(/\r\n/g, '\n')
      let cur = content.replace(/\r\n/g, '\n')
      if (!cur.includes(old)) {
        skipped++
        continue
      }
      cur = op.all ? cur.split(old).join(neu) : cur.replace(old, neu)
      content = cur
      applied++
    }
  } catch (e) {
    failed++
    if (failed <= 30) console.warn('FAIL L' + op.line, op.kind, String(e.message).slice(0, 100))
  }
}

fs.writeFileSync(appPath, content, 'utf8')
console.log('chars:', content.length, 'lines:', content.split('\n').length)
console.log('applied', applied, 'skipped', skipped, 'failed', failed)
