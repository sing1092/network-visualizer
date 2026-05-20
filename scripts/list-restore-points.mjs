import fs from 'fs'

const transcriptPath =
  'C:/Users/sing1/.cursor/projects/c-Users-sing1-Desktop-network-visualizer/agent-transcripts/24d5ac2a-d0b7-4142-a179-fa394281e373/24d5ac2a-d0b7-4142-a179-fa394281e373.jsonl'

const lines = fs.readFileSync(transcriptPath, 'utf8').split('\n')
const userPoints = []

for (let i = 0; i < lines.length; i++) {
  const line = lines[i]
  if (!line.includes('"role":"user"')) continue
  const tsMatch = line.match(/<timestamp>([^<]+)<\/timestamp>/)
  const qMatch = line.match(/<user_query>\s*([\s\S]*?)(?:<\/user_query>|$)/)
  const ts = tsMatch ? tsMatch[1].trim() : ''
  let q = qMatch ? qMatch[1].replace(/\s+/g, ' ').trim() : ''
  if (q.length > 70) q = q.slice(0, 67) + '...'
  if (!ts && !q) continue
  userPoints.push({ line: i, ts: ts || '(timestamp 없음)', q })
}

const backups = [
  {
    id: 'bak-friday-restore',
    label: '파일 백업: 금요일 복구 직전',
    file: 'src/App.jsx.bak-before-friday-restore',
    maxLine: null,
  },
  {
    id: 'bak-0518-restore',
    label: '파일 백업: 5/18 복구 시점',
    file: 'src/App.jsx.bak-20260518-restore',
    maxLine: null,
  },
  {
    id: 'recover-1279',
    label: '대화 기록 복구: 5/18 09시 작업 직전',
    file: null,
    maxLine: 1279,
  },
  {
    id: 'recover-1314',
    label: '대화 기록 복구: 5/18 포트·하단패널 직전',
    file: null,
    maxLine: 1314,
  },
]

for (const b of backups) {
  if (b.file) {
    const fp = `C:/Users/sing1/Desktop/network-visualizer/${b.file}`
    if (fs.existsSync(fp)) {
      const st = fs.statSync(fp)
      b.mtime = st.mtime.toISOString().replace('T', ' ').slice(0, 19)
      b.bytes = st.size
    }
  }
}

console.log('=== USER MESSAGES (restore anchors) ===')
for (const p of userPoints) {
  console.log(`L${p.line}\t${p.ts}\t${p.q}`)
}

console.log('\n=== FILE BACKUPS ===')
for (const b of backups) {
  console.log(`${b.id}\t${b.label}\t${b.mtime || '-'}\t${b.bytes || '-'} bytes\tMAX_LINE=${b.maxLine ?? '-'}`)
}
