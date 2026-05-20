import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import html2canvas from 'html2canvas'
import RecordRTC from 'recordrtc'
import {
  Activity,
  Box,
  Cable,
  CircleDot,
  Pause,
  Percent,
  Play,
  Router,
  SkipBack,
  SkipForward,
  Square,
  Undo2,
  Redo2,
  Share2,
  Timer,
  Zap,
} from 'lucide-react'

const LS_DEVICES_KEY = 'network-visualizer-devices-v1'
const LS_TOPOLOGY_KEY = 'network-visualizer-topology-v2'
const TOPOLOGY_VERSION = 2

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
}

function buildLinkPathFromAnchors(aSeg, bSeg, isDuplex, lane) {
  const a0 = aSeg?.a
  const a1 = aSeg?.b ?? a0
  const b0 = bSeg?.a
  const b1 = bSeg?.b ?? b0
  if (!a0 || !a1 || !b0 || !b1) return null

  if (isDuplex) {
    const spine = duplexManhattanSpine(a1, b1)
    const shifted = shiftPathByLane(spine, lane)
    const oriented = orientPolylineToward(shifted, a1)
    return dedupePolylinePoints([a0, a1, ...oriented.slice(1, -1), b1, b0])
  }

  const mid = manhattanPolyline(a1, b1)
  return dedupePolylinePoints([a0, a1, ...mid.slice(1, -1), b1, b0])
}

function buildRoutedLinkPath(aSeg, bSeg, isDuplex, lane) {
  const a0 = aSeg.a
  const a1 = aSeg.b ?? aSeg.a
  const b1 = bSeg.b ?? bSeg.a
  const b0 = bSeg.a
  const spine = isDuplex ? duplexManhattanSpine(a1, b1) : manhattanPolyline(a1, b1)
  const mid = lane != null ? shiftPathByLane(spine, lane) : spine
  const out = [a0, a1, ...mid.slice(1, -1), b1, b0].filter(Boolean)
  return dedupePolylinePoints(out)
}

/** 캔버스에 처음 올릴 때 기본 포트(3) — M1은 양방향으로 활성 */
const DEFAULT_NODE_PORT_TEMPLATE = [
  { mode: 'duplex_upper', mirrorSourcePort: 1, connectionSourcePort: 1 },
  { mode: 'duplex_upper', mirrorSourcePort: 1, connectionSourcePort: 1 },
  { mode: 'disabled', mirrorSourcePort: 1, connectionSourcePort: 1 },
]

const DEFAULT_PORT_UI_LABELS = ['M1', 'M2', 'C']
const FIXED_MGMT_SLOT_COUNT = 3
const EXTRA_PORT_PRESETS = [1, 2, 4, 8, 16, 32, 48]

/** 기본 3슬롯 다음부터 표시 번호 1, 2, 3… (슬롯 인덱스 3 → 1번) */
function defaultPortSlotLabel(index) {
  if (index < DEFAULT_PORT_UI_LABELS.length) return DEFAULT_PORT_UI_LABELS[index]
  const n = portNumberFromSlotIndex(index)
  return n != null ? `포트 ${n}번` : `포트 ${index + 1}번`
}

/** M1·M2 상장비 양방향, C 하장비 양방향 */
function defaultModeForFixedSlot(index) {
  return index === 2 ? 'duplex_lower' : 'duplex_upper'
}

function isFixedSlotActive(mode) {
  return migratePortMode(mode) !== 'disabled'
}

/** 예전 저장값(입력/출력/양방향) → 현재 모드 */
function migratePortMode(m) {
  const x = String(m ?? 'disabled')
  if (x === 'input' || x === 'output') return 'unidirectional'
  if (x === 'bidirectional') return 'duplex_upper'
  if (
    x === 'unidirectional' ||
    x === 'duplex_upper' ||
    x === 'duplex_lower' ||
    x === 'mirror' ||
    x === 'disabled'
  )
    return x
  return 'disabled'
}

/** 미러·하장비 양방향 → 캔버스 아래쪽 슬롯 (단방향·상장비는 위) */
function isBottomSidePortMode(m) {
  const x = migratePortMode(m)
  return x === 'mirror' || x === 'duplex_lower'
}

function isDuplexMode(mode) {
  return mode === 'duplex_upper' || mode === 'duplex_lower'
}

function clonePortsSnapshot(ports) {
  return (ports ?? []).map((p) => ({
    mode: migratePortMode(p.mode),
    mirrorSourcePort: p.mirrorSourcePort ?? 1,
    connectionSourcePort: p.connectionSourcePort ?? 1,
  }))
}

function portsConfigEqual(a, b) {
  const na = clonePortsSnapshot(a)
  const nb = clonePortsSnapshot(b)
  if (na.length !== nb.length) return false
  return na.every((d, i) => {
    const c = nb[i]
    if (d.mode !== c.mode) return false
    if (d.mode === 'mirror' && d.mirrorSourcePort !== c.mirrorSourcePort) return false
    if (isDuplexMode(d.mode) && d.connectionSourcePort !== c.connectionSourcePort) return false
    return true
  })
}

/** 슬롯 3번째(인덱스 3)부터 표시 번호 1, 2, 3… */
function portNumberFromSlotIndex(index) {
  if (index < 3) return null
  return index - 2
}

function slotIndexFromPortNumber(n) {
  return n + 2
}

/** 참고 레이아웃: 1·5·홀수(7+) 상단, 2–4·짝수(6+) 하단 */
function isTopRowPortNumber(n) {
  if (n >= 2 && n <= 4) return false
  if (n === 1 || n === 5) return true
  if (n >= 6) return n % 2 === 1
  return true
}

/** 그림 기준 기본 역할: 1·5 상장비, 2–4 하장비, 6–22 미연결(비활성 표시) */
function defaultModeForPortNumber(n) {
  if (n === 1 || n === 5) return 'duplex_upper'
  if (n >= 2 && n <= 4) return 'duplex_lower'
  if (n >= 6) return 'disabled'
  return 'disabled'
}

function defaultPortSlotEntry(portNumber) {
  const mode = defaultModeForPortNumber(portNumber)
  return {
    mode,
    mirrorSourcePort: 1,
    connectionSourcePort: 1,
  }
}

function resizePortsArray(prev, targetLen) {
  const next = prev.slice(0, targetLen)
  while (next.length < targetLen) {
    const i = next.length
    if (i < DEFAULT_NODE_PORT_TEMPLATE.length) {
      next.push({ ...DEFAULT_NODE_PORT_TEMPLATE[i] })
    } else {
      const pn = portNumberFromSlotIndex(i)
      next.push(pn != null ? defaultPortSlotEntry(pn) : { mode: 'disabled', mirrorSourcePort: 1, connectionSourcePort: 1 })
    }
  }
  return next
}

/** 캔버스 배지 표시 — 비활성도 흐리게 표시(사라지지 않음) */
function portBadgeShouldShow(index, portsCount, mode) {
  if (index >= portsCount) return false
  if (index < FIXED_MGMT_SLOT_COUNT) return true
  const n = portNumberFromSlotIndex(index)
  if (n == null) return migratePortMode(mode) !== 'disabled'
  if (n >= 1) return true
  return migratePortMode(mode) !== 'disabled'
}

/** 상·하 줄 중 더 많은 포트 수 + 가용 폭으로 배지·간격 산출 */
function getPortBadgeLayout(node, portsCount, dev) {
  const { halfW, center } = getNodeCardMetrics(node, dev)
  const imgLeft = center.x - halfW
  const imgRight = center.x + halfW
  const slotMode = (idx) => migratePortMode(node?.ports?.[idx]?.mode)
  const showAt = (idx) => portBadgeShouldShow(idx, portsCount, slotMode(idx))

  const mgmt = [0, 1].filter((i) => i < portsCount)
  const MGMT_GAP = 6
  const MGMT_INSET_RIGHT = 14
  const IMG_INSET = 10
  const BASE_BADGE = 24
  const BASE_STEP = 28
  const MIN_BADGE = 13
  const MIN_STEP = 14
  const MIN_FONT = 7

  const mgmtW = mgmt.length > 0 ? BASE_BADGE + (mgmt.length - 1) * (BASE_BADGE + MGMT_GAP) : 0
  const rowSpan = Math.max(BASE_BADGE, imgRight - imgLeft - IMG_INSET * 2 - MGMT_INSET_RIGHT - mgmtW)

  let topCount = 0
  let botCount = 0
  for (let i = 3; i < portsCount; i++) {
    if (!showAt(i)) continue
    const n = portNumberFromSlotIndex(i)
    if (n == null) continue
    if (n === 1 || n === 5 || (n >= 6 && n % 2 === 1)) topCount++
    else botCount++
  }
  const maxInRow = Math.max(topCount, botCount, 1)
  const naturalW = BASE_STEP * Math.max(0, maxInRow - 1) + BASE_BADGE

  if (naturalW <= rowSpan) {
    return { badgePx: BASE_BADGE, portStep: BASE_STEP, fontPx: 10, mgmtW, MGMT_GAP, MGMT_INSET_RIGHT, IMG_INSET }
  }

  const scale = rowSpan / naturalW
  const badgePx = Math.max(MIN_BADGE, Math.round(BASE_BADGE * scale))
  const portStep =
    maxInRow <= 1 ? badgePx : Math.max(MIN_STEP, Math.floor((rowSpan - badgePx) / (maxInRow - 1)))
  const fontPx = Math.max(MIN_FONT, Math.round(10 * scale))
  return { badgePx, portStep, fontPx, mgmtW, MGMT_GAP, MGMT_INSET_RIGHT, IMG_INSET }
}

/** 그림 색상: 1·5·M1·M2=상단(청), 2–4=하단(연회), 6+=미연결(진회) — 설정 모드는 연결된 경우 우선 */
function canvasPortBadgeTone(index, mode) {
  const m = migratePortMode(mode)
  if (index === 0 || index === 1) {
    return 'border-sky-600 bg-sky-500 text-white shadow-sm'
  }
  const n = portNumberFromSlotIndex(index)
  if (n === 1 || n === 5) {
    return 'border-sky-600 bg-sky-500 text-white shadow-sm'
  }
  if (n >= 2 && n <= 4) {
    return 'border-slate-400 bg-slate-200 text-slate-800 shadow-sm'
  }
  if (n >= 6) {
    if (m === 'disabled') {
      return 'border-slate-600 bg-slate-500 text-slate-100 shadow-sm'
    }
    return canvasPortToneClass(mode)
  }
  if (index === 2) return canvasPortToneClass(mode)
  return canvasPortToneClass(mode)
}

function portHandleLabel(node, portsCount, index) {
  if (index === 0) return 'M1'
  if (index === 1) return 'M2'
  if (index === 2) return 'C'
  const n = portNumberFromSlotIndex(index)
  if (n != null) return `포트 ${n}번`
  return `P${index + 1}`
}
/** 캔버스 노드 표시 배율(등록 원본 기준) — 기본 200%=2, 최대 600%=6 */
const NODE_DISPLAY_SCALE_MIN = 0.25
const NODE_DISPLAY_SCALE_MAX = 6
const NODE_DISPLAY_SCALE_DEFAULT = 1
/** 배율 적용 후 단변 최대(px) — 등록 최대 1600 × 최대 배율 6 */
const NODE_CANVAS_PX_MAX = 9600

/** 캔버스 장비명 — 표시·편집 동일(크기·색·흰 테두리 2pt) */
const CANVAS_DEVICE_NAME_TEXT_CLASS = 'font-semibold text-black'
const CANVAS_DEVICE_NAME_TEXT_STYLE = {
  fontSize: 'calc(22px + 5pt - 3pt - 2pt)',
  WebkitTextStroke: '2pt #fff',
  paintOrder: 'stroke fill',
}

function uid() {
  return globalThis.crypto?.randomUUID?.() ?? `id_${Date.now()}_${Math.random().toString(16).slice(2)}`
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function nodePortCount(node) {
  const c = node?.ports?.length ?? 0
  return Math.max(1, c)
}

/** 노드의 한 포트에 연결된 링크 트래픽 가중치 합(듀플렉스는 pairId당 1회만 집계) */
function portLinkTrafficSum(nodeId, portIdx, links) {
  const seen = new Set()
  let s = 0
  for (const lk of links) {
    const hit =
      (lk.from.nodeId === nodeId && lk.from.portIndex === portIdx) ||
      (lk.to.nodeId === nodeId && lk.to.portIndex === portIdx)
    if (!hit) continue
    const key = lk.pairId != null && String(lk.pairId).length ? `pair:${lk.pairId}` : lk.id
    if (seen.has(key)) continue
    seen.add(key)
    s += clamp(Number(lk.traffic ?? 1), 0.2, 5)
  }
  return s
}

/**
 * 미러가 따라갈 소스 포트의 "유입" 트래픽 가중치.
 * - 단방향: 링크의 to가 (노드, srcIdx)일 때(먼저 찍은 포트→다음 포트 방향의 수신측).
 * - 상장비 양방향: 링크 상대가 이 노드보다 위(y 작음)일 때만 전체 트래픽(케이블에서 위로 내려옴).
 * - 하장비 양방향: 상대가 아래일 때만.
 * - 위·아래 판별이 어려우면(가로 배치) 링크가 있으면 약한 가중치로 폴백.
 */
function portIngressTrafficForMirror(node, srcIdx, links, nMap) {
  if (!node) return 0
  const portsCount = nodePortCount(node)
  if (srcIdx < 0 || srcIdx >= portsCount) return 0
  const sm = migratePortMode(node.ports?.[srcIdx]?.mode)

  const seenPair = new Set()
  let ingress = 0
  let anyLink = 0

  for (const lk of links) {
    const hit =
      (lk.from.nodeId === node.id && lk.from.portIndex === srcIdx) ||
      (lk.to.nodeId === node.id && lk.to.portIndex === srcIdx)
    if (!hit) continue

    const key = lk.pairId != null && String(lk.pairId).length ? `pair:${lk.pairId}` : lk.id
    const tr = clamp(Number(lk.traffic ?? 1), 0.2, 5)
    if (!seenPair.has(`any:${key}`)) {
      seenPair.add(`any:${key}`)
      anyLink += tr
    }

    const otherId = lk.from.nodeId === node.id ? lk.to.nodeId : lk.from.nodeId
    const other = nMap.get(otherId)
    let counts = false
    if (lk.pairId != null) {
      if (!other) counts = true
      else if (sm === 'duplex_upper') counts = other.y < node.y - 8
      else if (sm === 'duplex_lower') counts = other.y > node.y + 8
      else counts = true
    } else {
      counts = lk.to.nodeId === node.id && lk.to.portIndex === srcIdx
    }

    if (counts && !seenPair.has(`in:${key}`)) {
      seenPair.add(`in:${key}`)
      ingress += tr
    }
  }

  if (ingress > 1e-9) return ingress
  if (anyLink > 1e-9 && (sm === 'duplex_upper' || sm === 'duplex_lower')) return anyLink * 0.42
  return 0
}

/**
 * 미러 출구(링크 입자·노란 스텁): 소스 포트 유입을 우선하되,
 * 설정한 소스 포트의 "유입"이 있을 때만 표시(소스 포트 기반 경로 검증용).
 */
function mirrorEndpointSpawnFactor(node, portIdx, links, nMap) {
  if (!node) return 1
  const mode = migratePortMode(node.ports?.[portIdx]?.mode)
  if (mode !== 'mirror') return 1
  const portsCount = nodePortCount(node)
  const srcIdx = clamp(Number(node.ports?.[portIdx]?.mirrorSourcePort ?? 1) - 1, 0, portsCount - 1)
  if (srcIdx === portIdx) return 0
  const strict = portIngressTrafficForMirror(node, srcIdx, links, nMap)
  if (strict <= 1e-9) return 0
  return Math.min(1.35, strict / 3.2)
}

/** 상·하장비 양방향: 지정한 소스 포트의 링크·유입을 따라 입자·케이블 밀도 가중 */
function duplexEndpointSpawnFactor(node, portIdx, links, nMap) {
  const mode = migratePortMode(node?.ports?.[portIdx]?.mode)
  if (mode !== 'duplex_upper' && mode !== 'duplex_lower') return 1
  const portsCount = nodePortCount(node)
  const srcIdx = clamp(Number(node.ports?.[portIdx]?.connectionSourcePort ?? 1) - 1, 0, portsCount - 1)
  if (srcIdx === portIdx) return 0
  const strict = portIngressTrafficForMirror(node, srcIdx, links, nMap)
  if (strict <= 1e-9) return 0
  return Math.min(1.35, strict / 3.2)
}

function linkEndpointSpawnBoost(node, portIdx, links, nMap) {
  return (
    mirrorEndpointSpawnFactor(node, portIdx, links, nMap) *
    duplexEndpointSpawnFactor(node, portIdx, links, nMap)
  )
}

/** 등록 이미지의 표시 크기(px) — 없으면 72 */
function getDeviceDisplaySize(d) {
  const w = clamp(Number(d?.displayWidth) || 72, 24, 1600)
  const h = clamp(Number(d?.displayHeight) || 72, 24, 1600)
  return { w, h }
}

/** 캔버스 노드 배율(등록 원본 대비) — 미설정 1 */
function getNodeCanvasScale(node) {
  const raw = Number(node?.displayScale)
  const base = Number.isFinite(raw) ? raw : NODE_DISPLAY_SCALE_DEFAULT
  return clamp(base, NODE_DISPLAY_SCALE_MIN, NODE_DISPLAY_SCALE_MAX)
}

/** 캔버스에 실제로 그릴 장비 박스 크기 */
function getNodeCanvasSize(d, node) {
  const { w, h } = getDeviceDisplaySize(d)
  const s = getNodeCanvasScale(node)
  return {
    w: clamp(w * s, 16, NODE_CANVAS_PX_MAX),
    h: clamp(h * s, 16, NODE_CANVAS_PX_MAX),
  }
}

/** 캔버스 노드 카드: 상·하 포트 띠 + 이미지 간격(배선·히트박스와 동일) */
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

/** 양방향: 첫 세그먼트에 수직으로 띄운 평행선 (참고 이미지와 유사) */
function shiftPathByLane(path, lane) {
  if (lane == null) return path
  const sep = 10.5
  if (path.length < 2) return path.map((p) => ({ ...p }))
  const ux = path[1].x - path[0].x
  const uy = path[1].y - path[0].y
  let ox = 0
  let oy = 0
  if (Math.abs(ux) >= Math.abs(uy)) {
    oy = (lane === 1 ? 1 : -1) * sep
  } else {
    ox = (lane === 1 ? 1 : -1) * sep
  }
  return path.map((p) => ({ x: p.x + ox, y: p.y + oy }))
}

/** 화면 기준: 아래로 흐름(+) → 청색, 위로(-) → 적색 (수평은 dx 부호로 구분) */
function linkPaletteByFlow(p0, p1) {
  const dy = p1.y - p0.y
  const dx = p1.x - p0.x
  const downish = dy > 0.5 || (Math.abs(dy) <= 0.5 && dx > 0.5)
  if (downish) {
    return {
      strokeMuted: 'rgba(70,150,215,0.42)',
      strokeMain: 'rgba(90,195,255,0.68)',
      strokeHi: 'rgba(140,220,255,0.92)',
      glow: 'rgba(60,170,255,0.95)',
      fill: 'rgba(175,235,255,0.98)',
      halo: 'rgba(160,220,255,0.24)',
    }
  }
  return {
    strokeMuted: 'rgba(210,80,95,0.4)',
    strokeMain: 'rgba(255,105,115,0.65)',
    strokeHi: 'rgba(255,160,165,0.92)',
    glow: 'rgba(255,85,95,0.92)',
    fill: 'rgba(255,205,210,0.98)',
    halo: 'rgba(255,190,195,0.24)',
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

/** 장비 중심 기준 포트 앵커 — 상단장비(위)·하단장비(아래)·미확정(홀/짝 분리)·M1/M2(이미지 안쪽 우측) */
function getPortAnchors(node, portsCount, dev) {
  const { halfW, TOP_Y, BOT_Y, center } = getNodeCardMetrics(node, dev)
  const stub = 0
  const anchors = new Array(portsCount).fill(null)
  const imgLeft = center.x - halfW
  const imgRight = center.x + halfW

  const slotMode = (idx) => migratePortMode(node?.ports?.[idx]?.mode)
  const showAt = (idx) => portBadgeShouldShow(idx, portsCount, slotMode(idx))

  const { badgePx, portStep, mgmtW, MGMT_GAP, MGMT_INSET_RIGHT, IMG_INSET } = getPortBadgeLayout(
    node,
    portsCount,
    dev,
  )

  const anchorAt = (idx, x, y) => {
    anchors[idx] = {
      a: { x, y },
      b: { x, y: y + (y < center.y ? -stub : stub) },
    }
  }

  const placeRowFixedStep = (items, y, xStart, xEnd) => {
    const list = [...items].sort((a, b) => a.n - b.n)
    if (!list.length) return
    let x = xStart
    for (let k = 0; k < list.length; k++) {
      if (k > 0) x += portStep
      if (x > xEnd) x = xEnd
      anchorAt(list[k].index, x, y)
    }
  }

  const topRow = []
  const botRow = []
  for (let i = 3; i < portsCount; i++) {
    if (!showAt(i)) continue
    const n = portNumberFromSlotIndex(i)
    if (n == null) continue
    const item = { index: i, n }
    if (n === 1 || n === 5) topRow.push(item)
    else if (n >= 2 && n <= 4) botRow.push(item)
    else if (n >= 6) {
      if (n % 2 === 1) topRow.push(item)
      else botRow.push(item)
    }
  }

  const mgmt = [0, 1].filter((i) => i < portsCount)
  const mgmtWActual = mgmt.length > 0 ? badgePx + (mgmt.length - 1) * (badgePx + MGMT_GAP) : 0
  const rowX0 = imgLeft + IMG_INSET + badgePx / 2
  const rowXEnd = imgRight - MGMT_INSET_RIGHT - mgmtWActual - badgePx / 2

  placeRowFixedStep(topRow, TOP_Y, rowX0, rowXEnd)
  placeRowFixedStep(botRow, BOT_Y, rowX0, rowXEnd)

  if (mgmt.length === 2) {
    const xM2 = imgRight - MGMT_INSET_RIGHT - badgePx / 2
    const xM1 = xM2 - (badgePx + MGMT_GAP)
    anchorAt(0, xM1, TOP_Y)
    anchorAt(1, xM2, TOP_Y)
  } else if (mgmt.length === 1) {
    anchorAt(mgmt[0], imgRight - MGMT_INSET_RIGHT - badgePx / 2, TOP_Y)
  }

  if (portsCount > 2) {
    let xC = imgRight - MGMT_INSET_RIGHT - badgePx / 2
    if (anchors[0]?.a && anchors[1]?.a) {
      xC = (anchors[0].a.x + anchors[1].a.x) / 2
    } else if (anchors[0]?.a) {
      xC = anchors[0].a.x
    }
    anchorAt(2, xC, BOT_Y)
  }

  return anchors
}

function portCanvasBadgeLabel(i) {
  if (i === 0) return 'M1'
  if (i === 1) return 'M2'
  if (i === 2) return 'C'
  const n = portNumberFromSlotIndex(i)
  return n != null ? String(n) : String(i)
}

function portCanvasBadgeNumber(i) {
  return i < 3 ? i + 1 : i - 2
}

/** 캔버스 포트 원 색 — 상장비·단방향(청/적 계열), 하장비(회색), 미러(황색) */
function canvasPortToneClass(mode) {
  const m = migratePortMode(mode)
  if (m === 'duplex_upper') return 'border-sky-600 bg-sky-500 text-white shadow-sm'
  if (m === 'unidirectional') return 'border-rose-600 bg-rose-500 text-white shadow-sm'
  if (m === 'duplex_lower') return 'border-slate-500 bg-slate-300 text-slate-900 shadow-sm'
  if (m === 'mirror') return 'border-amber-600 bg-amber-300 text-amber-950 shadow-sm'
  return 'border-slate-400 bg-slate-200 text-slate-800'
}

/** 직교(맨해튼) 경로 — EveryCircuit 스타일 배선 */
function manhattanPolyline(a, b) {
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    return [a, { x: b.x, y: a.y }, b]
  }
  return [a, { x: a.x, y: b.y }, b]
}

function lexOrderedEndpoints(a, b) {
  if (b.y < a.y - 1e-6) return [b, a]
  if (b.y > a.y + 1e-6) return [a, b]
  return b.x < a.x ? [b, a] : [a, b]
}

/**
 * 양방향(듀플렉스): 두 포트를 잇는 맨해튼 **한 가지 꺾임**만 사용.
 * 정·역 링크가 각각 manhattanPolyline을 쓰면 서로 다른 코너를 고르는 바람에 사각 루프가 생기므로,
 * 먼저 끝점을 (위→아래, 좌→우)로 정렬한 뒤 한 스파인만 만든다.
 */
function duplexManhattanSpine(pa, pb) {
  const [L, R] = lexOrderedEndpoints(pa, pb)
  const dx = R.x - L.x
  const dy = R.y - L.y
  if (Math.abs(dx) >= Math.abs(dy)) {
    return [L, { x: R.x, y: L.y }, R]
  }
  return [L, { x: L.x, y: R.y }, R]
}

/** polyline을 from 앵커 쪽에서 시작하도록 뒤집기(같은 기하, 반대 진행) */
function orientPolylineToward(poly, fromPt) {
  if (poly.length < 2) return poly.map((p) => ({ ...p }))
  const a = poly[0]
  const z = poly[poly.length - 1]
  const da = Math.hypot(fromPt.x - a.x, fromPt.y - a.y)
  const dz = Math.hypot(fromPt.x - z.x, fromPt.y - z.y)
  return da <= dz ? poly.map((p) => ({ ...p })) : poly.slice().reverse().map((p) => ({ ...p }))
}

function polylineLength(pts) {
  let L = 0
  for (let i = 1; i < pts.length; i++) {
    L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  return L
}

/** 인접 중복·공선 점 제거 */
function dedupePolylinePoints(pts) {
  if (!pts?.length) return []
  const out = [{ x: pts[0].x, y: pts[0].y }]
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]
    if (!p) continue
    const last = out[out.length - 1]
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1e-6) continue
    if (out.length >= 2) {
      const prev = out[out.length - 2]
      const collinear =
        (Math.abs(prev.x - last.x) < 1e-6 && Math.abs(last.x - p.x) < 1e-6) ||
        (Math.abs(prev.y - last.y) < 1e-6 && Math.abs(last.y - p.y) < 1e-6)
      if (collinear) {
        out[out.length - 1] = { x: p.x, y: p.y }
        continue
      }
    }
    out.push({ x: p.x, y: p.y })
  }
  return out.length >= 2 ? out : out.length === 1 ? [...out, { ...out[0] }] : out
}

function pointOnPolyline(pts, t) {
  if (!pts?.length) return { x: 0, y: 0 }
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y }
  const L = polylineLength(pts)
  if (L < 1e-6) return { x: pts[0].x, y: pts[0].y }
  let d = clamp(t, 0, 1) * L
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1]
    const p1 = pts[i]
    const seg = Math.hypot(p1.x - p0.x, p1.y - p0.y)
    if (d <= seg + 1e-6 || i === pts.length - 1) {
      const u = seg < 1e-6 ? 1 : d / seg
      return {
        x: p0.x + (p1.x - p0.x) * u,
        y: p0.y + (p1.y - p0.y) * u,
      }
    }
    d -= seg
  }
  return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y }
}

function roundToGrid(v, step = 24) {
  return Math.round(v / step) * step
}

function laneOffsetPx(lane, sep) {
  const L = Math.max(0, Math.floor(Number(lane) || 0))
  if (L === 0) return 0
  const mag = Math.ceil(L / 2)
  const sign = L % 2 === 1 ? -1 : 1
  return sign * mag * sep
}

/** 수평 트렁크 Y: 레인마다 단조로 벌림(포트 8이 7보다 위에 오도록 등) */
function linearLaneTrunkYOffset(lane, sep) {
  return Math.max(0, Math.floor(Number(lane) || 0)) * sep
}

// 단방향(비-듀플렉스) 링크 겹침 완화용: 꺾임을 1회 더 늘려 트랙을 경유
function routedPolyline(a, b, laneIndex, sepPx) {
  const off = laneOffsetPx(laneIndex, sepPx)
  const midX = roundToGrid((a.x + b.x) / 2, 24) + off
  const midY = roundToGrid((a.y + b.y) / 2, 24) - off
  const pts = [a, { x: a.x, y: midY }, { x: midX, y: midY }, { x: midX, y: b.y }, b]
  return dedupePolylinePoints(pts)
}

// 듀플렉스(양방향)용: 정/역이 항상 같은 스파인(기하)을 공유하도록 정렬된 끝점으로 스파인을 만든다.
function duplexRoutedSpine(pa, pb, laneIndex, sepPx) {
  const [L, R] = lexOrderedEndpoints(pa, pb)
  const off = laneOffsetPx(laneIndex, sepPx)
  const midX = roundToGrid((L.x + R.x) / 2, 24) + off
  const midY = roundToGrid((L.y + R.y) / 2, 24) - off
  const pts = [L, { x: L.x, y: midY }, { x: midX, y: midY }, { x: midX, y: R.y }, R]
  return dedupePolylinePoints(pts)
}

/** 링크 배선용: 모든 장비 박스·포트(앵커) — 엔드포인트 장비는 세그먼트별로 히트 검사에서만 예외 */
function buildGlobalRoutingStatic(nMap, deviceById) {
  const deviceRects = []
  const portCircles = []
  for (const node of nMap.values()) {
    const dev = deviceById.get(node.deviceId)
    if (!dev) continue
    const m = getNodeCardMetrics(node, dev)
    const pad = 10
    deviceRects.push({
      nodeId: node.id,
      left: node.x - m.w / 2 - pad,
      right: node.x + m.w / 2 + pad,
      top: m.cardTop - pad,
      bottom: m.cardBottom + pad,
    })
    const nPorts = nodePortCount(node)
    const anchors = getPortAnchors(node, nPorts, dev)
    for (let i = 0; i < nPorts; i++) {
      const pt = anchors[i]?.a
      if (!pt) continue
      portCircles.push({ nodeId: node.id, portIndex: i, cx: pt.x, cy: pt.y, r: 16 })
    }
  }
  return { deviceRects, portCircles }
}

function routingObstaclesForEndpoints(staticBuilt, fromEp, toEp) {
  return {
    rects: staticBuilt.deviceRects,
    circles: staticBuilt.portCircles.filter(
      (c) =>
        !(c.nodeId === fromEp.nodeId && c.portIndex === fromEp.portIndex) &&
        !(c.nodeId === toEp.nodeId && c.portIndex === toEp.portIndex),
    ),
  }
}

/** 출발/도착 첫·끝 선분: 수직이거나 좌우(side) 포트의 짧은 수평 스텁일 때만 해당 노드 박스 무시 */
function endpointRectSkipForSegment(ep, endMeta, segIndex, lastSegIndex, ax, ay, bx, by, rectNodeId) {
  if (!ep) return false
  const vertical = Math.abs(ax - bx) < 1.5
  const horizontal = Math.abs(ay - by) < 1.5
  if (segIndex === 0 && rectNodeId === ep.fromNodeId) {
    if (vertical) return true
    if (horizontal && endMeta?.length >= 1) {
      const b0 = portVerticalBand(endMeta[0].node, endMeta[0].dev, endMeta[0].pt.y)
      return b0 === 'side'
    }
    return false
  }
  if (segIndex === lastSegIndex && rectNodeId === ep.toNodeId) {
    if (vertical) return true
    if (horizontal && endMeta?.length >= 2) {
      const b1 = portVerticalBand(endMeta[1].node, endMeta[1].dev, endMeta[1].pt.y)
      return b1 === 'side'
    }
    return false
  }
  return false
}

/** 수직·수평 선분과 축정렬 사각형 교차 */
function orthoSegmentHitsRect(ax, ay, bx, by, L, T, R, B) {
  const left = Math.min(L, R)
  const right = Math.max(L, R)
  const top = Math.min(T, B)
  const bottom = Math.max(T, B)
  if (Math.abs(ax - bx) < 1e-6) {
    const x = ax
    const y0 = Math.min(ay, by)
    const y1 = Math.max(ay, by)
    if (x < left || x > right) return false
    if (y1 < top || y0 > bottom) return false
    return true
  }
  if (Math.abs(ay - by) < 1e-6) {
    const y = ay
    const x0 = Math.min(ax, bx)
    const x1 = Math.max(ax, bx)
    if (y < top || y > bottom) return false
    if (x1 < left || x0 > right) return false
    return true
  }
  return false
}

function distSqPointToOrthoSegment(px, py, ax, ay, bx, by) {
  if (Math.abs(ax - bx) < 1e-6) {
    const t = clamp((py - ay) / ((by - ay) || 1), 0, 1)
    const qx = ax
    const qy = ay + t * (by - ay)
    const dx = px - qx
    const dy = py - qy
    return dx * dx + dy * dy
  }
  const t = clamp((px - ax) / ((bx - ax) || 1), 0, 1)
  const qx = ax + t * (bx - ax)
  const qy = ay
  const dx = px - qx
  const dy = py - qy
  return dx * dx + dy * dy
}

function orthoSegmentHitsCircle(ax, ay, bx, by, cx, cy, r) {
  return distSqPointToOrthoSegment(cx, cy, ax, ay, bx, by) <= r * r + 1e-6
}

function polylineHitsRoutingObstacles(pts, obs, ep, endMeta) {
  if (!pts || pts.length < 2) return false
  const lastI = pts.length - 2
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x
    const ay = pts[i].y
    const bx = pts[i + 1].x
    const by = pts[i + 1].y
    for (const r of obs.rects) {
      if (endpointRectSkipForSegment(ep, endMeta, i, lastI, ax, ay, bx, by, r.nodeId)) continue
      if (orthoSegmentHitsRect(ax, ay, bx, by, r.left, r.top, r.right, r.bottom)) return true
    }
    for (const c of obs.circles) {
      if (orthoSegmentHitsCircle(ax, ay, bx, by, c.cx, c.cy, c.r)) return true
    }
  }
  return false
}

/** 앵커 y 기준: 이미지 하단 띠 / 상단 띠 / 좌우(M1·M2 등) */
function portVerticalBand(node, dev, ay) {
  const m = getNodeCardMetrics(node, dev)
  if (ay >= m.imageBottom - 3) return 'bottom'
  if (ay <= m.imageTop + 3) return 'top'
  return 'side'
}

/**
 * 상·하단 포트: 스키매틱처럼 장비에 수직으로 꽂히게(첫·마지막 이음은 수직).
 * 좌우(side) 포트는 기존처럼 방향만 제한.
 */
function polylineRespectsPortVerticalBias(pts, endMeta) {
  if (!endMeta || endMeta.length < 2 || pts.length < 2) return true
  const e0 = endMeta[0]
  const e1 = endMeta[1]
  const p0 = e0.pt
  const q = pts[1]
  const b0 = portVerticalBand(e0.node, e0.dev, p0.y)
  if (b0 === 'bottom' && Math.abs(q.x - p0.x) < 1.5 && q.y < p0.y - 0.5) return false
  if (b0 === 'top' && Math.abs(q.x - p0.x) < 1.5 && q.y > p0.y + 0.5) return false
  if ((b0 === 'bottom' || b0 === 'top') && Math.abs(q.x - p0.x) > 2.5) return false

  const pz = e1.pt
  const prev = pts[pts.length - 2]
  const b1 = portVerticalBand(e1.node, e1.dev, pz.y)
  if (b1 === 'bottom' && Math.abs(prev.x - pz.x) < 1.5 && prev.y > pz.y + 0.5) return false
  if (b1 === 'top' && Math.abs(prev.x - pz.x) < 1.5 && prev.y < pz.y - 0.5) return false
  if ((b1 === 'bottom' || b1 === 'top') && Math.abs(prev.x - pz.x) > 2.5) return false
  return true
}

function uTrunkPolylineBelow(L, R, nL, dL, nR, dR, extra = 22, laneDy = 0) {
  const mL = getNodeCardMetrics(nL, dL)
  const mR = getNodeCardMetrics(nR, dR)
  const yt = Math.max(L.y, R.y, mL.cardBottom, mR.cardBottom) + extra + laneDy
  return [L, { x: L.x, y: yt }, { x: R.x, y: yt }, R]
}

function uTrunkPolylineAbove(L, R, nL, dL, nR, dR, extra = 22, laneDy = 0) {
  const mL = getNodeCardMetrics(nL, dL)
  const mR = getNodeCardMetrics(nR, dR)
  const yt = Math.min(L.y, R.y, mL.cardTop, mR.cardTop) - extra - laneDy
  return [L, { x: L.x, y: yt }, { x: R.x, y: yt }, R]
}

function iySearchOrder(endMeta, a, b, span = 10) {
  const out = []
  if (endMeta?.length === 2) {
    const bL = portVerticalBand(endMeta[0].node, endMeta[0].dev, a.y)
    const bR = portVerticalBand(endMeta[1].node, endMeta[1].dev, b.y)
    if (bL === 'bottom' && bR === 'bottom') {
      for (let iy = 0; iy <= 14; iy++) out.push(iy)
      for (let iy = -1; iy >= -span; iy--) out.push(iy)
      return out
    }
    if (bL === 'top' && bR === 'top') {
      for (let iy = 0; iy >= -14; iy--) out.push(iy)
      for (let iy = 1; iy <= span; iy++) out.push(iy)
      return out
    }
  }
  for (let iy = -span; iy <= span; iy++) out.push(iy)
  return out
}

/** Z형 수평 트렁크 Y 후보: 행 사이 거터 우선, 그다음 중점·격자 스윕 */
function zTrunkYCandidateList(endMeta, a, b, gx, off) {
  const out = []
  const seen = new Set()
  const push = (rawY) => {
    const y = roundToGrid(rawY, gx) - off
    const k = Math.round(y * 4)
    if (seen.has(k)) return
    seen.add(k)
    out.push(y)
  }

  if (endMeta?.length === 2) {
    const m0 = getNodeCardMetrics(endMeta[0].node, endMeta[0].dev)
    const m1 = getNodeCardMetrics(endMeta[1].node, endMeta[1].dev)
    const b0 = portVerticalBand(endMeta[0].node, endMeta[0].dev, a.y)
    const b1 = portVerticalBand(endMeta[1].node, endMeta[1].dev, b.y)

    const lowTop = Math.max(m0.cardTop, m1.cardTop)
    const highBot = Math.min(m0.cardBottom, m1.cardBottom)
    if (lowTop > highBot + 18) push((lowTop + highBot) / 2)

    const lowEdge = Math.max(m0.cardBottom, m1.cardBottom, a.y, b.y)
    const hiEdge = Math.min(m0.cardTop, m1.cardTop, a.y, b.y)
    if (b0 === 'bottom' || b1 === 'bottom') {
      for (const d of [24, 36, 48, 60, 76, 96, 120, 144]) push(lowEdge + d)
    }
    if (b0 === 'top' || b1 === 'top') {
      for (const d of [24, 36, 48, 60, 76, 96, 120, 144]) push(hiEdge - d)
    }

    const cy = (m0.center.y + m1.center.y) / 2
    push(cy)
  }

  const baseMy = roundToGrid((a.y + b.y) / 2, gx) - off
  push(baseMy)
  const span = 16
  const iyList = endMeta?.length === 2 ? iySearchOrder(endMeta, a, b, span) : null
  if (iyList) {
    for (const iy of iyList) push(baseMy + iy * gx)
  } else {
    for (let iy = -span; iy <= span; iy++) push(baseMy + iy * gx)
  }
  return out
}

/** 직교 경로: 장비 회피, 상·하단은 수직 진출입, Z(2꺾임)→U→4꺾임 우회 순 */
function findClearRoutedPolyline(a, b, laneIndex, sepPx, obs, endMeta, preferredTrunkY) {
  const offX = laneOffsetPx(laneIndex, sepPx)
  const offY = linearLaneTrunkYOffset(laneIndex, sepPx)
  const gx = 24
  const baseMx = roundToGrid((a.x + b.x) / 2, gx) + offX
  const baseMy = roundToGrid((a.y + b.y) / 2, gx) - offY
  const ep =
    endMeta?.length === 2
      ? { fromNodeId: endMeta[0].node.id, toNodeId: endMeta[1].node.id }
      : null

  const busTrunkYs = () => {
    if (!endMeta || endMeta.length !== 2) return []
    const e0 = endMeta[0]
    const e1 = endMeta[1]
    const m0 = getNodeCardMetrics(e0.node, e0.dev)
    const m1 = getNodeCardMetrics(e1.node, e1.dev)
    const b0 = portVerticalBand(e0.node, e0.dev, a.y)
    const b1 = portVerticalBand(e1.node, e1.dev, b.y)

    // 아래/위 버스: 장비 박스 바깥으로 충분히 띄운 뒤 레인 오프셋 적용
    const belowY = Math.max(m0.cardBottom, m1.cardBottom, a.y, b.y) + 26 + offY
    const aboveY = Math.min(m0.cardTop, m1.cardTop, a.y, b.y) - 26 - offY

    // 어떤 띠에서 출발하는지에 따라 버스 우선순위 결정
    if (b0 === 'bottom' || b1 === 'bottom') return [belowY, aboveY]
    if (b0 === 'top' || b1 === 'top') return [aboveY, belowY]
    return [baseMy, belowY, aboveY]
  }

  const tryPath = (pts) => {
    const p = dedupePolylinePoints(pts)
    if (p.length < 2 || polylineHitsRoutingObstacles(p, obs, ep, endMeta)) return null
    if (endMeta && !polylineRespectsPortVerticalBias(p, endMeta)) return null
    return p
  }

  const tryObstacleOnly = (pts) => {
    const p = dedupePolylinePoints(pts)
    if (p.length < 2 || polylineHitsRoutingObstacles(p, obs, ep, endMeta)) return null
    return p
  }

  // 0) 사용자가 드래그로 지정한 수평 트렁크 Y 우선
  if (Number.isFinite(Number(preferredTrunkY))) {
    const yt = Number(preferredTrunkY)
    const pts = [a, { x: a.x, y: yt }, { x: b.x, y: yt }, b]
    // 수동 조정은 "보기 좋은 배선"이 목적이므로, 포트 바이어스 제약은 완화하고(장애물만 회피) 우선 반영
    const manualLoose = tryObstacleOnly(pts)
    if (manualLoose) return manualLoose
    const manualStrict = tryPath(pts)
    if (manualStrict) return manualStrict
  }

  // 1) 수평 "버스" 우선: 장비들 바깥의 고정 Y 트렁크로 수직 드롭 (아래 그림 스타일)
  for (const yt of busTrunkYs()) {
    const u = tryPath([a, { x: a.x, y: yt }, { x: b.x, y: yt }, b])
    if (u) return u
  }

  // 2) Z형 2꺾임 — 행 간 거터 우선 (수직→수평→수직)
  for (const my of zTrunkYCandidateList(endMeta, a, b, gx, offY)) {
    const z = tryPath([a, { x: a.x, y: my }, { x: b.x, y: my }, b])
    if (z) return z
  }

  // 3) 맨해튼 1꺾임 (주로 side 포트 또는 같은 x/y 정렬)
  for (const s of [tryPath([a, { x: a.x, y: b.y }, b]), tryPath([a, { x: b.x, y: a.y }, b])]) {
    if (s) return s
  }

  // 4) 4꺾임 — 두 수평 레일 + 수직 끝(상·하단 수직 진입 유지, 장애물 우회)
  const my2 = roundToGrid(b.y, gx) - offY
  const mxSpiral = []
  for (let ring = 0; ring <= 18; ring++) {
    if (ring === 0) mxSpiral.push(baseMx)
    else {
      mxSpiral.push(baseMx - ring * gx, baseMx + ring * gx)
    }
  }
  const yDetour = zTrunkYCandidateList(endMeta, a, b, gx, offY).slice(0, 32)
  for (const my1 of yDetour) {
    for (const mx of mxSpiral) {
      const d = tryPath([
        a,
        { x: a.x, y: my1 },
        { x: mx, y: my1 },
        { x: mx, y: my2 },
        { x: b.x, y: my2 },
        b,
      ])
      if (d) return d
    }
  }

  return (
    tryObstacleOnly([a, { x: a.x, y: baseMy }, { x: b.x, y: baseMy }, b]) ||
    tryObstacleOnly([a, { x: a.x, y: b.y }, b]) ||
    tryObstacleOnly([a, { x: b.x, y: a.y }, b]) ||
    dedupePolylinePoints([a, { x: a.x, y: baseMy }, { x: b.x, y: baseMy }, b])
  )
}

function closestPortIndexToPoint(node, px, py, dev) {
  const n = nodePortCount(node)
  const anchors = getPortAnchors(node, n, dev)
  let best = -1
  let bestD = Infinity
  for (let i = 0; i < n; i++) {
    const a = anchors[i]?.a
    if (!a) continue
    const d = Math.hypot(a.x - px, a.y - py)
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return best
}

const LINK_WIRE_LANE_SEP = 16

function computeLinkLaneIndices(links) {
  const laneByLinkId = new Map()
  /** 같은 출발 노드에서 나가는 단방향 링크는 상대가 달라도 레인을 나눠 트렁크 Y가 겹치지 않게 함 */
  const outgoingByFrom = new Map()
  for (const lk of links) {
    const isDuplex = lk.pairId != null && lk.lane != null
    if (isDuplex) continue
    const arr = outgoingByFrom.get(lk.from.nodeId) ?? []
    arr.push(lk)
    outgoingByFrom.set(lk.from.nodeId, arr)
  }
  for (const arr of outgoingByFrom.values()) {
    arr.sort((x, y) => {
      const pa = x.from.portIndex - y.from.portIndex
      if (pa !== 0) return pa
      const ta = `${x.to.nodeId}\t${x.to.portIndex}`
      const tb = `${y.to.nodeId}\t${y.to.portIndex}`
      return ta.localeCompare(tb, 'en')
    })
    for (let i = 0; i < arr.length; i++) laneByLinkId.set(arr[i].id, i)
  }

  const laneByPairId = new Map()
  const pairs = new Map()
  for (const lk of links) {
    if (lk.pairId == null) continue
    const arr = pairs.get(lk.pairId) ?? []
    arr.push(lk)
    pairs.set(lk.pairId, arr)
  }
  const ids = Array.from(pairs.keys()).sort()
  for (let i = 0; i < ids.length; i++) laneByPairId.set(ids[i], i)
  return { laneByLinkId, laneByPairId }
}

function wireSelectionKeyForLink(lk) {
  return lk.pairId != null && lk.lane != null ? `pair:${lk.pairId}` : `id:${lk.id}`
}

const LINK_HISTORY_MAX = 80

function cloneLinksSnapshot(links) {
  return (links ?? []).map((lk) => ({
    id: lk.id,
    from: { nodeId: lk.from.nodeId, portIndex: lk.from.portIndex },
    to: { nodeId: lk.to.nodeId, portIndex: lk.to.portIndex },
    traffic: lk.traffic,
    lane: lk.lane,
    pairId: lk.pairId,
    trunkY: lk.trunkY,
  }))
}

function linksSnapshotsEqual(a, b) {
  const na = cloneLinksSnapshot(a)
  const nb = cloneLinksSnapshot(b)
  return JSON.stringify(na) === JSON.stringify(nb)
}

function getLinkPolylineForHit(lk, nMap, deviceById, laneByLinkId, laneByPairId, routingStatic) {
  const na = nMap.get(lk.from.nodeId)
  const nb = nMap.get(lk.to.nodeId)
  if (!na || !nb) return null
  const da = deviceById.get(na.deviceId)
  const db = deviceById.get(nb.deviceId)
  if (!da || !db) return null
  const ca = nodePortCount(na)
  const cb = nodePortCount(nb)
  const aa = getPortAnchors(na, ca, da)[lk.from.portIndex]
  const ab = getPortAnchors(nb, cb, db)[lk.to.portIndex]
  if (!aa || !ab) return null
  const p0 = aa.a
  const p1 = ab.a
  const fromEp = { nodeId: lk.from.nodeId, portIndex: lk.from.portIndex }
  const toEp = { nodeId: lk.to.nodeId, portIndex: lk.to.portIndex }
  const st = routingStatic ?? buildGlobalRoutingStatic(nMap, deviceById)
  const obs = routingObstaclesForEndpoints(st, fromEp, toEp)
  const isDuplex = lk.pairId != null && lk.lane != null
  if (isDuplex) {
    let L
    let R
    let nL
    let dL
    let nR
    let dR
    if (p1.y < p0.y - 1e-6 || (Math.abs(p1.y - p0.y) <= 1e-6 && p1.x < p0.x)) {
      L = p1
      R = p0
      nL = nb
      dL = db
      nR = na
      dR = da
    } else {
      L = p0
      R = p1
      nL = na
      dL = da
      nR = nb
      dR = db
    }
    const endMeta = [
      { pt: L, node: nL, dev: dL },
      { pt: R, node: nR, dev: dR },
    ]
    const spine = findClearRoutedPolyline(
      L,
      R,
      laneByPairId.get(lk.pairId) ?? 0,
      LINK_WIRE_LANE_SEP,
      obs,
      endMeta,
      lk.trunkY,
    )
    return orientPolylineToward(shiftPathByLane(spine, lk.lane), p0)
  }
  const endMeta = [
    { pt: p0, node: na, dev: da },
    { pt: p1, node: nb, dev: db },
  ]
  return findClearRoutedPolyline(
    p0,
    p1,
    laneByLinkId.get(lk.id) ?? 0,
    LINK_WIRE_LANE_SEP,
    obs,
    endMeta,
    lk.trunkY,
  )
}

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const abx = bx - ax
  const aby = by - ay
  const apx = px - ax
  const apy = py - ay
  const ab2 = abx * abx + aby * aby
  if (ab2 < 1e-12) return apx * apx + apy * apy
  let t = (apx * abx + apy * aby) / ab2
  t = clamp(t, 0, 1)
  const cx = ax + abx * t
  const cy = ay + aby * t
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy
}

function pointToPolylineMinDistSq(px, py, path) {
  if (!path || path.length < 2) return Infinity
  let best = Infinity
  for (let i = 1; i < path.length; i++) {
    const d = pointToSegmentDistSq(px, py, path[i - 1].x, path[i - 1].y, path[i].x, path[i].y)
    if (d < best) best = d
  }
  return best
}

/** 캔버스 좌표(px)에서 가장 가까운 링크 케이블 — 단방향은 링크 id, 듀플렉스는 pair 키 */
function pickLinkWireSelectionKey(links, nodes, deviceById, px, py, maxDistPx = 14) {
  const maxSq = maxDistPx * maxDistPx
  const nMap = new Map(nodes.map((n) => [n.id, n]))
  const { laneByLinkId, laneByPairId } = computeLinkLaneIndices(links)
  const routingStatic = buildGlobalRoutingStatic(nMap, deviceById)
  let bestKey = null
  let bestSq = maxSq
  for (const lk of links) {
    const path = getLinkPolylineForHit(lk, nMap, deviceById, laneByLinkId, laneByPairId, routingStatic)
    if (!path) continue
    const dsq = pointToPolylineMinDistSq(px, py, path)
    if (dsq < bestSq) {
      bestSq = dsq
      bestKey = wireSelectionKeyForLink(lk)
    }
  }
  return bestKey
}

function loadDevicesFromStorage() {
  try {
    const raw = localStorage.getItem(LS_DEVICES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (d) =>
          d &&
          typeof d.id === 'string' &&
          typeof d.name === 'string' &&
          typeof d.imageUrl === 'string' &&
          d.imageUrl.startsWith('data:'),
      )
      .map((d) => ({
        id: d.id,
        name: d.name,
        imageUrl: d.imageUrl,
        displayWidth: Number.isFinite(Number(d.displayWidth)) ? Number(d.displayWidth) : undefined,
        displayHeight: Number.isFinite(Number(d.displayHeight)) ? Number(d.displayHeight) : undefined,
      }))
  } catch {
    return []
  }
}

function loadImageMetaFromDataUrl(dataUrl) {
  return new Promise((resolve) => {
    const im = new Image()
    im.onload = () => {
      const w = im.naturalWidth || 72
      const h = im.naturalHeight || 72
      resolve({ displayWidth: w, displayHeight: h })
    }
    im.onerror = () => resolve({ displayWidth: 72, displayHeight: 72 })
    im.src = dataUrl
  })
}

function snapToNearbyCenters(nodesList, x, y, selfId = null, threshold = 10) {
  let snapX = x
  let snapY = y
  let bestDx = threshold + 1
  let bestDy = threshold + 1
  for (const n of nodesList) {
    if (!n) continue
    if (selfId && n.id === selfId) continue
    const dx = Math.abs(n.x - x)
    const dy = Math.abs(n.y - y)
    if (dx <= threshold && dx < bestDx) {
      bestDx = dx
      snapX = n.x
    }
    if (dy <= threshold && dy < bestDy) {
      bestDy = dy
      snapY = n.y
    }
  }
  return { x: snapX, y: snapY }
}

function App() {
  const canvasRef = useRef(null)
  const particleCanvasRef = useRef(null)
  const imageFileInputRef = useRef(null)
  const topologyImportRef = useRef(null)
  const workCanvasRef = useRef(null)
  const recordRTCRef = useRef(null)
  const recordingRef = useRef(false)
  const imageCacheRef = useRef(new Map())

  const [isRecording, setIsRecording] = useState(false)
  const [simPaused, setSimPaused] = useState(false)
  const simPausedRef = useRef(false)
  /** true면 완료 여부와 관계없이 모든 링크·장비에서 패킷 흐름(선·입자) 표시 */
  const [showGlobalPacketFlow, setShowGlobalPacketFlow] = useState(false)

  useEffect(() => {
    simPausedRef.current = simPaused
  }, [simPaused])

  const wireDragActiveRef = useRef(false)
  const wireDragRef = useRef(null)

  const [devices, setDevices] = useState(() => loadDevicesFromStorage())
  const [nodes, setNodes] = useState([])
  /** ids: 다중 선택(캔버스 링), focus: 상세 사이드바에 표시할 노드(마지막 클릭) */
  const [nodeSelection, setNodeSelection] = useState(() => ({ ids: [], focus: null }))
  const nodeSelectionRef = useRef(nodeSelection)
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

  const [draftPorts, setDraftPorts] = useState([])
  const [customExtraPortUI, setCustomExtraPortUI] = useState(false)
  const [editingNodeName, setEditingNodeName] = useState(null) // { nodeId, value } | null
  const copyNodeRef = useRef(null)
  const lastMouseCanvasRef = useRef({ x: 0, y: 0 })

  /** 장비 간 포트 연결: from → to 방향으로 패킷 이동 */
  const [links, setLinks] = useState([])
  const [linkHistoryPast, setLinkHistoryPast] = useState([])
  const [linkHistoryFuture, setLinkHistoryFuture] = useState([])
  const skipLinkHistoryRef = useRef(false)
  const [linkMode, setLinkMode] = useState(false)
  const [linkPick, setLinkPick] = useState(null)
  /** 캔버스에서 클릭한 패킷 라인(링크) — 연결 설정 목록과 연동 */
  const [selectedWireKey, setSelectedWireKey] = useState(null)
  /** 장비 본체에서 드래그해 다른 장비로 연결 (포트는 자동 선택) */
  const [deviceWireMode, setDeviceWireMode] = useState(false)
  const [wireDrag, setWireDrag] = useState(null)
  const skipNodeClickRef = useRef(false)
  const nodeDragRef = useRef(null)
  const didCtrlDragRef = useRef(false)

  useEffect(() => {
    wireDragRef.current = wireDrag
  }, [wireDrag])
  const nodesRef = useRef(nodes)
  const linksRef = useRef(links)
  const devicesRef = useRef(devices)

  const wireTrunkDragRef = useRef(null) // { key, startClientY, startTrunkY, pointerId } | null

  const selectedWireHandle = useMemo(() => {
    if (!selectedWireKey) return null
    const host = canvasRef.current
    if (!host) return null
    const nMap = new Map(nodes.map((n) => [n.id, n]))
    const deviceByIdLocal = new Map()
    for (const d of devices) deviceByIdLocal.set(d.id, d)
    const { laneByLinkId, laneByPairId } = computeLinkLaneIndices(links)
    const routingStatic = buildGlobalRoutingStatic(nMap, deviceByIdLocal)

    let rep = null
    if (selectedWireKey.startsWith('pair:')) {
      const pid = selectedWireKey.slice(5)
      rep = links.find((l) => l.pairId === pid && l.lane === 0) ?? links.find((l) => l.pairId === pid) ?? null
    } else if (selectedWireKey.startsWith('id:')) {
      const id = selectedWireKey.slice(3)
      rep = links.find((l) => l.id === id) ?? null
    }
    if (!rep) return null

    const path = getLinkPolylineForHit(rep, nMap, deviceByIdLocal, laneByLinkId, laneByPairId, routingStatic)
    if (!path || path.length < 2) return null

    // 가장 긴 수평 구간의 중앙에 핸들 표시
    let best = null
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]
      const b = path[i]
      if (Math.abs(a.y - b.y) > 1.5) continue
      const len = Math.abs(b.x - a.x)
      if (!best || len > best.len) best = { i, len, y: (a.y + b.y) / 2, x: (a.x + b.x) / 2 }
    }
    if (!best) return null

    const rect = host.getBoundingClientRect()
    const x = clamp(best.x, 12, rect.width - 12)
    const y = clamp(best.y, 12, rect.height - 12)
    const trunkY = Number.isFinite(Number(rep.trunkY)) ? Number(rep.trunkY) : best.y
    return { x, y, trunkY }
  }, [selectedWireKey, links, nodes, devices])

  function applySelectedWireTrunkY(nextY) {
    if (!selectedWireKey) return
    const y = Number(nextY)
    if (!Number.isFinite(y)) return
    setLinks((prev) => {
      if (selectedWireKey.startsWith('pair:')) {
        const pid = selectedWireKey.slice(5)
        return prev.map((lk) => (lk.pairId === pid ? { ...lk, trunkY: y } : lk))
      }
      if (selectedWireKey.startsWith('id:')) {
        const id = selectedWireKey.slice(3)
        return prev.map((lk) => (lk.id === id ? { ...lk, trunkY: y } : lk))
      }
      return prev
    })
  }

  function deleteSelectedWire() {
    const key = selectedWireKey
    if (!key) return false
    setLinksTracked((prev) => {
      if (key.startsWith('pair:')) {
        const pid = key.slice(5)
        return prev.filter((x) => x.pairId !== pid)
      }
      if (key.startsWith('id:')) {
        const id = key.slice(3)
        return prev.filter((x) => x.id !== id)
      }
      return prev
    })
    setSelectedWireKey(null)
    return true
  }

  useEffect(() => {
    function onMove(e) {
      const st = wireTrunkDragRef.current
      if (!st) return
      const host = canvasRef.current
      if (!host) return
      const rect = host.getBoundingClientRect()
      const dy = e.clientY - st.startClientY
      const raw = st.startTrunkY + dy
      const snapped = roundToGrid(raw, 24)
      const y = clamp(snapped, 12, rect.height - 12)
      applySelectedWireTrunkY(y)
    }
    function onUp(e) {
      const st = wireTrunkDragRef.current
      if (!st) return
      if (typeof st.pointerId === 'number' && e.pointerId != null && e.pointerId !== st.pointerId) return
      wireTrunkDragRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [selectedWireKey])

  useEffect(() => {
    nodesRef.current = nodes
  }, [nodes])
  useEffect(() => {
    linksRef.current = links
  }, [links])
  useEffect(() => {
    devicesRef.current = devices
  }, [devices])

  function resetLinkHistory() {
    setLinkHistoryPast([])
    setLinkHistoryFuture([])
  }

  function commitLinkHistory() {
    if (skipLinkHistoryRef.current) return
    const snap = cloneLinksSnapshot(linksRef.current)
    setLinkHistoryPast((prev) => {
      const last = prev[prev.length - 1]
      if (last && linksSnapshotsEqual(last, snap)) return prev
      return [...prev, snap].slice(-LINK_HISTORY_MAX)
    })
    setLinkHistoryFuture([])
  }

  function setLinksTracked(updater) {
    commitLinkHistory()
    setLinks(updater)
  }

  function restoreLinksSnapshot(snapshot) {
    const next = cloneLinksSnapshot(snapshot)
    skipLinkHistoryRef.current = true
    setLinks(next)
    skipLinkHistoryRef.current = false
    setSelectedWireKey((key) => {
      if (!key) return key
      return next.some((lk) => wireSelectionKeyForLink(lk) === key) ? key : null
    })
  }

  function undoPacketLines() {
    if (linkHistoryPast.length === 0) return
    const prevSnap = linkHistoryPast[linkHistoryPast.length - 1]
    const curSnap = cloneLinksSnapshot(linksRef.current)
    setLinkHistoryPast((p) => p.slice(0, -1))
    setLinkHistoryFuture((f) => [...f, curSnap].slice(-LINK_HISTORY_MAX))
    restoreLinksSnapshot(prevSnap)
  }

  function redoPacketLines() {
    if (linkHistoryFuture.length === 0) return
    const nextSnap = linkHistoryFuture[linkHistoryFuture.length - 1]
    const curSnap = cloneLinksSnapshot(linksRef.current)
    setLinkHistoryFuture((f) => f.slice(0, -1))
    setLinkHistoryPast((p) => [...p, curSnap].slice(-LINK_HISTORY_MAX))
    restoreLinksSnapshot(nextSnap)
  }

  useEffect(() => {
    function isTypingTarget(el) {
      if (!el) return false
      const tag = String(el.tagName ?? '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
      return !!el.isContentEditable
    }

    function onKeyDown(e) {
      if (!e.ctrlKey) return
      if (isTypingTarget(e.target)) return

      // Copy
      if (e.key.toLowerCase() === 'c') {
        const fid = nodeSelectionRef.current.focus
        if (!fid) return
        const n = nodesRef.current.find((x) => x.id === fid)
        if (!n) return
        copyNodeRef.current = {
          deviceId: n.deviceId,
          ports: Array.isArray(n.ports) ? n.ports.map((p) => ({ ...p })) : [],
          animEnabled: !!n.animEnabled,
          displayScale: n.displayScale,
          displayName: n.displayName,
        }
        e.preventDefault()
      }

      // Paste
      if (e.key.toLowerCase() === 'v') {
        const snap = copyNodeRef.current
        if (!snap) return
        const p = lastMouseCanvasRef.current ?? { x: 0, y: 0 }
        const node = {
          id: uid(),
          deviceId: snap.deviceId,
          x: clamp(p.x, 12, (canvasRef.current?.getBoundingClientRect().width ?? p.x) - 12),
          y: clamp(p.y, 12, (canvasRef.current?.getBoundingClientRect().height ?? p.y) - 12),
          ports: snap.ports.map((pp) => ({ ...pp })),
          animEnabled: !!snap.animEnabled,
          displayScale: snap.displayScale,
          displayName: snap.displayName,
        }
        setNodes((prev) => [...prev, node])
        setNodeSelection({ ids: [node.id], focus: node.id })
        e.preventDefault()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  /** 전역 트래픽 배율: 입자 생성 빈도·이동 속도에 곱함 */
  const [trafficScale, setTrafficScale] = useState(1)
  const showGlobalPacketFlowRef = useRef(showGlobalPacketFlow)
  const trafficScaleRef = useRef(trafficScale)

  useEffect(() => {
    showGlobalPacketFlowRef.current = showGlobalPacketFlow
  }, [showGlobalPacketFlow])

  useEffect(() => {
    trafficScaleRef.current = trafficScale
  }, [trafficScale])

  const [deviceName, setDeviceName] = useState('')
  const [imageFile, setImageFile] = useState(null)
  const [imagePreviewUrl, setImagePreviewUrl] = useState('')

  useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl('')
      return
    }
    const url = URL.createObjectURL(imageFile)
    setImagePreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [imageFile])

  const deviceById = useMemo(() => {
    const m = new Map()
    for (const d of devices) m.set(d.id, d)
    return m
  }, [devices])

  const inspectorNodeId = nodeSelection.focus
  const selectedNodeIds = nodeSelection.ids

  function clearNodeSelection() {
    setNodeSelection({ ids: [], focus: null })
    setPortExitPrompt(null)
    setPendingCanvasRemove(false)
  }

  function getCanvasRemoveTargetIds() {
    if (nodeSelection.ids.length > 0) return [...nodeSelection.ids]
    if (nodeSelection.focus) return [nodeSelection.focus]
    return []
  }

  function removeNodesFromCanvas(nodeIds) {
    const rm = new Set(nodeIds)
    if (!rm.size) return
    setNodes((prev) => prev.filter((n) => !rm.has(n.id)))
    setLinks((prevLinks) =>
      prevLinks.filter((lk) => !rm.has(lk.from.nodeId) && !rm.has(lk.to.nodeId)),
    )
    setLinkPick(null)
    setSelectedWireKey(null)
    setWireDrag(null)
    wireDragActiveRef.current = false
    clearNodeSelection()
  }

  function confirmCanvasNodeRemove() {
    removeNodesFromCanvas(getCanvasRemoveTargetIds())
  }

  const canvasRemoveTargetIds = useMemo(
    () => getCanvasRemoveTargetIds(),
    [nodeSelection.ids, nodeSelection.focus],
  )

  function hasUnsavedPortChanges(nodeId = inspectorNodeId) {
    const base = portSessionBaselineRef.current
    if (!nodeId || !base || base.nodeId !== nodeId) return false
    const node = nodesRef.current.find((n) => n.id === nodeId)
    if (!node) return false
    return !portsConfigEqual(node.ports, base.ports)
  }

  function attemptClosePortInspector(pendingSelect = null) {
    const id = inspectorNodeId
    if (!id) {
      clearNodeSelection()
      return
    }
    if (!hasUnsavedPortChanges(id)) {
      if (pendingSelect) setNodeSelection(pendingSelect)
      else clearNodeSelection()
      return
    }
    setPortExitPrompt({ nodeId: id, pendingSelect })
  }

  const selectedNode = useMemo(
    () => (inspectorNodeId ? nodes.find((n) => n.id === inspectorNodeId) ?? null : null),
    [nodes, inspectorNodeId],
  )
  /** 포트 설정만 바뀔 때 draft 동기화 (드래그로 x,y만 바뀌면 건너뜀) */
  const selectedNodePortsKey = useMemo(() => {
    if (!selectedNode) return ''
    return JSON.stringify(selectedNode.ports ?? [])
  }, [selectedNode, inspectorNodeId])
  const selectedDevice = useMemo(
    () => (selectedNode ? deviceById.get(selectedNode.deviceId) ?? null : null),
    [deviceById, selectedNode],
  )

  /** 상세 사이드바: 편집 중인 포트 개수(최소 1) */
  const detailPortCount = useMemo(
    () => (selectedNode ? Math.max(FIXED_MGMT_SLOT_COUNT, draftPorts.length) : 0),
    [selectedNode, draftPorts],
  )

  const extraPortCount = Math.max(0, detailPortCount - FIXED_MGMT_SLOT_COUNT)

  function setExtraPortCountPreset(extra) {
    const n = clamp(Number(extra), 1, 48)
    setDraftPorts((prev) => resizePortsArray(prev, FIXED_MGMT_SLOT_COUNT + n))
    setCustomExtraPortUI(false)
  }

  function toggleFixedPortSlot(slotIndex) {
    setDraftPorts((prev) => {
      const next = resizePortsArray(prev, Math.max(prev.length, FIXED_MGMT_SLOT_COUNT))
      const p = next[slotIndex] ?? { mode: 'disabled', mirrorSourcePort: 1, connectionSourcePort: 1 }
      const active = isFixedSlotActive(p.mode)
      next[slotIndex] = active
        ? { ...p, mode: 'disabled' }
        : {
            ...p,
            mode: defaultModeForFixedSlot(slotIndex),
            mirrorSourcePort: 1,
            connectionSourcePort: 1,
          }
      return next
    })
  }

  useEffect(() => {
    try {
      localStorage.setItem(LS_DEVICES_KEY, JSON.stringify(devices))
    } catch (err) {
      console.warn('장비 목록을 LocalStorage에 저장하지 못했습니다.', err)
    }
  }, [devices])

  // 자동 복원: 최근 저장된 토폴로지를 시작 시 로드
  useEffect(() => {
    const saved = loadTopologyFromStorage()
    if (!saved) return
    if (!validateTopology(saved)) return
    // importTopologyJson과 동일한 규칙으로 복원
    setDevices(
      (saved.devices ?? []).map((d) => ({
        id: d.id,
        name: d.name,
        imageUrl: d.imageUrl,
        displayWidth: Number.isFinite(Number(d.displayWidth)) ? Number(d.displayWidth) : undefined,
        displayHeight: Number.isFinite(Number(d.displayHeight)) ? Number(d.displayHeight) : undefined,
      })),
    )
    setNodes(
      (saved.nodes ?? []).map((n) => ({
        id: n.id,
        deviceId: n.deviceId,
        x: n.x,
        y: n.y,
        ports: Array.isArray(n.ports)
          ? n.ports.map((p) => ({
              mode: migratePortMode(p?.mode),
              mirrorSourcePort: p?.mirrorSourcePort ?? 1,
              connectionSourcePort: p?.connectionSourcePort ?? 1,
            }))
          : [],
        animEnabled: !!n.animEnabled,
        displayScale: Number.isFinite(Number(n.displayScale))
          ? clamp(Number(n.displayScale), NODE_DISPLAY_SCALE_MIN, NODE_DISPLAY_SCALE_MAX)
          : undefined,
        displayName: typeof n.displayName === 'string' ? n.displayName : undefined,
      })),
    )
    setLinks(
      (saved.links ?? []).map((lk) => ({
        id: lk.id ?? uid(),
        from: lk.from,
        to: lk.to,
        traffic: clamp(Number(lk.traffic ?? 1), 0.2, 5),
        lane: lk.lane,
        pairId: typeof lk.pairId === 'string' ? lk.pairId : undefined,
        trunkY: Number.isFinite(Number(lk.trunkY)) ? Number(lk.trunkY) : undefined,
      })),
    )
    resetLinkHistory()
    if (Number.isFinite(saved.trafficScale)) setTrafficScale(clamp(saved.trafficScale, 0.2, 4))
    clearNodeSelection()
    setLinkPick(null)
    setSelectedWireKey(null)
    setLinkMode(false)
    imageCacheRef.current.clear()
  }, [])

  // 자동 저장(디바운스): 변경 시 로컬에 저장
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        const payload = {
          version: TOPOLOGY_VERSION,
          exportedAt: new Date().toISOString(),
          devices,
          nodes: nodes.map((n) => ({
            id: n.id,
            deviceId: n.deviceId,
            x: n.x,
            y: n.y,
            ports: n.ports,
            animEnabled: !!n.animEnabled,
            displayScale: Number.isFinite(Number(n.displayScale)) ? n.displayScale : undefined,
            displayName: typeof n.displayName === 'string' ? n.displayName : undefined,
          })),
          links,
          trafficScale,
        }
        localStorage.setItem(LS_TOPOLOGY_KEY, JSON.stringify(payload))
      } catch {
        // 저장 실패는 무시(용량/권한)
      }
    }, 350)
    return () => window.clearTimeout(t)
  }, [devices, nodes, links, trafficScale])

  async function addDevice(e) {
    e.preventDefault()
    const name = deviceName.trim()
    if (!name) return
    if (!imageFile) return

    let imageUrl
    try {
      imageUrl = await fileToDataUrl(imageFile)
    } catch {
      return
    }

    const { displayWidth, displayHeight } = await loadImageMetaFromDataUrl(imageUrl)

    const id = uid()
    const next = {
      id,
      name,
      imageUrl,
      displayWidth,
      displayHeight,
    }

    setDevices((prev) => [next, ...prev])
    setDeviceName('')
    setImageFile(null)
    if (imageFileInputRef.current) imageFileInputRef.current.value = ''
  }

  function deleteDevice(deviceId) {
    const removedNodeIds = new Set(
      nodesRef.current.filter((n) => n.deviceId === deviceId).map((n) => n.id),
    )
    if (removedNodeIds.size) {
      setNodeSelection((prev) => {
        const ids = prev.ids.filter((id) => !removedNodeIds.has(id))
        const focus =
          prev.focus && !removedNodeIds.has(prev.focus)
            ? prev.focus
            : ids.length
              ? ids[ids.length - 1]
              : null
        return { ids, focus }
      })
    }
    setDevices((prev) => prev.filter((d) => d.id !== deviceId))
    const removedIds = nodesRef.current.filter((n) => n.deviceId === deviceId).map((n) => n.id)
    if (removedIds.length) {
      const rm = new Set(removedIds)
      setLinks((prevLinks) =>
        prevLinks.filter((lk) => !rm.has(lk.from.nodeId) && !rm.has(lk.to.nodeId)),
      )
    }
    setNodes((prevNodes) => prevNodes.filter((n) => n.deviceId !== deviceId))
    setLinkPick(null)
    setSelectedWireKey(null)
  }

  function placeDevice(deviceId, point) {
    const el = canvasRef.current
    if (!el) return

    const rect = el.getBoundingClientRect()
    const x0 = point ? point.x : rect.width / 2
    const y0 = point ? point.y : rect.height / 2
    const snapped = snapToNearbyCenters(nodesRef.current, x0, y0, null, 10)
    const x = snapped.x
    const y = snapped.y

    const node = {
      id: uid(),
      deviceId,
      x,
      y,
      ports: DEFAULT_NODE_PORT_TEMPLATE.map((p) => ({ ...p })),
      animEnabled: false,
      displayScale: NODE_DISPLAY_SCALE_DEFAULT,
      displayName: undefined,
    }
    setNodes((prev) => [...prev, node])
  }

  function onCanvasDrop(e) {
    e.preventDefault()
    const deviceId = e.dataTransfer.getData('application/x-device-id')
    if (!deviceId) return
    const el = canvasRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    placeDevice(deviceId, { x: e.clientX - rect.left, y: e.clientY - rect.top })
  }

  function onCanvasDragOver(e) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }

  // 선택한 캔버스 장비의 확정된 포트 설정을 초안(draft)으로 복사 (완료 후에도 동기화)
  useLayoutEffect(() => {
    if (!selectedNode) {
      setDraftPorts([])
      setCustomExtraPortUI(false)
      return
    }
    setCustomExtraPortUI(false)
    const nextDraft = resizePortsArray(
      (selectedNode.ports ?? []).map((p) => ({
        mode: migratePortMode(p.mode),
        mirrorSourcePort: p.mirrorSourcePort ?? 1,
        connectionSourcePort: p.connectionSourcePort ?? 1,
      })),
      Math.max(FIXED_MGMT_SLOT_COUNT, nodePortCount(selectedNode)),
    )
    setDraftPorts((prev) => (portsConfigEqual(prev, nextDraft) ? prev : nextDraft))
  }, [inspectorNodeId, selectedNodePortsKey])

  useLayoutEffect(() => {
    if (!selectedWireKey) return
    const esc =
      typeof globalThis.CSS !== 'undefined' && typeof globalThis.CSS.escape === 'function'
        ? globalThis.CSS.escape(selectedWireKey)
        : selectedWireKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    requestAnimationFrame(() => {
      document.querySelector(`[data-wire-key="${esc}"]`)?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      })
    })
  }, [selectedWireKey, links])

  const portsSessionDirty = useMemo(
    () => (inspectorNodeId ? hasUnsavedPortChanges(inspectorNodeId) : false),
    [inspectorNodeId, nodes, draftPorts],
  )

  function applyPortConfigFromPorts(ports, nodeId) {
    const portCount = Math.max(1, ports.length)
    const nextPorts = ports.map((p) => ({
      mode: migratePortMode(p.mode),
      mirrorSourcePort:
        migratePortMode(p.mode) === 'mirror'
          ? clamp(Number(p.mirrorSourcePort ?? 1), 1, portCount)
          : 1,
      connectionSourcePort: isDuplexMode(p.mode)
        ? clamp(Number(p.connectionSourcePort ?? 1), 1, portCount)
        : 1,
    }))
    const nextNodes = nodesRef.current.map((n) =>
      n.id === nodeId ? { ...n, ports: nextPorts, animEnabled: true } : n,
    )
    const countById = new Map(nextNodes.map((n) => [n.id, nodePortCount(n)]))
    setNodes(nextNodes)
    setLinks((prevLinks) =>
      prevLinks.filter((lk) => {
        const ca = countById.get(lk.from.nodeId) ?? 0
        const cb = countById.get(lk.to.nodeId) ?? 0
        return lk.from.portIndex < ca && lk.to.portIndex < cb
      }),
    )
  }

  function applyPortConfig() {
    if (!inspectorNodeId || draftPorts.length === 0) return
    applyPortConfigFromPorts(draftPorts, inspectorNodeId)
  }

  function confirmPortApplyAndExit() {
    const prompt = portExitPrompt
    const nodeId = prompt?.nodeId ?? inspectorNodeId
    if (!nodeId) {
      setPortExitPrompt(null)
      clearNodeSelection()
      return
    }
    const node = nodesRef.current.find((n) => n.id === nodeId)
    if (node) {
      portSessionBaselineRef.current = {
        nodeId: node.id,
        ports: clonePortsSnapshot(node.ports),
      }
    }
    const pending = prompt?.pendingSelect ?? null
    setPortExitPrompt(null)
    if (pending) setNodeSelection(pending)
    else clearNodeSelection()
  }

  function discardPortChangesAndExit() {
    const prompt = portExitPrompt
    const base = portSessionBaselineRef.current
    const nodeId = prompt?.nodeId ?? base?.nodeId ?? inspectorNodeId
    const pending = prompt?.pendingSelect ?? null
    if (base && nodeId === base.nodeId) {
      skipPortAutoApplyRef.current = true
      applyPortConfigFromPorts(base.ports, base.nodeId)
      setDraftPorts(clonePortsSnapshot(base.ports))
      skipPortAutoApplyRef.current = false
    }
    setPortExitPrompt(null)
    if (pending) setNodeSelection(pending)
    else clearNodeSelection()
  }

  useEffect(() => {
    if (!inspectorNodeId || draftPorts.length === 0) return
    if (skipPortAutoApplyRef.current) return
    const node = nodesRef.current.find((n) => n.id === inspectorNodeId)
    if (node && portsConfigEqual(node.ports, draftPorts)) return
    applyPortConfigFromPorts(draftPorts, inspectorNodeId)
  }, [draftPorts, inspectorNodeId])

  useEffect(() => {
    if (!inspectorNodeId || portExitPrompt) return
    function onPointerDown(e) {
      const sidebar = hardwarePortSidebarRef.current
      const modal = portExitModalRef.current
      if (sidebar?.contains(e.target) || modal?.contains(e.target)) return

      const nodeId = inspectorNodeId
      let pendingSelect = null
      const canvas = canvasRef.current
      if (canvas?.contains(e.target)) {
        const r = canvas.getBoundingClientRect()
        const hitNode = findNodeAtCanvas(e.clientX - r.left, e.clientY - r.top)
        if (hitNode && hitNode.id !== nodeId) {
          pendingSelect = { ids: [hitNode.id], focus: hitNode.id }
        }
      }

      if (e.shiftKey && canvas?.contains(e.target)) return

      if (!hasUnsavedPortChanges(nodeId)) {
        if (pendingSelect) setNodeSelection(pendingSelect)
        else clearNodeSelection()
        return
      }

      e.preventDefault()
      e.stopImmediatePropagation()
      setPortExitPrompt({ nodeId, pendingSelect })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [inspectorNodeId, portExitPrompt])

  useEffect(() => {
    function isTypingTarget(el) {
      if (!el) return false
      const tag = String(el.tagName ?? '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
      return !!el.isContentEditable
    }

    function onKeyDown(e) {
      if (isTypingTarget(e.target)) return

      if (
        !portExitPrompt &&
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedWireKey
      ) {
        e.preventDefault()
        deleteSelectedWire()
        return
      }

      if (!portExitPrompt && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redoPacketLines()
        else undoPacketLines()
        return
      }
      if (!portExitPrompt && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        redoPacketLines()
        return
      }

      if (e.key !== 'Escape') return

      if (portExitPrompt) {
        e.preventDefault()
        setPortExitPrompt(null)
        return
      }

      if (editingNodeName) {
        e.preventDefault()
        setEditingNodeName(null)
        return
      }

      if (pendingCanvasRemove) {
        e.preventDefault()
        setPendingCanvasRemove(false)
        return
      }

      const removeTargetIds = getCanvasRemoveTargetIds()
      if (removeTargetIds.length > 0) {
        e.preventDefault()
        setPendingCanvasRemove(true)
        return
      }

      if (inspectorNodeId) {
        e.preventDefault()
        attemptClosePortInspector(null)
        return
      }

      setSelectedWireKey(null)
      setLinkPick(null)
      setPendingCanvasRemove(false)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [portExitPrompt, inspectorNodeId, editingNodeName, selectedWireKey, pendingCanvasRemove, nodeSelection])

  function linkKey(a, b) {
    return `${a.nodeId}:${a.portIndex}->${b.nodeId}:${b.portIndex}`
  }

  function tryAddLink(from, to) {
    if (from.nodeId === to.nodeId && from.portIndex === to.portIndex) return
    const k = linkKey(from, to)
    const kRev = linkKey(to, from)
    setLinksTracked((prev) => {
      if (prev.some((l) => linkKey(l.from, l.to) === k)) return prev
      const list = nodesRef.current
      const na = list.find((x) => x.id === from.nodeId)
      const nb = list.find((x) => x.id === to.nodeId)
      const modeA = migratePortMode(na?.ports?.[from.portIndex]?.mode)
      const modeB = migratePortMode(nb?.ports?.[to.portIndex]?.mode)
      if (modeA === 'disabled' || modeB === 'disabled') return prev
      /** 단방향: `from`이 먼저 선택된 포트 — 링크·패킷이 이 방향 기준으로 그려짐 */
      const duplex = isDuplexMode(modeA) && isDuplexMode(modeB)
      if (duplex) {
        const pairId = uid()
        const hasRev = prev.some((l) => linkKey(l.from, l.to) === kRev)
        const out = [...prev, { id: uid(), from, to, traffic: 1, lane: 0, pairId, trunkY: undefined }]
        if (!hasRev) {
          out.push({ id: uid(), from: to, to: from, traffic: 1, lane: 1, pairId, trunkY: undefined })
        }
        return out
      }
      return [...prev, { id: uid(), from, to, traffic: 1, trunkY: undefined }]
    })
  }

  function findNodeAtCanvas(x, y) {
    const list = nodesRef.current
    const devs = devicesRef.current
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i]
      const dev = devs.find((d) => d.id === n.deviceId)
      const { w, totalH } = getNodeCardMetrics(n, dev)
      const pad = 10
      if (Math.abs(x - n.x) <= w / 2 + pad && Math.abs(y - n.y) <= totalH / 2 + pad) return n
    }
    return null
  }

  function beginNodeDragMove(n, ev) {
    const host = canvasRef.current
    if (!host) return
    const r = host.getBoundingClientRect()
    const grab = { x: ev.clientX - r.left, y: ev.clientY - r.top }
    const orig = { x: n.x, y: n.y }
    nodeDragRef.current = { nodeId: n.id, grab, orig }
    didCtrlDragRef.current = false

    let dragRaf = 0
    let lastMoveEv = null

    function flushDragMove() {
      dragRaf = 0
      const mev = lastMoveEv
      const drag = nodeDragRef.current
      if (!mev || !drag) return
      const rr = canvasRef.current?.getBoundingClientRect()
      if (!rr) return
      const cur = { x: mev.clientX - rr.left, y: mev.clientY - rr.top }
      const dx = cur.x - drag.grab.x
      const dy = cur.y - drag.grab.y
      if (Math.hypot(dx, dy) > 2) didCtrlDragRef.current = true
      const o = drag.orig
      const m = 12
      setNodes((prev) =>
        prev.map((nn) => {
          if (nn.id !== drag.nodeId) return nn
          const ddv = devicesRef.current.find((d) => d.id === nn.deviceId)
          const { w, totalH } = getNodeCardMetrics(nn, ddv)
          const target = { x: o.x + dx, y: o.y + dy }
          const snapped = snapToNearbyCenters(prev, target.x, target.y, nn.id, 10)
          return {
            ...nn,
            x: clamp(snapped.x, m + w / 2, rr.width - m - w / 2),
            y: clamp(snapped.y, m + totalH / 2, rr.height - m - totalH / 2),
          }
        }),
      )
    }

    function onMove(mev) {
      lastMoveEv = mev
      if (dragRaf) return
      dragRaf = requestAnimationFrame(flushDragMove)
    }

    function onUp() {
      if (dragRaf) {
        cancelAnimationFrame(dragRaf)
        dragRaf = 0
        flushDragMove()
      }
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      nodeDragRef.current = null
      if (didCtrlDragRef.current) {
        window.setTimeout(() => {
          didCtrlDragRef.current = false
        }, 0)
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function clientPointToCanvas(ev) {
    const el = canvasRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    return { x: ev.clientX - r.left, y: ev.clientY - r.top }
  }

  function beginWireFromDevice(ev, n) {
    if (!deviceWireMode || wireDragActiveRef.current) return
    wireDragActiveRef.current = true
    ev.preventDefault()
    ev.stopPropagation()
    const p = clientPointToCanvas(ev)
    const devN = devicesRef.current.find((d) => d.id === n.deviceId)
    const fromPortCaptured = closestPortIndexToPoint(n, p.x, p.y, devN)
    if (fromPortCaptured < 0) {
      wireDragActiveRef.current = false
      return
    }
    const anchors = getPortAnchors(n, nodePortCount(n), devN)
    const ap = anchors[fromPortCaptured]?.a ?? { x: n.x, y: n.y }
    const fromNodeIdCaptured = n.id

    setWireDrag({
      fromNodeId: fromNodeIdCaptured,
      fromPort: fromPortCaptured,
      x0: ap.x,
      y0: ap.y,
      curX: p.x,
      curY: p.y,
    })

    function onMove(mev) {
      const q = clientPointToCanvas(mev)
      setWireDrag((prev) => (prev ? { ...prev, curX: q.x, curY: q.y } : null))
    }

    function onUp(uev) {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      wireDragActiveRef.current = false
      const q = clientPointToCanvas(uev)
      setWireDrag(null)
      const toNode = findNodeAtCanvas(q.x, q.y)
      if (toNode && toNode.id !== fromNodeIdCaptured) {
        skipNodeClickRef.current = true
        window.setTimeout(() => {
          skipNodeClickRef.current = false
        }, 0)
        const na = nodesRef.current.find((x) => x.id === fromNodeIdCaptured)
        const nb = toNode
        if (na && nb) {
          const devB = devicesRef.current.find((d) => d.id === nb.deviceId)
          const toPort = closestPortIndexToPoint(nb, q.x, q.y, devB)
          if (toPort < 0) return
          tryAddLink(
            { nodeId: fromNodeIdCaptured, portIndex: fromPortCaptured },
            { nodeId: nb.id, portIndex: toPort },
          )
        }
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function onPortHandleClick(nodeId, portIndex, e) {
    e.stopPropagation()
    if (!linkMode) return
    setSelectedWireKey(null)
    const next = { nodeId, portIndex }
    if (!linkPick) {
      setLinkPick(next)
      return
    }
    if (linkPick.nodeId === next.nodeId && linkPick.portIndex === next.portIndex) {
      setLinkPick(null)
      return
    }
    tryAddLink(linkPick, next)
    setLinkPick(null)
  }

  useEffect(() => {
    if (!workCanvasRef.current) workCanvasRef.current = document.createElement('canvas')
  }, [])

  useEffect(() => {
    return () => {
      recordingRef.current = false
      const r = recordRTCRef.current
      if (r) {
        try {
          r.destroy()
        } catch {
          /* noop */
        }
        recordRTCRef.current = null
      }
    }
  }, [])

  function downloadBlob(blob, filename) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    a.click()
    URL.revokeObjectURL(a.href)
  }

  function exportTopologyJson() {
    const payload = {
      version: TOPOLOGY_VERSION,
      exportedAt: new Date().toISOString(),
      devices,
      nodes: nodes.map((n) => ({
        id: n.id,
        deviceId: n.deviceId,
        x: n.x,
        y: n.y,
        ports: n.ports,
        animEnabled: !!n.animEnabled,
        displayScale: Number.isFinite(Number(n.displayScale)) ? n.displayScale : undefined,
        displayName: typeof n.displayName === 'string' ? n.displayName : undefined,
      })),
      links,
      trafficScale,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    downloadBlob(blob, `network-topology-${Date.now()}.json`)
  }

  function validateTopology(data) {
    if (!data || typeof data !== 'object') return false
    const ver = data.version
    if (ver !== 1 && ver !== TOPOLOGY_VERSION) return false
    if (!Array.isArray(data.devices) || !Array.isArray(data.nodes)) return false
    if (data.links != null && !Array.isArray(data.links)) return false
    return data.devices.every((d) => {
      if (!d || typeof d.id !== 'string' || typeof d.name !== 'string' || typeof d.imageUrl !== 'string') return false
      if (!d.imageUrl.startsWith('data:')) return false
      if (ver === 1) return Number.isFinite(d.ports)
      return true
    })
  }

  function importTopologyJson(text) {
    let data
    try {
      data = JSON.parse(text)
    } catch {
      window.alert('JSON 형식이 올바르지 않습니다.')
      return
    }
    if (!validateTopology(data)) {
      window.alert('저장 파일 형식이 맞지 않거나 버전이 다릅니다.')
      return
    }
    setDevices(
      (data.devices ?? []).map((d) => ({
        id: d.id,
        name: d.name,
        imageUrl: d.imageUrl,
        displayWidth: Number.isFinite(Number(d.displayWidth)) ? Number(d.displayWidth) : undefined,
        displayHeight: Number.isFinite(Number(d.displayHeight)) ? Number(d.displayHeight) : undefined,
      })),
    )
    setNodes(
      (data.nodes ?? []).map((n) => ({
        id: n.id,
        deviceId: n.deviceId,
        x: n.x,
        y: n.y,
        ports: Array.isArray(n.ports)
          ? n.ports.map((p) => ({
              mode: migratePortMode(p?.mode),
              mirrorSourcePort: p?.mirrorSourcePort ?? 1,
              connectionSourcePort: p?.connectionSourcePort ?? 1,
            }))
          : [],
        animEnabled: !!n.animEnabled,
        displayScale: Number.isFinite(Number(n.displayScale))
          ? clamp(Number(n.displayScale), NODE_DISPLAY_SCALE_MIN, NODE_DISPLAY_SCALE_MAX)
          : undefined,
        displayName: typeof n.displayName === 'string' ? n.displayName : undefined,
      })),
    )
    setLinks(
      (data.links ?? []).map((lk) => ({
        id: lk.id ?? uid(),
        from: lk.from,
        to: lk.to,
        traffic: clamp(Number(lk.traffic ?? 1), 0.2, 5),
        lane: lk.lane,
        pairId: typeof lk.pairId === 'string' ? lk.pairId : undefined,
        trunkY: Number.isFinite(Number(lk.trunkY)) ? Number(lk.trunkY) : undefined,
      })),
    )
    resetLinkHistory()
    if (Number.isFinite(data.trafficScale)) setTrafficScale(clamp(data.trafficScale, 0.2, 4))
    clearNodeSelection()
    setLinkPick(null)
    setSelectedWireKey(null)
    setLinkMode(false)
    imageCacheRef.current.clear()
  }

  async function exportCanvasPng() {
    const el = canvasRef.current
    if (!el) return
    try {
      const shot = await html2canvas(el, {
        scale: Math.min(2.5, window.devicePixelRatio || 2),
        backgroundColor: '#1c1d24',
        useCORS: true,
        logging: false,
      })
      await new Promise((resolve, reject) => {
        shot.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('blob'))
              return
            }
            downloadBlob(blob, `network-screenshot-${Date.now()}.png`)
            resolve()
          },
          'image/png',
          0.95,
        )
      })
    } catch (e) {
      console.warn(e)
      window.alert('PNG 저장에 실패했습니다.')
    }
  }

  async function preloadDeviceImagesForRecord() {
    const cache = imageCacheRef.current
    for (const d of devices) {
      if (!d?.imageUrl?.startsWith('data:')) continue
      if (cache.has(d.imageUrl)) continue
      const im = new Image()
      im.crossOrigin = 'anonymous'
      im.src = d.imageUrl
      try {
        await im.decode()
      } catch {
        await new Promise((r) => {
          im.onload = () => r()
          im.onerror = () => r()
        })
      }
      cache.set(d.imageUrl, im)
    }
  }

  async function startCanvasRecording() {
    if (recordingRef.current) return
    const host = canvasRef.current
    const work = workCanvasRef.current
    if (!host || !work) return
    await preloadDeviceImagesForRecord()
    const rect = host.getBoundingClientRect()
    const w = Math.max(1, Math.floor(rect.width))
    const h = Math.max(1, Math.floor(rect.height))
    work.width = w
    work.height = h

    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ]
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm'
    const stream = work.captureStream(60)
    const rec = new RecordRTC(stream, {
      type: 'video',
      mimeType,
      videoBitsPerSecond: 14_000_000,
      frameInterval: 1,
      disableLogs: true,
    })
    rec.startRecording()
    recordRTCRef.current = rec
    recordingRef.current = true
    setIsRecording(true)
  }

  function stopCanvasRecording() {
    const rec = recordRTCRef.current
    if (!rec) return
    rec.stopRecording(() => {
      const blob = rec.getBlob()
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm'
      downloadBlob(blob, `network-animation-${Date.now()}.${ext}`)
      recordRTCRef.current = null
      recordingRef.current = false
      setIsRecording(false)
    })
  }

  // Particle animation: 포트(입·출·미러) + 장비 간 링크 패킷 (Canvas)
  useEffect(() => {
    const host = canvasRef.current
    const c = particleCanvasRef.current
    if (!host || !c) return

    const ctx = c.getContext('2d')
    if (!ctx) return

    let raf = 0
    let lastTs = performance.now()
    const particles = []
    const linkParticles = []

    function resize() {
      const rect = host.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      c.width = Math.max(1, Math.floor(rect.width * dpr))
      c.height = Math.max(1, Math.floor(rect.height * dpr))
      c.style.width = `${rect.width}px`
      c.style.height = `${rect.height}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const ro = new ResizeObserver(() => resize())
    ro.observe(host)
    resize()

    function lerp(a, b, t) {
      return a + (b - a) * t
    }

    function easeIn(t, p = 2.2) {
      return Math.pow(clamp(t, 0, 1), p)
    }

    function easeOut(t, p = 1.75) {
      const u = clamp(t, 0, 1)
      return 1 - Math.pow(1 - u, p)
    }

    function haloColor(rgba) {
      const m = rgba.match(/rgba?\(([^)]+)\)/)
      if (!m) return 'rgba(255,255,255,0.2)'
      return `rgba(${m[1].split(',').slice(0, 3).join(',')},0.2)`
    }

    function mirrorSourceStrength(node, srcIdx, portsCount) {
      const sm = migratePortMode(node.ports?.[clamp(srcIdx, 0, portsCount - 1)]?.mode)
      if (sm === 'disabled') return 0
      if (sm === 'mirror') return 0.45
      if (isDuplexMode(sm)) return 0.55
      return 1
    }

    function deviceMapFromRef() {
      const m = new Map()
      for (const d of devicesRef.current) m.set(d.id, d)
      return m
    }

    function tick(ts) {
      const dt = Math.min(0.05, (ts - lastTs) / 1000)
      lastTs = ts
      const effDt = simPausedRef.current ? 0 : dt
      const flowAll = showGlobalPacketFlowRef.current

      const rect = host.getBoundingClientRect()
      ctx.clearRect(0, 0, rect.width, rect.height)

      const liveNodes = nodesRef.current
      const liveLinks = linksRef.current
      const deviceByIdLive = deviceMapFromRef()
      const nMap = new Map(liveNodes.map((n) => [n.id, n]))
      const T = clamp(trafficScaleRef.current, 0.15, 5)

      // --- 링크: 직교 배선 + EveryCircuit식 뮤트 그린 와이어 ---
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      ctx.lineJoin = 'miter'
      ctx.lineCap = 'square'
      for (const lk of liveLinks) {
        const na = nMap.get(lk.from.nodeId)
        const nb = nMap.get(lk.to.nodeId)
        if (!na || !nb) continue
        const da = deviceByIdLive.get(na.deviceId)
        const db = deviceByIdLive.get(nb.deviceId)
        if (!da || !db) continue
        const ca = nodePortCount(na)
        const cb = nodePortCount(nb)
        const aa = getPortAnchors(na, ca, da)[lk.from.portIndex]
        const ab = getPortAnchors(nb, cb, db)[lk.to.portIndex]
        if (!aa || !ab) continue
        const p0 = aa.a
        const p1 = ab.a
        const basePath = manhattanPolyline(p0, p1)
        const path = shiftPathByLane(basePath, lk.lane)
        const pal = linkPaletteByFlow(basePath[0], basePath[basePath.length - 1])
        const ready = na.animEnabled && nb.animEnabled
        const isDuplex = lk.pairId != null && lk.lane != null

        ctx.strokeStyle = ready ? (isDuplex ? pal.strokeHi : pal.strokeMain) : pal.strokeMuted
        ctx.lineWidth = isDuplex ? 1.22 : 2.35
        ctx.beginPath()
        ctx.moveTo(path[0].x, path[0].y)
        for (let pi = 1; pi < path.length; pi++) ctx.lineTo(path[pi].x, path[pi].y)
        ctx.stroke()

        if (ready) {
          if (!isDuplex) {
            ctx.strokeStyle = pal.strokeHi
            ctx.lineWidth = 1.5
            ctx.beginPath()
            ctx.moveTo(path[0].x, path[0].y)
            for (let pi = 1; pi < path.length; pi++) ctx.lineTo(path[pi].x, path[pi].y)
            ctx.stroke()
          }

          const mult = T * clamp(lk.traffic ?? 1, 0.2, 5)
          const rate = 12 * mult
          let mirrorMul =
            linkEndpointSpawnBoost(na, lk.from.portIndex, liveLinks, nMap) *
            linkEndpointSpawnBoost(nb, lk.to.portIndex, liveLinks, nMap)
          if (flowAll) mirrorMul = Math.max(mirrorMul, 0.42)
          if (effDt > 0 && Math.random() < rate * mirrorMul * effDt) {
            linkParticles.push({
              linkId: lk.id,
              t: 0,
              speed: (0.32 + Math.random() * 0.22) * mult,
            })
          }
        }
      }
      ctx.restore()

      const wd = wireDragRef.current
      if (wd) {
        const path = manhattanPolyline({ x: wd.x0, y: wd.y0 }, { x: wd.curX, y: wd.curY })
        ctx.save()
        ctx.globalCompositeOperation = 'source-over'
        ctx.setLineDash([7, 5])
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        ctx.strokeStyle = 'rgba(130,230,170,0.82)'
        ctx.shadowColor = 'rgba(50,200,100,0.55)'
        ctx.shadowBlur = 10
        ctx.lineWidth = 2.25
        ctx.beginPath()
        ctx.moveTo(path[0].x, path[0].y)
        for (let pi = 1; pi < path.length; pi++) ctx.lineTo(path[pi].x, path[pi].y)
        ctx.stroke()
        ctx.restore()
      }

      ctx.globalCompositeOperation = 'lighter'

      // --- 포트 입자 (연결선은 가장자리 앵커 `a`에서만) ---
      for (const node of liveNodes) {
        if (!(flowAll || node.animEnabled)) continue
        const portsCount = nodePortCount(node)
        const devNode = deviceByIdLive.get(node.deviceId)
        if (!devNode) continue
        const baseRate = 20 * T
        const anchors = getPortAnchors(node, portsCount, devNode)

        for (let i = 0; i < portsCount; i++) {
          const p = node.ports?.[i]
          const mode = migratePortMode(p?.mode)
          if (mode === 'disabled') continue

          let spawnRate = baseRate
          let color = 'rgba(167,139,250,0.88)'
          let kind = 'out'

          if (mode === 'unidirectional') {
            kind = 'out'
            color = 'rgba(34,211,238,0.95)'
          } else if (mode === 'mirror') {
            const srcIdx = clamp((p?.mirrorSourcePort ?? 1) - 1, 0, portsCount - 1)
            if (srcIdx === i) continue
            const strength = mirrorSourceStrength(node, srcIdx, portsCount)
            if (strength <= 0) continue
            let linkMul = linkEndpointSpawnBoost(node, i, liveLinks, nMap)
            if (flowAll) linkMul = Math.max(linkMul, 0.38)
            if (linkMul <= 0) continue
            spawnRate = baseRate * strength * linkMul
            color = 'rgba(250,204,21,0.96)'
            kind = 'mirror_out'
          }

          if (isDuplexMode(mode)) {
            // 양방향: 유입(in)이 케이블 바깥→포트 방향으로 더 잘 보이게(상단 포트는 위에서, 하단은 아래에서 들어옴)
            const inBias = 1.35
            const outBias = 0.38
            const R = baseRate * 0.44
            if (effDt > 0 && Math.random() < R * inBias * effDt) {
              particles.push({
                nodeId: node.id,
                portIndex: i,
                t: 0,
                speed: (1.05 + Math.random() * 0.75) * T,
                kind: 'in',
                color: 'rgba(52,211,153,0.94)',
                radius: 1.35 + Math.random() * 1.25,
              })
            }
            if (effDt > 0 && Math.random() < R * outBias * effDt) {
              particles.push({
                nodeId: node.id,
                portIndex: i,
                t: 0,
                speed: (1.05 + Math.random() * 0.75) * T,
                kind: 'out',
                color: 'rgba(34,211,238,0.94)',
                radius: 1.35 + Math.random() * 1.25,
              })
            }
          } else if (effDt > 0 && Math.random() < spawnRate * effDt) {
            particles.push({
              nodeId: node.id,
              portIndex: i,
              t: 0,
              speed: (1.15 + Math.random() * 0.85) * T,
              kind,
              color,
              radius: 1.45 + Math.random() * 1.45,
            })
          }

          const seg = anchors[i]
          if (!seg) continue
          ctx.strokeStyle =
            mode === 'input'
              ? 'rgba(52,211,153,0.55)'
              : mode === 'output'
                ? 'rgba(34,211,238,0.55)'
                : mode === 'bidirectional'
                  ? 'rgba(110,215,190,0.58)'
                  : 'rgba(250,204,21,0.58)'
          ctx.lineWidth = 2.1
          ctx.beginPath()
          ctx.moveTo(seg.a.x, seg.a.y)
          ctx.lineTo(seg.b.x, seg.b.y)
          ctx.stroke()
        }
      }

      for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i]
        const node = nMap.get(pt.nodeId)
        if (!node) {
          particles.splice(i, 1)
          continue
        }
        const portsCount = nodePortCount(node)
        const devPt = deviceByIdLive.get(node.deviceId)
        const anchors = getPortAnchors(node, portsCount, devPt)
        const seg = anchors[pt.portIndex]
        if (!seg) {
          particles.splice(i, 1)
          continue
        }

        pt.t += pt.speed * effDt
        if (pt.t >= 1) {
          particles.splice(i, 1)
          continue
        }

        let u = pt.t
        if (pt.kind === 'in') {
          u = easeIn(pt.t, 2.35)
        } else {
          u = easeOut(pt.t, 1.7)
        }

        const x =
          pt.kind === 'in' ? lerp(seg.b.x, seg.a.x, u) : lerp(seg.a.x, seg.b.x, u)
        const y =
          pt.kind === 'in' ? lerp(seg.b.y, seg.a.y, u) : lerp(seg.a.y, seg.b.y, u)

        ctx.fillStyle = pt.color
        ctx.beginPath()
        ctx.arc(x, y, pt.radius, 0, Math.PI * 2)
        ctx.fill()

        ctx.fillStyle = haloColor(pt.color)
        ctx.beginPath()
        ctx.arc(x, y, pt.radius * 3.2, 0, Math.PI * 2)
        ctx.fill()
      }

      for (let i = linkParticles.length - 1; i >= 0; i--) {
        const lp = linkParticles[i]
        const lk = liveLinks.find((l) => l.id === lp.linkId)
        if (!lk) {
          linkParticles.splice(i, 1)
          continue
        }
        const na = nMap.get(lk.from.nodeId)
        const nb = nMap.get(lk.to.nodeId)
        if (!na || !nb) {
          linkParticles.splice(i, 1)
          continue
        }
        if (!(flowAll || (na.animEnabled && nb.animEnabled))) {
          linkParticles.splice(i, 1)
          continue
        }
        const da = deviceByIdLive.get(na.deviceId)
        const db = deviceByIdLive.get(nb.deviceId)
        if (!da || !db) {
          linkParticles.splice(i, 1)
          continue
        }
        const ca = nodePortCount(na)
        const cb = nodePortCount(nb)
        const aa = getPortAnchors(na, ca, da)[lk.from.portIndex]
        const ab = getPortAnchors(nb, cb, db)[lk.to.portIndex]
        if (!aa || !ab) {
          linkParticles.splice(i, 1)
          continue
        }
        const p0 = aa.a
        const p1 = ab.a
        const basePath = manhattanPolyline(p0, p1)
        const path = shiftPathByLane(basePath, lk.lane)
        const pal = linkPaletteByFlow(basePath[0], basePath[basePath.length - 1])
        const isDuplex = lk.pairId != null && lk.lane != null

        lp.t += lp.speed * effDt
        if (lp.t >= 1) {
          linkParticles.splice(i, 1)
          continue
        }

        const pos = pointOnPolyline(path, easeOut(lp.t, 1.15))
        if (isDuplex) {
          const r = 1.85
          ctx.shadowBlur = 0
          ctx.fillStyle = pal.strokeMain
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2)
          ctx.fill()
        } else {
          const s = 3.2
          ctx.shadowColor = pal.glow
          ctx.shadowBlur = 10
          ctx.fillStyle = pal.fill
          ctx.fillRect(pos.x - s / 2, pos.y - s / 2, s, s)
          ctx.shadowBlur = 0
          ctx.fillStyle = pal.halo
          ctx.fillRect(pos.x - s, pos.y - s, s * 2, s * 2)
        }
      }

      // 녹화용: 입자 캔버스 + 장비 이미지를 합성 (RecordRTC 스트림 소스)
      if (recordingRef.current && workCanvasRef.current && particleCanvasRef.current) {
        const work = workCanvasRef.current
        const pc = particleCanvasRef.current
        const rw = Math.max(1, Math.floor(rect.width))
        const rh = Math.max(1, Math.floor(rect.height))
        if (work.width !== rw || work.height !== rh) {
          work.width = rw
          work.height = rh
        }
        const wctx = work.getContext('2d')
        if (wctx) {
          wctx.setTransform(1, 0, 0, 1, 0, 0)
          wctx.fillStyle = '#1c1d24'
          wctx.fillRect(0, 0, rw, rh)
          wctx.drawImage(pc, 0, 0, pc.width, pc.height, 0, 0, rw, rh)
          const cache = imageCacheRef.current
          for (const node of liveNodes) {
            const dev = deviceByIdLive.get(node.deviceId)
            if (!dev) continue
            const im = cache.get(dev.imageUrl)
            const meta = getNodeCardMetrics(node, dev)
            const iw = meta.w
            const ih = meta.h
            const x0 = node.x - iw / 2
            const y0 = node.y - meta.totalH / 2 + NODE_PORT_STRIP_H + NODE_IMG_GAP
            const rad = Math.min(14, iw * 0.08, ih * 0.08)
            wctx.save()
            wctx.beginPath()
            if (typeof wctx.roundRect === 'function') {
              wctx.roundRect(x0, y0, iw, ih, rad)
            } else {
              wctx.rect(x0, y0, iw, ih)
            }
            wctx.clip()
            if (im && im.complete && im.naturalWidth > 0) {
              wctx.drawImage(im, x0, y0, iw, ih)
            } else {
              wctx.fillStyle = 'rgba(55,65,81,0.9)'
              wctx.fillRect(x0, y0, iw, ih)
            }
            wctx.restore()
            wctx.strokeStyle = 'rgba(148,163,184,0.35)'
            wctx.lineWidth = 1.5
            wctx.beginPath()
            if (typeof wctx.roundRect === 'function') {
              wctx.roundRect(x0, y0, iw, ih, rad)
            } else {
              wctx.rect(x0, y0, iw, ih)
            }
            wctx.stroke()
            wctx.fillStyle = 'rgba(15,23,42,0.92)'
            wctx.font = '600 14px system-ui,Segoe UI,sans-serif'
            const label = dev.name.length > 14 ? `${dev.name.slice(0, 12)}…` : dev.name
            wctx.textAlign = 'center'
            wctx.textBaseline = 'middle'
            wctx.fillText(label, x0 + iw / 2, y0 + ih / 2)
          }
        }
      }

      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <div className="h-[100svh] flex flex-col bg-[var(--bg)] text-[var(--text)] overflow-hidden">
      <input
        ref={topologyImportRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          const reader = new FileReader()
          reader.onload = () => {
            importTopologyJson(String(reader.result ?? ''))
          }
          reader.readAsText(f)
        }}
      />
      <header className="shrink-0 z-30 border-b border-[rgba(255,255,255,0.06)] bg-[#25262c] backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2 border-b border-[rgba(255,255,255,0.04)] px-3 py-2">
          <div className="flex min-w-0 flex-col">
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[rgba(180,190,200,0.75)]">
              Network Lab
            </span>
            <span className="truncate text-sm font-medium text-[#eceef2]">네트워크 흐름도 · EveryCircuit 스타일</span>
          </div>
          <div className="mx-auto hidden items-center gap-0.5 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#1e1f25] px-1.5 py-1 sm:flex">
            {[
              { Icon: Router, t: '라우터' },
              { Icon: Share2, t: '스위치' },
              { Icon: Cable, t: '링크' },
              { Icon: Box, t: '엔드포인트' },
              { Icon: Zap, t: '전원/이벤트' },
              { Icon: Activity, t: '트래픽' },
              { Icon: CircleDot, t: '포트' },
            ].map(({ Icon, t }, i) => (
              <span
                key={i}
                title={`${t} (참고: ${t}는 좌측에서 장비 등록 후 배치)`}
                className="rounded-md p-2 text-[rgba(220,230,240,0.35)] hover:bg-[rgba(255,255,255,0.05)] hover:text-[rgba(220,230,240,0.85)]"
              >
                <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />
              </span>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="rounded-lg border border-[rgba(200,180,255,0.35)] bg-[rgba(140,100,220,0.12)] px-2.5 py-1.5 text-[11px] font-semibold text-[#f0ecff] hover:bg-[rgba(140,100,220,0.2)]"
              onClick={exportTopologyJson}
            >
              [저장하기]
            </button>
            <button
              type="button"
              className="rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#2c2d35] px-2.5 py-1.5 text-[11px] text-[#e8eaef] hover:border-[rgba(120,200,255,0.35)]"
              onClick={() => topologyImportRef.current?.click()}
            >
              불러오기
            </button>
            <button
              type="button"
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                isRecording
                  ? 'border-[rgba(255,120,120,0.45)] bg-[rgba(255,80,80,0.12)] text-[#ffecec]'
                  : 'border-[rgba(100,200,255,0.35)] bg-[rgba(60,140,200,0.12)] text-[#eaf6ff]'
              }`}
              onClick={() => {
                if (isRecording) stopCanvasRecording()
                else void startCanvasRecording()
              }}
            >
              {isRecording ? '녹화 중지' : '[보내기]'}
            </button>
            <button
              type="button"
              className="rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#2c2d35] px-2.5 py-1.5 text-[11px] text-[#e8eaef] hover:border-[rgba(130,220,160,0.4)]"
              onClick={() => void exportCanvasPng()}
            >
              PNG
            </button>
          </div>
        </div>
        <div className="hidden px-3 py-1 text-[10px] text-[rgba(180,190,200,0.55)] sm:block">
          참고:{' '}
          <a className="underline decoration-[rgba(120,200,255,0.4)] hover:text-[rgba(200,220,240,0.85)]" href="https://everycircuit.com/app" target="_blank" rel="noreferrer">
            everycircuit.com/app
          </a>
          · 직교 배선·링크는 화면 기준 아래쪽 흐름 청색·위쪽 흐름 적색 패킷으로 표시합니다.
        </div>
      </header>

      <div className="min-h-0 flex-1 grid grid-cols-[252px_360px_1fr_240px] overflow-hidden">
      <aside className="order-1 border-r border-[var(--border)] flex flex-col min-w-0 backdrop-blur bg-[var(--panel)]">
        <div className="p-4 border-b border-[var(--border)] shrink-0">
          <div className="text-[var(--text-h)] text-left text-sm font-semibold tracking-wide text-[rgba(34,211,238,0.95)]">
            [장비 등록]
          </div>
          <form className="mt-3 flex flex-col gap-2.5" onSubmit={addDevice}>
            <label className="flex flex-col gap-1.5 text-left">
              <span className="text-xs/4 opacity-80">장비 이름</span>
              <input
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2.5 text-[var(--text-h)] outline-none focus:border-[var(--accent-border)] focus:ring-4 focus:ring-[color:rgba(167,139,250,0.18)]"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="예: Router-1"
              />
            </label>

            <div className="flex flex-col gap-1.5 text-left">
              <span className="text-xs/4 opacity-80">로컬 이미지 업로드 (파일 선택)</span>
              <div className="flex items-stretch gap-2">
                <input
                  ref={imageFileInputRef}
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2.5 text-[var(--text-h)] outline-none file:mr-3 file:rounded-lg file:border-0 file:bg-[rgba(167,139,250,0.14)] file:px-3 file:py-1.5 file:text-[var(--text-h)] hover:file:bg-[rgba(167,139,250,0.22)] focus:border-[var(--accent-border)] focus:ring-4 focus:ring-[color:rgba(167,139,250,0.18)]"
                  type="file"
                  accept="image/*"
                  onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
                />
                <button
                  className="shrink-0 rounded-xl border border-[var(--accent-border)] bg-[rgba(167,139,250,0.14)] px-3 py-2.5 text-[var(--text-h)] shadow-[0_0_0_0_rgba(0,0,0,0)] hover:shadow-[0_12px_35px_-20px_rgba(167,139,250,0.55)] disabled:opacity-40 disabled:pointer-events-none"
                  type="submit"
                  disabled={!deviceName.trim() || !imageFile}
                  title={!deviceName.trim() ? '장비 이름을 입력하세요' : !imageFile ? '이미지 파일을 선택하세요' : '등록'}
                >
                  등록
                </button>
              </div>
              
            </div>

            {imagePreviewUrl ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-dashed border-[var(--border)] bg-[rgba(255,255,255,0.02)] p-2.5">
                <img
                  className="h-11 w-11 rounded-xl object-cover bg-[var(--panel-2)]"
                  src={imagePreviewUrl}
                  alt="미리보기"
                />
                <div className="min-w-0">
                  <div className="text-[13px] text-[var(--text-h)] truncate">
                    {deviceName.trim() || '새 장비'}
                  </div>
                  <div className="text-xs opacity-75">캔버스 배치 후 우측에서 포트 수·모드 설정</div>
                </div>
              </div>
            ) : null}

          </form>
        </div>

        <div className="p-3.5 pb-4 overflow-auto flex-1 min-h-0">
          <div className="mb-2.5 text-left text-sm font-semibold text-[var(--text-h)] tracking-tight">
            <strong>등록된 장비 리스트</strong>
          </div>
          {devices.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] bg-[rgba(255,255,255,0.02)] p-3 text-left text-sm opacity-85">
              아직 등록된 장비가 없습니다.
            </div>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-2.5">
              {devices.map((d) => (
                <li key={d.id} className="grid grid-cols-[1fr_auto] gap-2 items-center">
                  <button
                    type="button"
                    className="w-full rounded-2xl border border-[var(--border)] bg-[var(--panel-2)] px-2.5 py-2.5 text-left flex items-center gap-2.5 cursor-grab select-none hover:border-[rgba(34,211,238,0.35)] hover:shadow-[0_14px_40px_-24px_rgba(34,211,238,0.75)]"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-device-id', d.id)
                      e.dataTransfer.effectAllowed = 'copy'
                    }}
                    title="드래그해서 캔버스에 배치"
                  >
                    <img className="h-9 w-9 rounded-xl object-cover" src={d.imageUrl} alt="" />
                    <div className="min-w-0">
                      <div className="text-[13px] text-[var(--text-h)] truncate">{d.name}</div>
                      
                    </div>
                  </button>
                  <div className="flex min-w-[52px] flex-col items-stretch gap-1 self-center">
                    {pendingRegistryDeviceDeleteId === d.id ? (
                      <>
                        <span className="text-[9px] leading-tight text-center text-[var(--text-h)] opacity-80">
                          삭제할까요?
                        </span>
                        <button
                          type="button"
                          className="rounded-md border border-[rgba(248,113,113,0.45)] bg-[rgba(248,113,113,0.12)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-h)] hover:bg-[rgba(248,113,113,0.2)]"
                          onClick={() => {
                            deleteDevice(d.id)
                            setPendingRegistryDeviceDeleteId(null)
                          }}
                        >
                          확인
                        </button>
                        <button
                          type="button"
                          className="rounded-md border border-[var(--border)] bg-[var(--panel-2)] px-1 py-0.5 text-[10px] text-[var(--text-h)] opacity-90 hover:border-[rgba(148,163,184,0.45)]"
                          onClick={() => setPendingRegistryDeviceDeleteId(null)}
                        >
                          취소
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="rounded-md border border-[var(--border)] bg-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-h)] opacity-90 hover:border-[rgba(248,113,113,0.35)] hover:shadow-[0_8px_24px_-16px_rgba(248,113,113,0.45)]"
                        onClick={() => setPendingRegistryDeviceDeleteId(d.id)}
                      >
                        삭제
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <main className="order-3 min-w-0 flex flex-col">
        <div className="px-4 py-3 border-b border-[var(--border)] bg-[rgba(8,10,16,0.55)] backdrop-blur flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="text-[var(--text-h)] text-left text-lg font-medium tracking-tight shrink-0">
              메인 캔버스
            </div>
            <div className="text-xs opacity-80 text-right leading-snug max-w-[300px]">
              <strong>장비 연결</strong>: 장비에서 드래그해 다른 장비에 놓으면 흐름(링크)이 생깁니다.{' '}
              <strong>포트 연결</strong>: 포트 점을 두 번 클릭해 정확히 지정합니다.{' '}
              <strong>Ctrl+드래그</strong>: 장비 이미지를 끌어 위치를 옮깁니다.{' '}
              <strong>Esc</strong>: 선택한 장비 삭제 확인(삭제/취소).
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDeviceWireMode((v) => {
                  const next = !v
                  if (next) {
                    setLinkMode(false)
                    setLinkPick(null)
                    setSelectedWireKey(null)
                  } else {
                    setWireDrag(null)
                    wireDragActiveRef.current = false
                  }
                  return next
                })
              }}
              className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                deviceWireMode
                  ? 'border-[rgba(130,210,150,0.55)] bg-[rgba(60,120,80,0.2)] text-[var(--text-h)] shadow-[0_0_24px_-12px_rgba(100,200,130,0.55)]'
                  : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] opacity-90'
              }`}
            >
              {deviceWireMode ? '장비 연결 중…' : '장비 연결'}
            </button>
            <button
              type="button"
              onClick={() => {
                setLinkMode((v) => {
                  const next = !v
                  if (next) {
                    setDeviceWireMode(false)
                    setWireDrag(null)
                    wireDragActiveRef.current = false
                  }
                  setLinkPick(null)
                  setSelectedWireKey(null)
                  return next
                })
              }}
              className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                linkMode
                  ? 'border-[rgba(34,211,238,0.55)] bg-[rgba(34,211,238,0.12)] text-[var(--text-h)] shadow-[0_0_24px_-12px_rgba(34,211,238,0.8)]'
                  : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] opacity-90'
              }`}
            >
              {linkMode ? '포트 연결 중…' : '포트 연결'}
            </button>
            {deviceWireMode ? (
              <span className="text-xs text-[rgba(160,230,180,0.95)]">
                장비를 누른 채로 다른 장비까지 드래그하세요
              </span>
            ) : null}
            {linkMode && linkPick ? (
              <span className="text-xs text-[rgba(250,204,21,0.95)]">
                첫 포트 선택됨 → 다른 장비의 포트를 누르세요 (단방향: 먼저 고른 쪽에서 이어지는 방향으로 패킷 표시)
              </span>
            ) : null}
            {linkMode && !linkPick ? (
              <span className="text-[10px] text-[rgba(180,200,220,0.88)] max-w-[220px] leading-snug">
                단방향 포트끼리는 첫 클릭 → 두 번째 클릭 순서가 링크 방향이 됩니다.
              </span>
            ) : null}
          </div>
        </div>

        <div
          ref={canvasRef}
          className={`relative flex-1 min-h-0 bg-[#f4f5f8] [background-image:linear-gradient(rgba(15,23,42,0.06)_1px,transparent_1px),linear-gradient(90deg,rgba(15,23,42,0.06)_1px,transparent_1px)] [background-size:24px_24px,24px_24px] [background-position:0_0,0_0] ${deviceWireMode ? 'cursor-crosshair' : ''}`}
          onDrop={onCanvasDrop}
          onDragOver={onCanvasDragOver}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const cx = e.clientX - rect.left
            const cy = e.clientY - rect.top
            const hit = pickLinkWireSelectionKey(links, nodes, deviceById, cx, cy, 14)
            if (hit) {
              setSelectedWireKey(hit)
              clearNodeSelection()
              setLinkPick(null)
              setPendingCanvasRemove(false)
              return
            }
            setSelectedWireKey(null)
            clearNodeSelection()
            setLinkPick(null)
          }}
          role="presentation"
        >
          {pendingCanvasRemove && canvasRemoveTargetIds.length > 0 ? (
            <div
              className="pointer-events-auto absolute left-1/2 top-14 z-[50] flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-[rgba(248,113,113,0.45)] bg-white/95 px-4 py-2.5 shadow-[0_12px_40px_-12px_rgba(15,23,42,0.35)] backdrop-blur-sm"
              role="dialog"
              aria-label="캔버스 장비 삭제 확인"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <span className="text-sm font-medium text-slate-800">
                {canvasRemoveTargetIds.length > 1
                  ? `선택한 장비 ${canvasRemoveTargetIds.length}개를 캔버스에서 삭제할까요?`
                  : '이 장비를 캔버스에서 삭제할까요?'}
              </span>
              <span className="text-[10px] text-slate-500">(등록 목록의 장비는 유지됩니다)</span>
              <button
                type="button"
                className="rounded-lg border border-[rgba(248,113,113,0.5)] bg-[rgba(248,113,113,0.12)] px-3 py-1.5 text-sm font-semibold text-rose-900 hover:bg-[rgba(248,113,113,0.22)]"
                onClick={confirmCanvasNodeRemove}
              >
                삭제
              </button>
              <button
                type="button"
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
                onClick={() => setPendingCanvasRemove(false)}
              >
                취소
              </button>
            </div>
          ) : null}
          <div
            className="pointer-events-auto absolute left-3 top-3 z-[40] flex items-center gap-0.5 rounded-2xl border border-slate-300/90 bg-white/93 px-1 py-1 shadow-[0_10px_36px_-14px_rgba(15,23,42,0.28)] backdrop-blur-sm"
            role="toolbar"
            aria-label="패킷 흐름 제어"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={`flex h-9 w-9 items-center justify-center rounded-xl border text-slate-800 hover:bg-slate-100/90 ${
                showGlobalPacketFlow
                  ? 'border-emerald-400/70 bg-emerald-50/90 shadow-[0_0_0_1px_rgba(52,211,153,0.25)]'
                  : 'border-transparent hover:border-slate-300'
              }`}
              title={
                showGlobalPacketFlow
                  ? '전체 패킷 흐름 끄기 (완료된 장비만 표시)'
                  : '전체 패킷 흐름 켜기 (모든 링크·포트 흐름 표시)'
              }
              aria-pressed={showGlobalPacketFlow}
              aria-label={showGlobalPacketFlow ? '전체 패킷 흐름 끄기' : '전체 패킷 흐름 켜기'}
              onClick={() => {
                setShowGlobalPacketFlow((v) => {
                  const next = !v
                  if (next) setSimPaused(false)
                  return next
                })
              }}
            >
              {showGlobalPacketFlow ? (
                <Pause className="h-4 w-4" strokeWidth={2} />
              ) : (
                <Play className="h-4 w-4 pl-0.5" strokeWidth={2} />
              )}
            </button>
            <button
              type="button"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-transparent text-slate-700 hover:border-slate-300 hover:bg-slate-100/90"
              title="트래픽 배율 낮추기"
              aria-label="트래픽 배율 낮추기"
              onClick={() => setTrafficScale((s) => clamp(Number(s) - 0.25, 0.2, 4))}
            >
              <SkipBack className="h-4 w-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-transparent text-slate-700 hover:border-slate-300 hover:bg-slate-100/90"
              title="멈춤 — 시뮬 일시정지 및 전체 흐름 끄기"
              aria-label="멈춤"
              onClick={() => {
                setSimPaused(true)
                setShowGlobalPacketFlow(false)
              }}
            >
              <Square className="h-3.5 w-3.5" strokeWidth={2.25} />
            </button>
            <button
              type="button"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-transparent text-slate-700 hover:border-slate-300 hover:bg-slate-100/90"
              title="트래픽 배율 높이기"
              aria-label="트래픽 배율 높이기"
              onClick={() => setTrafficScale((s) => clamp(Number(s) + 0.25, 0.2, 4))}
            >
              <SkipForward className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(255,255,255,0.7),transparent_45%)] opacity-90" />
          <canvas ref={particleCanvasRef} className="absolute inset-0 pointer-events-none" />

                    {nodes.map((n) => {
            const d = deviceById.get(n.deviceId)
            if (!d) return null
            const isSelected = selectedNodeIds.includes(n.id)
            const metrics = getNodeCardMetrics(n, d)
            const { w: dw, h: dh, totalH } = metrics
            const portsCount = nodePortCount(n)
            const anchors = getPortAnchors(n, portsCount, d)
            const shownName = (typeof n.displayName === 'string' && n.displayName.trim()) || d.name
            const isEditing = editingNodeName?.nodeId === n.id
            const chassisTop = NODE_PORT_STRIP_H + NODE_IMG_GAP
            return (
              <div
                key={n.id}
                title="클릭: 선택 · 더블클릭: 포트 설정 · Ctrl(⌘)+드래그: 이동"
                className={`absolute z-10 -translate-x-1/2 -translate-y-1/2 select-none touch-none ${
                  isSelected ? 'ring-2 ring-blue-400/70 ring-offset-2 ring-offset-[#f4f5f8] rounded-xl' : ''
                } ${deviceWireMode ? 'cursor-crosshair' : ''}`}
                style={{
                  left: n.x,
                  top: n.y,
                  width: dw,
                  height: totalH,
                }}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (!e.isPrimary) return
                  if ((e.ctrlKey || e.metaKey) && e.button === 0) {
                    e.preventDefault()
                    e.stopPropagation()
                    beginNodeDragMove(n, e)
                    return
                  }
                  if (deviceWireMode && e.button === 0) beginWireFromDevice(e, n)
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (skipNodeClickRef.current) return
                  if (didCtrlDragRef.current) return
                  setSelectedWireKey(null)
                  setPendingCanvasRemove(false)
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
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  if (skipNodeClickRef.current) return
                  setSelectedWireKey(null)
                  setNodeSelection({ ids: [n.id], focus: n.id })
                }}
              >
                <div
                  className="pointer-events-none absolute inset-0 rounded-lg shadow-[0_8px_28px_-12px_rgba(15,23,42,0.2)]"
                  aria-hidden
                />
                <div
                  className="absolute left-0 right-0 overflow-hidden bg-white"
                  style={{ top: chassisTop, width: dw, height: dh }}
                >
                  <div className="relative h-full w-full rounded-lg border-2 border-dotted border-slate-800 bg-white p-[2px]">
                    <img
                      className="pointer-events-none block h-full w-full max-w-none rounded-md object-cover bg-white"
                      width={dw}
                      height={dh}
                      src={d.imageUrl}
                      alt={d.name}
                      draggable={false}
                    />
                    {isEditing ? (
                      <input
                        autoFocus
                        value={editingNodeName?.value ?? ''}
                        className="pointer-events-auto absolute inset-0 z-[1] rounded-md border border-slate-300 bg-white/90 px-2 py-1 text-center text-[14px] font-semibold text-slate-900 shadow-sm outline-none focus:ring-2 focus:ring-blue-400/60"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setEditingNodeName((cur) => (cur ? { ...cur, value: e.target.value } : cur))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditingNodeName(null)
                          if (e.key === 'Enter') {
                            e.currentTarget.blur()
                          }
                        }}
                        onBlur={() => {
                          const next = (editingNodeName?.value ?? '').trim()
                          setNodes((prev) =>
                            prev.map((x) =>
                              x.id === n.id ? { ...x, displayName: next.length ? next : undefined } : x,
                            ),
                          )
                          setEditingNodeName(null)
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="pointer-events-auto absolute inset-0 z-[1] flex items-center justify-center truncate px-2 text-center text-[14px] font-semibold leading-tight tracking-tight text-slate-800 [text-shadow:0_0_4px_rgba(255,255,255,0.95),0_1px_2px_rgba(255,255,255,0.85)]"
                        title="더블클릭해서 이름 수정"
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setEditingNodeName({ nodeId: n.id, value: shownName })
                        }}
                      >
                        {shownName}
                      </button>
                    )}
                  </div>
                </div>

                {anchors.map((seg, i) => {
                  if (!seg?.a) return null
                  const pmode = n.ports?.[i]?.mode
                  const portDisabled = migratePortMode(pmode) === 'disabled'
                  const left = seg.a.x - n.x + dw / 2
                  const top = seg.a.y - n.y + totalH / 2
                  const handleTitle = `${portHandleLabel(n, portsCount, i)} (${portCanvasBadgeNumber(i)}번)${
                    portDisabled ? ' · 비활성' : ''
                  }`
                  const picked = linkPick?.nodeId === n.id && linkPick?.portIndex === i
                  const tone = canvasPortToneClass(pmode)
                  const badgeCls = `flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-[10px] font-bold tabular-nums leading-none ${tone} ${
                    portDisabled ? 'opacity-50' : ''
                  } ${picked ? 'ring-2 ring-amber-400 ring-offset-1 scale-110' : ''} ${
                    linkMode && !portDisabled ? 'cursor-pointer hover:brightness-110' : ''
                  }`

                  if (linkMode) {
                    return (
                      <button
                        key={`${n.id}-p-${i}`}
                        type="button"
                        title={handleTitle}
                        className={`absolute z-20 -translate-x-1/2 -translate-y-1/2 ${badgeCls}`}
                        style={{ left, top }}
                        onClick={(e) => onPortHandleClick(n.id, i, e)}
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        {portCanvasBadgeNumber(i)}
                      </button>
                    )
                  }
                  return (
                    <div
                      key={`${n.id}-p-${i}`}
                      className={`pointer-events-none absolute z-[5] -translate-x-1/2 -translate-y-1/2 ${badgeCls}`}
                      style={{ left, top }}
                      title={handleTitle}
                    >
                      {portCanvasBadgeNumber(i)}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-center gap-4 border-t border-[rgba(255,255,255,0.06)] bg-[#25262c] px-4 py-2.5">
          <button
            type="button"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(255,255,255,0.12)] bg-[#2f3038] text-[#eaf6ff] shadow-inner hover:bg-[#3a3b46]"
            onClick={() => setSimPaused((p) => !p)}
            title={simPaused ? '재생' : '일시정지'}
            aria-label={simPaused ? '재생' : '일시정지'}
          >
            {simPaused ? <Play className="h-5 w-5 pl-0.5" strokeWidth={1.75} /> : <Pause className="h-5 w-5" strokeWidth={1.75} />}
          </button>
          <label className="flex min-w-[220px] max-w-md flex-1 flex-col gap-1 px-2">
            <span className="flex items-center gap-2 text-[10px] text-[rgba(180,190,200,0.9)]">
              <Timer className="h-3.5 w-3.5 opacity-80" strokeWidth={1.75} aria-hidden />
              시뮬 속도 · 트래픽 배율 (패킷 속도·밀도) ×{trafficScale.toFixed(2)}
            </span>
            <input
              type="range"
              min={0.2}
              max={4}
              step={0.05}
              value={trafficScale}
              onChange={(e) => setTrafficScale(Number(e.target.value))}
              className="w-full accent-[rgba(130,210,150,0.9)]"
            />
          </label>
        </footer>
      </main>

      <aside className="order-4 border-l border-[var(--border)] flex min-h-0 min-w-0 flex-col overflow-hidden backdrop-blur bg-[var(--panel)]">
        <div className="shrink-0 border-b border-[var(--border)] p-4">
          <div className="text-left text-sm font-semibold tracking-wide text-[rgba(130,210,150,0.95)] text-[var(--text-h)]">
            [연결 설정]
          </div>
          <p className="mt-1.5 text-left text-[11px] leading-snug opacity-75">
            장비 간 케이블·포트 간 링크를 켠 뒤 캔버스에서 클릭으로 연결합니다.
          </p>
        </div>
        <div className="connection-sidebar-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-y-contain p-4">
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                setDeviceWireMode((v) => {
                  const next = !v
                  if (next) {
                    setLinkMode(false)
                    setLinkPick(null)
                  } else {
                    setWireDrag(null)
                    wireDragActiveRef.current = false
                  }
                  return next
                })
              }}
              className={`w-full rounded-xl border px-3 py-2.5 text-left text-xs font-medium ${
                deviceWireMode
                  ? 'border-[rgba(130,210,150,0.55)] bg-[rgba(60,120,80,0.2)] text-[var(--text-h)] shadow-[0_0_24px_-12px_rgba(100,200,130,0.55)]'
                  : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] opacity-90 hover:opacity-100'
              }`}
            >
              {deviceWireMode ? '장비 연결 중… (두 장비를 순서대로 클릭)' : '장비 연결'}
            </button>
            <button
              type="button"
              onClick={() => {
                setLinkMode((v) => {
                  const next = !v
                  if (next) {
                    setDeviceWireMode(false)
                    setWireDrag(null)
                    wireDragActiveRef.current = false
                  }
                  setLinkPick(null)
                  return next
                })
              }}
              className={`w-full rounded-xl border px-3 py-2.5 text-left text-xs font-medium ${
                linkMode
                  ? 'border-[rgba(34,211,238,0.55)] bg-[rgba(34,211,238,0.12)] text-[var(--text-h)] shadow-[0_0_24px_-12px_rgba(34,211,238,0.8)]'
                  : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] opacity-90 hover:opacity-100'
              }`}
            >
              {linkMode ? '포트 연결 중…' : '포트 연결'}
            </button>
          </div>
          {linkMode && !linkPick ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2 text-left text-[10px] leading-snug text-[rgba(180,200,220,0.9)]">
              단방향 포트는 <strong>첫 클릭 → 두 번째 클릭</strong> 순서가 패킷 방향입니다.
            </div>
          ) : null}
          {links.length > 0 ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--panel-2)] p-2.5">
              <div className="shrink-0 text-[11px] opacity-75">연결된 링크 (양쪽 [완료] 후 패킷 이동)</div>
              <p className="m-0 shrink-0 text-left text-[10px] leading-snug text-[rgba(180,200,220,0.92)]">
                캔버스에서 <strong>케이블(선)</strong>을 클릭한 뒤 <strong>Delete</strong> 키로 바로 삭제할 수 있습니다. 양방향 쌍은 함께 제거됩니다.
              </p>
              <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-2 overflow-y-auto p-0">
                {links.map((lk) => {
                  const na = nodes.find((n) => n.id === lk.from.nodeId)
                  const nb = nodes.find((n) => n.id === lk.to.nodeId)
                  const da = na ? deviceById.get(na.deviceId) : null
                  const db = nb ? deviceById.get(nb.deviceId) : null
                  const naLabel = da?.name ?? '?'
                  const nbLabel = db?.name ?? '?'
                  const wk = wireSelectionKeyForLink(lk)
                  const rowSel = selectedWireKey != null && selectedWireKey === wk
                  return (
                    <li
                      key={lk.id}
                      data-wire-key={wk}
                      className={`flex shrink-0 flex-col gap-1.5 rounded-lg border px-2 py-2 text-[var(--text-h)] transition-colors ${
                        rowSel
                          ? 'border-[rgba(251,191,36,0.75)] bg-[rgba(251,191,36,0.14)] shadow-[0_0_0_1px_rgba(245,158,11,0.35)]'
                          : 'border-[var(--border)] bg-[var(--panel)]'
                      }`}
                    >
                      <span className="text-[11px] leading-snug opacity-90 break-words">
                        {naLabel} P{lk.from.portIndex + 1} → {nbLabel} P{lk.to.portIndex + 1}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] opacity-70">트래픽</span>
                        <input
                          type="number"
                          min={0.2}
                          max={5}
                          step={0.1}
                          value={lk.traffic ?? 1}
                          title="이 링크 상대 트래픽"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-right text-[11px]"
                          onChange={(e) => {
                            const v = Number(e.target.value)
                            setLinksTracked((prev) =>
                              prev.map((x) =>
                                x.id === lk.id ? { ...x, traffic: clamp(Number.isFinite(v) ? v : 1, 0.2, 5) } : x,
                              ),
                            )
                          }}
                        />
                        <button
                          type="button"
                          className="shrink-0 rounded-lg border border-[rgba(248,113,113,0.35)] px-2 py-0.5 text-[10px]"
                          onClick={() => {
                            setSelectedWireKey((cur) => {
                              if (!cur) return cur
                              if (lk.pairId && cur === `pair:${lk.pairId}`) return null
                              if (!lk.pairId && cur === `id:${lk.id}`) return null
                              return cur
                            })
                            setLinksTracked((prev) => {
                              if (lk.pairId) return prev.filter((x) => x.pairId !== lk.pairId)
                              return prev.filter((x) => x.id !== lk.id)
                            })
                          }}
                        >
                          삭제
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
        </div>
      </aside>

      <aside
        ref={hardwarePortSidebarRef}
        className="order-2 border-r border-[var(--border)] flex min-h-0 min-w-0 flex-col overflow-hidden backdrop-blur bg-[var(--panel)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] p-4">
          <div className="text-[var(--text-h)] text-left text-lg font-medium tracking-tight">
            하드웨어 포트 설정
          </div>
          {selectedNode ? (
            <button
              type="button"
              className="rounded-xl border border-[var(--border)] bg-transparent px-3 py-2 text-[var(--text-h)] hover:shadow-[0_12px_35px_-24px_rgba(34,211,238,0.75)] hover:border-[rgba(34,211,238,0.35)]"
              onClick={() => attemptClosePortInspector()}
            >
              닫기
            </button>
          ) : null}
        </div>

        {!selectedNode || !selectedDevice ? (
          <div className="detail-sidebar-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4 text-left text-sm opacity-85">
            메인 캔버스에서 배치된 장비를 <strong>더블클릭</strong>하면 이 사이드바에{' '}
            <strong>하드웨어 포트 설정</strong>이 표시됩니다. 옵션 변경은 즉시 캔버스에 반영됩니다. 변경 후 패널
            밖을 클릭하면 <strong>적용</strong> 또는 <strong>저장하지 않고 나가기</strong>를 선택할 수 있습니다. 장비
            위치는{' '}
            <strong>Ctrl 또는 ⌘</strong>를 누른 채 드래그할 때만 옮길 수 있습니다. 여러 장비는{' '}
            <strong>Shift+클릭</strong>으로 선택한 뒤, 그중 하나를 Ctrl(⌘) 드래그하면 함께 이동합니다.
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="detail-sidebar-scroll flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-y-contain px-4 pt-4 pb-3">
            <div className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--panel-2)] p-3">
              <img className="h-12 w-12 rounded-2xl object-cover" src={selectedDevice.imageUrl} alt="" />
              <div className="min-w-0">
                <div className="text-sm text-[var(--text-h)] truncate">{selectedDevice.name}</div>
                <div className="text-xs opacity-75">
                  총 포트 {detailPortCount}개 — 기본 MGMT 1·MGMT 2·Console, 아래에서 개수·모드 조정
                </div>
              </div>
            </div>

            {selectedNode.animEnabled && portsSessionDirty ? (
              <div className="rounded-xl border border-[rgba(250,204,21,0.35)] bg-[rgba(250,204,21,0.08)] px-3 py-2 text-left text-xs text-[rgba(250,250,210,0.95)]">
                변경 사항이 아직 확정되지 않았습니다. [완료]를 눌러 반영하세요.
              </div>
            ) : null}

            <div className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[rgba(0,0,0,0.1)] p-3">
              <div className="text-xs font-medium text-[var(--text-h)]">기본 포트 (M1 · M2 · C)</div>
              <div className="flex flex-nowrap gap-1.5" role="group" aria-label="MGMT·Console 포트 활성화">
                {DEFAULT_PORT_UI_LABELS.map((label, i) => {
                  const p = draftPorts[i] ?? { mode: 'disabled', mirrorSourcePort: 1, connectionSourcePort: 1 }
                  const active = isFixedSlotActive(p.mode)
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      title={
                        active
                          ? `${label} 비활성화 (양방향 트래픽 끔)`
                          : `${label} 활성화 (양방향 트래픽)`
                      }
                      className={`min-w-0 flex-1 rounded-lg border px-2 py-2 text-center text-xs font-bold tabular-nums transition-colors ${
                        active
                          ? 'border-emerald-400/70 bg-emerald-50/90 text-emerald-950 shadow-[0_0_0_1px_rgba(52,211,153,0.25)]'
                          : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] opacity-75 hover:border-slate-400'
                      }`}
                      onClick={() => toggleFixedPortSlot(i)}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <p className="text-[10px] leading-snug opacity-75">
                한 번 누르면 활성(양방향 트래픽), 다시 누르면 비활성입니다. M1·M2는 상장비, C는 하장비 양방향으로
                표시됩니다.
              </p>
            </div>

            <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border)] bg-[rgba(0,0,0,0.1)] p-3">
              <div
                className="text-xs leading-tight text-[var(--text-h)] whitespace-nowrap overflow-hidden text-ellipsis"
                title={`추가 포트 수 (M1·M2·C 제외 · 총 ${detailPortCount}개)`}
              >
                추가 포트 수{' '}
                <span className="opacity-70">(고정 3슬롯 제외 · 총 {detailPortCount}개)</span>
              </div>
              <div className="flex flex-nowrap gap-1 overflow-x-auto" role="group" aria-label="추가 포트 수">
                {EXTRA_PORT_PRESETS.map((n) => {
                  const active = !customExtraPortUI && extraPortCount === n
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={active}
                      className={`shrink-0 rounded-md border px-2 py-1 text-xs font-semibold tabular-nums ${
                        active
                          ? 'border-[var(--accent-border)] bg-[rgba(167,139,250,0.18)] text-[var(--text-h)]'
                          : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] hover:border-[rgba(34,211,238,0.35)]'
                      }`}
                      onClick={() => setExtraPortCountPreset(n)}
                    >
                      {n}
                    </button>
                  )
                })}
                <button
                  type="button"
                  aria-pressed={customExtraPortUI}
                  className={`shrink-0 rounded-md border px-2 py-1 text-xs font-semibold ${
                    customExtraPortUI
                      ? 'border-[var(--accent-border)] bg-[rgba(167,139,250,0.18)] text-[var(--text-h)]'
                      : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-h)] hover:border-[rgba(34,211,238,0.35)]'
                  }`}
                  onClick={() => setCustomExtraPortUI(true)}
                >
                  기타
                </button>
              </div>
              {customExtraPortUI ? (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 text-xs text-[var(--text-h)]">직접 입력</span>
                  <input
                    type="number"
                    min={1}
                    max={48}
                    className="w-full min-w-0 rounded-lg border border-[var(--border)] bg-[var(--panel-2)] px-2 py-1.5 text-sm text-[var(--text-h)] outline-none focus:border-[var(--accent-border)]"
                    value={extraPortCount}
                    onChange={(e) => {
                      const raw = Number(e.target.value)
                      if (!Number.isFinite(raw)) return
                      setExtraPortCountPreset(raw)
                    }}
                  />
                </label>
              ) : null}
            </div>

            <div className="flex flex-col gap-2.5">
              {Array.from({ length: detailPortCount }, (_, i) => {
                if (i < FIXED_MGMT_SLOT_COUNT) return null
                const p = draftPorts[i] ?? { mode: 'disabled', mirrorSourcePort: 1, connectionSourcePort: 1 }
                const defaultMirrorSrc =
                  detailPortCount < 2
                    ? 1
                    : i === 0
                      ? Math.min(2, detailPortCount)
                      : Math.min(1, detailPortCount)
                return (
                  <div key={i} className="flex flex-col gap-1.5 rounded-xl border border-[var(--border)] border-opacity-60 bg-[rgba(0,0,0,0.12)] p-2.5">
                    <div className="grid grid-cols-[92px_1fr] gap-2.5 items-center">
                      <div className="text-left text-xs text-[var(--text-h)] opacity-90">
                        <span className="font-medium">{defaultPortSlotLabel(i)}</span>
                        {i < DEFAULT_PORT_UI_LABELS.length ? (
                          <span className="block text-[10px] font-normal opacity-70">슬롯 {i + 1}</span>
                        ) : (
                          <span className="block text-[10px] font-normal opacity-70">
                            링크·캔버스: P{i + 1}
                          </span>
                        )}
                      </div>
                      <select
                        className="rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2.5 text-[var(--text-h)] outline-none focus:border-[var(--accent-border)] focus:ring-4 focus:ring-[color:rgba(167,139,250,0.18)]"
                        value={p.mode}
                        onChange={(e) => {
                          const mode = e.target.value
                          setDraftPorts((prev) => {
                            const next = prev.slice()
                            const msp =
                              mode === 'mirror'
                                ? clamp(
                                    (p.mirrorSourcePort ?? defaultMirrorSrc) === i + 1
                                      ? defaultMirrorSrc
                                      : p.mirrorSourcePort ?? defaultMirrorSrc,
                                    1,
                                    detailPortCount,
                                  )
                                : 1
                            const csp =
                              mode === 'duplex_lower' || mode === 'duplex_upper'
                                ? clamp(
                                    (p.connectionSourcePort ?? defaultMirrorSrc) === i + 1
                                      ? defaultMirrorSrc
                                      : p.connectionSourcePort ?? defaultMirrorSrc,
                                    1,
                                    detailPortCount,
                                  )
                                : 1
                            next[i] = { ...p, mode, mirrorSourcePort: msp, connectionSourcePort: csp }
                            return next
                          })
                        }}
                      >
                        <option value="unidirectional">단방향</option>
                        <option value="duplex_upper">상장비 양방향</option>
                        <option value="duplex_lower">하장비 양방향</option>
                        <option value="mirror" disabled={detailPortCount < 2}>
                          미러 (분석 출구)
                        </option>
                        <option value="disabled">비활성</option>
                      </select>
                    </div>
                    {p.mode === 'mirror' ? (
                      <div className="grid grid-cols-[92px_1fr] gap-2.5 items-center pl-0">
                        <div className="text-left text-[10px] leading-tight text-[var(--text)] opacity-80 whitespace-nowrap">
                          복제할 소스 포트
                        </div>
                        <select
                          className="rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2 text-[var(--text-h)] text-sm outline-none focus:border-[rgba(250,204,21,0.45)] focus:ring-4 focus:ring-[color:rgba(250,204,21,0.12)]"
                          value={clamp(p.mirrorSourcePort ?? 1, 1, detailPortCount)}
                          onChange={(e) => {
                            let v = Number(e.target.value)
                            if (v === i + 1) v = i === 0 ? 2 : 1
                            setDraftPorts((prev) => {
                              const next = prev.slice()
                              next[i] = {
                                ...p,
                                mirrorSourcePort: clamp(v, 1, detailPortCount),
                              }
                              return next
                            })
                          }}
                        >
                          {Array.from({ length: detailPortCount }, (_, s) => (
                            <option key={s} value={s + 1} disabled={s === i} title={`캔버스 P${s + 1}`}>
                              {defaultPortSlotLabel(s)}
                              {s === i ? ' (이 포트)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : isDuplexMode(p.mode) ? (
                      <div className="grid grid-cols-[92px_1fr] gap-2.5 items-center pl-0">
                        <div className="text-left text-[10px] leading-tight text-[var(--text)] opacity-80 whitespace-nowrap">
                          연결할 소스 포트
                        </div>
                        <select
                          className="rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2 text-[var(--text-h)] text-sm outline-none focus:border-[rgba(148,163,184,0.45)] focus:ring-4 focus:ring-[color:rgba(148,163,184,0.12)]"
                          value={clamp(p.connectionSourcePort ?? 1, 1, detailPortCount)}
                          onChange={(e) => {
                            let v = Number(e.target.value)
                            if (v === i + 1) v = i === 0 ? 2 : 1
                            setDraftPorts((prev) => {
                              const next = prev.slice()
                              next[i] = {
                                ...p,
                                connectionSourcePort: clamp(v, 1, detailPortCount),
                              }
                              return next
                            })
                          }}
                        >
                          {Array.from({ length: detailPortCount }, (_, s) => (
                            <option key={s} value={s + 1} disabled={s === i} title={`캔버스 P${s + 1}`}>
                              {defaultPortSlotLabel(s)}
                              {s === i ? ' (이 포트)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>

            <button
              className="mt-1 rounded-xl border border-[var(--accent-border)] bg-[rgba(167,139,250,0.14)] px-3 py-2.5 text-[var(--text-h)] hover:shadow-[0_14px_40px_-24px_rgba(167,139,250,0.75)] disabled:opacity-40 disabled:pointer-events-none"
              type="button"
              onClick={applyPortConfig}
              disabled={!portsSessionDirty && selectedNode.animEnabled}
            >
              완료
            </button>

            <div className="text-left text-xs opacity-80 leading-relaxed">
              <strong>[완료]</strong> 후 입력은 바깥→장비로, 출력은 장비→바깥으로 흐름을 냅니다. 미러는 지정 소스
              포트를 이 출구에서 노란 입자로 복제합니다. <strong>양방향</strong> 포트가 연결에 참여하면 같은 구간에
              역방향 링크가 하나 더 생겨 평행한 두 선으로 오가는 트래픽을 표시합니다(링크 방향 기준 화면에서 아래로
              가는 쪽 청색, 위로 가는 쪽 적색). 링크 삭제 시 양방향 쌍은 함께 제거됩니다.{' '}
              <strong>트래픽 배율</strong>·링크별 수치로 속도·밀도를 조절할 수 있습니다.
            </div>
          </div>
          </div>
        )}
      </aside>

      {portExitPrompt ? (
        <div
          ref={portExitModalRef}
          className="fixed inset-0 z-[200] flex items-center justify-center bg-[rgba(2,6,23,0.55)] p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="port-exit-dialog-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--panel)] p-4 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.65)]">
            <div id="port-exit-dialog-title" className="text-left text-base font-semibold text-[var(--text-h)]">
              하드웨어 포트 설정
            </div>
            <p className="mt-2 text-left text-sm leading-relaxed text-[var(--text-h)] opacity-85">
              {portsSessionDirty
                ? '변경 내용을 적용하고 나갈까요, 아니면 열었을 때 상태로 되돌리고 나갈까요?'
                : '설정 패널을 닫을까요?'}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                className="rounded-xl border border-[var(--accent-border)] bg-[rgba(167,139,250,0.14)] px-3 py-2.5 text-sm font-medium text-[var(--text-h)] hover:shadow-[0_14px_40px_-24px_rgba(167,139,250,0.75)]"
                onClick={confirmPortApplyAndExit}
              >
                적용
              </button>
              <button
                type="button"
                className="rounded-xl border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2.5 text-sm text-[var(--text-h)] hover:border-[rgba(148,163,184,0.45)]"
                onClick={discardPortChangesAndExit}
              >
                저장하지 않고 나가기
              </button>
            </div>
          </div>
        </div>
      ) : null}
      </div>
    </div>
  )
}

export default App