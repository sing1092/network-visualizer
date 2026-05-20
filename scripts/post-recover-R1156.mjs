import fs from 'fs'

const appPath = 'C:/Users/sing1/Desktop/network-visualizer/src/App.jsx'
let content = fs.readFileSync(appPath, 'utf8')

content = content.replace(
  /^import \{ useEffect, useLayoutEffect, useMemo, useRef, useState \}\s*\n\nfunction loadTopologyFromStorage\(\) \{[\s\S]*?\} from 'react'\n/,
  '',
)

if (!content.includes("from 'react'")) {
  content =
    "import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'\n" + content
}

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

const metricsBlock = `/** 캔버스 노드 카드: 상·하 포트 띠 + 이미지 간격(배선·히트박스와 동일) */
const NODE_PORT_STRIP_H = 18
const NODE_IMG_GAP = 4
const NODE_PORT_OUTSET = 8

function getNodeCardMetrics(node, dev) {
  const { w, h } = getNodeCanvasSize(dev, node)
  const halfW = w / 2
  const totalH = NODE_PORT_STRIP_H * 2 + NODE_IMG_GAP * 2 + h
  const center = { x: node.x, y: node.y }
  const cardTop = center.y - totalH / 2
  const cardBottom = center.y + totalH / 2
  const imageTop = cardTop + NODE_PORT_STRIP_H + NODE_IMG_GAP
  const imageBottom = imageTop + h
  const TOP_Y = imageTop - NODE_PORT_OUTSET
  const BOT_Y = imageBottom + NODE_PORT_OUTSET
  return { w, h, halfW, totalH, cardTop, cardBottom, imageTop, imageBottom, TOP_Y, BOT_Y, center }
}

`

if (!content.includes('function getNodeCardMetrics')) {
  content = content.replace(
    '/** 양방향: 첫 세그먼트에 수직으로 띄운 평행선 (참고 이미지와 유사) */',
    metricsBlock + '/** 양방향: 첫 세그먼트에 수직으로 띄운 평행선 (참고 이미지와 유사) */',
  )
}

fs.writeFileSync(appPath, content, 'utf8')
console.log('post-recover R1156 OK, lines:', content.split('\n').length)
