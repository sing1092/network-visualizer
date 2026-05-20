import fs from 'fs'

const cutoff = new Date('2026-05-15T18:00:00+09:00')
const transcriptPath =
  'C:/Users/sing1/.cursor/projects/c-Users-sing1-Desktop-network-visualizer/agent-transcripts/24d5ac2a-d0b7-4142-a179-fa394281e373/24d5ac2a-d0b7-4142-a179-fa394281e373.jsonl'

function parseTs(s) {
  // "Monday, May 11, 2026, 11:10 AM (UTC+9)"
  const m = s.match(/(\w+), May (\d+), 2026, (\d+):(\d+) (AM|PM)/)
  if (!m) return null
  let h = Number(m[3])
  const min = Number(m[4])
  const pm = m[5] === 'PM'
  if (pm && h !== 12) h += 12
  if (!pm && h === 12) h = 0
  return new Date(2026, 4, Number(m[2]), h, min)
}

const lines = fs.readFileSync(transcriptPath, 'utf8').split('\n')
const points = []

for (let i = 0; i < lines.length; i++) {
  const line = lines[i]
  if (!line.includes('"role":"user"')) continue
  const tsMatch = line.match(/<timestamp>([^<]+)<\/timestamp>/)
  const qMatch = line.match(/<user_query>\s*([\s\S]*?)(?:<\/user_query>|$)/)
  const tsRaw = tsMatch ? tsMatch[1].trim() : ''
  const ts = tsRaw ? parseTs(tsRaw) : null
  let q = qMatch ? qMatch[1].replace(/\s+/g, ' ').trim() : ''
  if (q.length > 55) q = q.slice(0, 52) + '...'

  if (ts && ts < cutoff) {
    points.push({
      id: `T-${i}`,
      line: i,
      when: tsRaw,
      q,
      type: '대화 기록 (recover MAX_LINE)',
    })
  }
}

// File backups before cutoff
const files = [
  'src/App.jsx',
  'src/App.jsx.bak-before-friday-restore',
  'src/App.jsx.bak-20260518-restore',
  'src/index.css',
]
const filePoints = []
for (const rel of files) {
  const fp = `C:/Users/sing1/Desktop/network-visualizer/${rel}`
  if (!fs.existsSync(fp)) continue
  const st = fs.statSync(fp)
  if (st.mtime < cutoff) {
    filePoints.push({
      id: `F-${rel.replace(/\W/g, '_')}`,
      line: null,
      when: st.mtime.toISOString().replace('T', ' ').slice(0, 19),
      q: rel,
      type: '파일 백업',
      bytes: st.size,
    })
  }
}

// recovery patches
const patchDir = 'C:/Users/sing1/Desktop/network-visualizer'
const patchPoints = []
for (const name of fs.readdirSync(patchDir)) {
  if (!name.startsWith('recovery-patch-')) continue
  const fp = `${patchDir}/${name}`
  const st = fs.statSync(fp)
  if (st.mtime < cutoff) {
    const n = name.match(/recovery-patch-(\d+)/)?.[1]
    patchPoints.push({
      id: `P-${n}`,
      line: Number(n),
      when: st.mtime.toISOString().replace('T', ' ').slice(0, 19),
      q: `recovery-patch-${n}.txt`,
      type: '패치 스냅샷',
    })
  }
}

console.log('=== 2026-05-15 18:00 이전 — 대화 기록 복구 지점 ===')
for (const p of points) {
  console.log(`${p.id}\tL${p.line}\t${p.when}\t${p.q}`)
}
console.log(`\n총 ${points.length}개 (타임스탬프 있는 사용자 메시지)`)

console.log('\n=== 2026-05-15 18:00 이전 — 파일 백업 ===')
if (!filePoints.length) console.log('(없음)')
for (const p of filePoints) console.log(`${p.id}\t${p.when}\t${p.q}\t${p.bytes}b`)

console.log('\n=== 2026-05-15 18:00 이전 — recovery-patch ===')
if (!patchPoints.length) console.log('(없음)')
else console.log(`총 ${patchPoints.length}개, 최초~최신:`)
if (patchPoints.length) {
  patchPoints.sort((a, b) => a.line - b.line)
  console.log(`  최초 L${patchPoints[0].line} @ ${patchPoints[0].when}`)
  console.log(`  최신 L${patchPoints[patchPoints.length - 1].line} @ ${patchPoints[patchPoints.length - 1].when}`)
}

// Milestone summary
const milestones = [
  [1, '프로젝트 생성 (Vite)'],
  [33, 'UI 대개편 (좌/중/우 사이드바)'],
  [115, 'EveryCircuit 참고 이미지'],
  [361, '포트 배치 참고 그림 (P1/P2)'],
  [507, '다중꺾임 전 (5/11 17:50)'],
  [600, '이미지 가로세로 비율 유지 (5/12 17:07)'],
  [1100, '라인 직선 (5/13 16:03)'],
  [1156, '포트 설정 애니메이션 (5/13 18:17)'],
]
console.log('\n=== 주요 마일스톤 (모두 5/15 18:00 이전) ===')
for (const [line, label] of milestones) {
  console.log(`R-L${line}\trecover MAX_LINE=${line}\t${label}`)
}
