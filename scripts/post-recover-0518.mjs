import fs from 'fs'

const appPath = 'C:/Users/sing1/Desktop/network-visualizer/src/App.jsx'
let content = fs.readFileSync(appPath, 'utf8')

// 깨진 import / 상단 중복 loadTopology 제거
content = content.replace(
  /^import \{ useEffect, useLayoutEffect, useMemo, useRef, useState \}\s*\n\nfunction loadTopologyFromStorage\(\) \{[\s\S]*?\} from 'react'\n/,
  '',
)

if (!/^import \{[^}]+\} from 'react'/m.test(content)) {
  content =
    "import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'\n" + content
}
// 중복 React import 제거
content = content.replace(
  /^import \{ useEffect, useLayoutEffect, useMemo, useRef, useState \} from 'react'\nimport \{ useEffect, useLayoutEffect, useMemo, useRef, useState \} from 'react'\n/,
  "import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'\n",
)

const lsBlock = `const LS_DEVICES_KEY = 'network-visualizer-devices-v1'
const LS_TOPOLOGY_KEY = 'network-visualizer-topology-v2'
const TOPOLOGY_VERSION = 2`

if (!content.includes('function loadTopologyFromStorage')) {
  content = content.replace(
    lsBlock,
    `${lsBlock}

function loadTopologyFromStorage() {
  try {
    const raw = localStorage.getItem(LS_TOPOLOGY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    if (!Array.isArray(parsed.devices) || !Array.isArray(parsed.nodes)) return null
    return parsed
  } catch {
    return null
  }
}`,
  )
}

content = content.replaceAll('portsDraftDirty', 'portsSessionDirty')

const stateBlock = `  const nodeSelectionRef = useRef(nodeSelection)
  const hardwarePortSidebarRef = useRef(null)
  const portExitModalRef = useRef(null)
  const portSessionBaselineRef = useRef(null)
  const skipPortAutoApplyRef = useRef(false)
  const [portExitPrompt, setPortExitPrompt] = useState(null)
  const [pendingCanvasRemove, setPendingCanvasRemove] = useState(false)
  const [pendingRegistryDeviceDeleteId, setPendingRegistryDeviceDeleteId] = useState(null)

  useEffect(() => {
    nodeSelectionRef.current = nodeSelection
  }, [nodeSelection])

  const [draftPorts, setDraftPorts] = useState([])`

if (!content.includes('portExitPrompt')) {
  content = content.replace(
    '  const nodeSelectionRef = useRef(nodeSelection)\n  const [draftPorts, setDraftPorts] = useState([])',
    stateBlock,
  )
}

fs.writeFileSync(appPath, content, 'utf8')
console.log('post-recover OK, lines:', content.split('\n').length)
