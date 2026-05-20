import fs from 'fs'

const appPath = 'C:/Users/sing1/Desktop/network-visualizer/src/App.jsx'
let content = fs.readFileSync(appPath, 'utf8')

content = content.replace(
  /className=\{`relative flex-1 min-h-0 bg-\[#1e1f26\][^`]+`\}/,
  "className={`relative flex-1 min-h-0 bg-[#f4f5f8] [background-image:linear-gradient(rgba(15,23,42,0.06)_1px,transparent_1px),linear-gradient(90deg,rgba(15,23,42,0.06)_1px,transparent_1px)] [background-size:24px_24px,24px_24px] [background-position:0_0,0_0] ${deviceWireMode ? 'cursor-crosshair' : ''}`}",
)

const innerOld = `          role="presentation"
        >
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(closest-side,rgba(80,120,90,0.06),transparent_70%)] opacity-60" />
          <canvas ref={particleCanvasRef} className="absolute inset-0 pointer-events-none" />
          {nodes.map((n) => {`

const innerNew =
  fs.readFileSync('C:/Users/sing1/Desktop/network-visualizer/toolbar-play-first.txt', 'utf8') +
  '\n          {nodes.map((n) => {'

if (!content.includes(innerOld)) throw new Error('canvas inner not found')
content = content.replace(innerOld, innerNew)

let chassis = fs.readFileSync('C:/Users/sing1/Desktop/network-visualizer/chassis-new.txt', 'utf8')
chassis = chassis.replace(
  'const isSelected = n.id === selectedNodeId',
  'const isSelected = selectedNodeIds.includes(n.id)',
)
chassis = chassis.replace(
  `onClick={(e) => {
                  e.stopPropagation()
                  if (skipNodeClickRef.current) return
                  if (didCtrlDragRef.current) return
                  setSelectedNodeId(n.id)
                }}`,
  `onClick={(e) => {
                  e.stopPropagation()
                  if (skipNodeClickRef.current) return
                  if (didCtrlDragRef.current) return
                  setSelectedWireKey(null)
                  if (e.shiftKey) {
                    setNodeSelection((prev) => {
                      const had = prev.ids.includes(n.id)
                      const ids = had ? prev.ids.filter((id) => id !== n.id) : [...prev.ids, n.id]
                      const focus = had
                        ? prev.focus === n.id
                          ? ids.length
                            ? ids[ids.length - 1]
                            : null
                          : prev.focus
                        : n.id
                      return { ids, focus }
                    })
                    return
                  }
                  setNodeSelection({ ids: [n.id], focus: n.id })
                }}`,
)

const nodesStart = content.indexOf('{nodes.map((n) => {')
const linkModeStart = content.indexOf('{linkMode\n            ? nodes.flatMap', nodesStart)
if (nodesStart < 0 || linkModeStart < 0) throw new Error('nodes block markers not found')
const linkModeEnd = content.indexOf(': null}\n        </motionlessHeader>', linkModeStart)
const linkModeEnd2 = content.indexOf(': null}\n        </div>', linkModeStart)
const end = linkModeEnd >= 0 ? linkModeEnd : linkModeEnd2
if (end < 0) throw new Error('linkMode end not found')

content = content.slice(0, nodesStart) + chassis + content.slice(end + ': null}'.length)

fs.writeFileSync(appPath, content, 'utf8')
console.log('OK lines', content.split('\n').length)
