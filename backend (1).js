const FILE = 'budget.json'
const DEFAULT_SETTINGS = {
  rate: 1400,          // 적용 환율 (원/미화 1달러)
  defaultLimit: 0,     // 기본 이용 한도(원). 0이면 무제한
  warnRatio: 0.8,      // 경고 시점
  perCallMax: 0,       // 1회 최대 이용금액(원). 0이면 미적용
  expectOut: 1500,     // 사전 산정용 예상 출력 토큰 수
  prices: [            // 모델명에 match가 포함되면 적용 (미화 달러 / 100만 토큰)
    { match: 'flash', input: 1.5, output: 7.5 }
  ],
  fallback: { input: 4, output: 24 } // 요금표에 없는 모델 (보수적으로 산정)
}

let state = { settings: { ...DEFAULT_SETTINGS }, chats: {} }
let loaded = false
let currentChatId = null
let lastUserId
const pending = new Map()
const genModel = new Map()
const warned = new Set()
const charged = new Set() // [수정] 동일 generationId 중복 산정 방지

async function load() {
  if (loaded) return
  try {
    const data = await spindle.storage.getJson(FILE, { fallback: null })
    if (data) {
      state = {
        settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
        chats: data.chats || {},
        appliedCharges: Array.isArray(data.appliedCharges) ? data.appliedCharges : []
      }
    }
  } catch (e) { spindle.log.warn('불러오기 실패: ' + e) }
  loaded = true
}
function save() {
  return spindle.storage.setJson(FILE, state).catch(e => spindle.log.error('저장 실패: ' + e))
}

function chatRec(id) {
  if (!state.chats[id]) state.chats[id] = { spentUsd: 0, limit: null, count: 0, estimated: 0 }
  return state.chats[id]
}
const limitOf = rec => (rec.limit == null ? state.settings.defaultLimit : rec.limit)
const spentKrw = rec => (rec.spentUsd || 0) * state.settings.rate
const won = n => Math.round(n).toLocaleString('ko-KR')

function priceFor(model) {
  const m = (model || '').toLowerCase()
  for (const p of state.settings.prices) {
    if (p.match && m.includes(String(p.match).toLowerCase())) return p
  }
  return state.settings.fallback
}

// 추정 산정: 영문 4자≈1토큰, 한글 등 1자≈1토큰 (보수적 산정)
function estTokens(text) {
  if (!text) return 0
  let ascii = 0, other = 0
  for (const ch of text) (ch.charCodeAt(0) < 128 ? ascii++ : other++)
  return Math.ceil(ascii / 4 + other)
}
function msgText(m) {
  if (typeof m.content === 'string') return m.content
  if (Array.isArray(m.content)) return m.content.map(p => p.text || p.content || '').join('')
  return ''
}

function pushState() {
  const id = currentChatId
  const rec = id ? (state.chats[id] || { spentUsd: 0, limit: null, count: 0, estimated: 0 }) : null
  const payload = {
    type: 'state',
    chatId: id,
    settings: state.settings,
    chat: rec && { ...rec, spentKrw: spentKrw(rec), effLimit: limitOf(rec), custom: rec.limit != null }
  }
  try {
    lastUserId ? spindle.sendToFrontend(payload, lastUserId) : spindle.sendToFrontend(payload)
  } catch (e) {}
}

async function charge(chatId, inTok, outTok, model, exact, extra) {
  const rec = chatRec(chatId)
  const p = priceFor(model)
  const usd = (inTok / 1e6) * p.input + (outTok / 1e6) * p.output
  rec.spentUsd += usd
  // [수정] 기억 정리 같은 부가 호출은 응답 건수에서 빼고 따로 집계
  if (extra) { rec.extraUsd = (rec.extraUsd || 0) + usd; rec.extraCount = (rec.extraCount || 0) + 1 }
  else rec.count += 1
  if (!exact) rec.estimated = (rec.estimated || 0) + 1
  if (model) rec.lastModel = model
  await save()

  const s = state.settings
  const callKrw = usd * s.rate
  if (!extra && s.perCallMax > 0 && callKrw > s.perCallMax) {
    spindle.toast.warning(
      `금회 응답 금액(${won(callKrw)}원)이 1회 최대 이용금액(${won(s.perCallMax)}원)을 초과하였습니다.`,
      { title: '이용금액 안내' }
    )
  }

  const limit = limitOf(rec)
  if (limit > 0) {
    const ratio = spentKrw(rec) / limit
    if (ratio >= 1) {
      spindle.toast.warning(
        `채팅방 이용 한도에 도달하였습니다(사용액 ${won(spentKrw(rec))}원 / 한도 ${won(limit)}원). 다음 요청부터 전송이 제한됩니다.`,
        { title: '이용금액 안내' }
      )
    } else if (ratio >= s.warnRatio && !warned.has(chatId)) {
      warned.add(chatId)
      spindle.toast.info(
        `채팅방 이용 한도의 ${Math.floor(ratio * 100)}%를 사용하였습니다.`,
        { title: '이용금액 안내' }
      )
    }
  }
  pushState()
}

// ---- [추가] 내 채팅 앱(my_chat)의 기억 정리 비용 가져오기 ----
const CHARGE_ENDPOINT = 'my_chat.memory.charges'
let pulling = null
function pullCharges() {
  if (pulling) return pulling
  pulling = (async () => {
    try {
      if (!spindle.rpcPool || !spindle.rpcPool.read) return
      const list = await spindle.rpcPool.read(CHARGE_ENDPOINT).catch(() => null)
      if (!Array.isArray(list) || !list.length) return
      await load()
      const applied = new Set(state.appliedCharges || [])
      let changed = false
      for (const c of list) {
        if (!c || !c.id || applied.has(c.id) || !c.chatId) continue
        applied.add(c.id); changed = true
        state.appliedCharges = [...applied].slice(-600)
        await charge(c.chatId, Number(c.input) || 0, Number(c.output) || 0, c.model || 'flash', !!c.exact, true)
      }
      if (changed) await save()
    } catch (e) { spindle.log.warn('기억 정리 비용 가져오기 실패: ' + e) }
    finally { pulling = null }
  })()
  return pulling
}
setInterval(() => { pullCharges() }, 60000)

// ---- 전송 전 검사 ----
const caps = (spindle.host && spindle.host.capabilities) || {}
const canRequire = (caps['required-interceptors-v1'] || 0) >= 1

class BlockError extends Error {}

function blockSend(msg) {
  spindle.toast.error(msg, { title: '전송 제한 안내', duration: 8000 })
  pushState()
  if (canRequire) throw new BlockError('chat_budget: ' + msg)
  return [{ role: 'user', content: 'Reply with exactly: [전송 제한]' }]
}

// [수정] required 인터셉터는 예외가 나면 생성 자체가 중단되므로,
//        의도한 차단(BlockError) 외의 오류는 기록만 하고 원래 메시지를 그대로 전달
async function interceptor(messages, context) {
  try {
    return await check(messages, context)
  } catch (e) {
    if (e instanceof BlockError) throw e
    spindle.log.error('검사 중 오류(전송은 허용): ' + e)
    return messages
  }
}

async function check(messages, context) {
  await load()
  if (context && context.userId) lastUserId = context.userId
  const chatId = context && context.chatId
  if (!chatId) return messages
  currentChatId = chatId

  await Promise.race([pullCharges(), new Promise(r => setTimeout(r, 1500))])
  const rec = chatRec(chatId)
  const limit = limitOf(rec)
  if (limit > 0 && spentKrw(rec) >= limit) {
    return blockSend(
      `채팅방 이용 한도를 초과하여 전송이 제한되었습니다(사용액 ${won(spentKrw(rec))}원 / 한도 ${won(limit)}원). 한도 변경 또는 누적금액 초기화 후 이용하시기 바랍니다.`
    )
  }

  let text = ''
  for (const m of messages || []) text += msgText(m)
  const estIn = estTokens(text)

  const s = state.settings
  if (s.perCallMax > 0) {
    // [수정] spindle.connections.get은 문서에 없는 API이므로, 있을 때만 사용하고
    //        없으면 이 채팅방의 직전 응답 모델(lastModel)로 단가를 판정
    let model = rec.lastModel || null
    try {
      const cs = spindle.connections
      if (context.connectionId && cs && typeof cs.get === 'function') {
        const conn = await cs.get(context.connectionId)
        if (conn && conn.model) model = conn.model
      }
    } catch (e) {}
    const p = priceFor(model)
    const estKrw = ((estIn * p.input + s.expectOut * p.output) / 1e6) * s.rate
    if (estKrw > s.perCallMax) {
      return blockSend(
        `금회 요청 예상 금액(${won(estKrw)}원)이 1회 최대 이용금액(${won(s.perCallMax)}원)을 초과하여 전송이 제한되었습니다. 대화 분량을 줄이시거나 환경 설정에서 1회 최대 이용금액을 변경하시기 바랍니다.`
      )
    }
  }

  pending.set(chatId, { estIn })
  return messages
}

// [수정] 권한이 없으면 등록·구독이 조용히 무시되므로, 권한 허용 시점에 다시 등록
const hasPerm = name => {
  try { return !spindle.permissions || spindle.permissions.has(name) } catch (e) { return true }
}
let interceptorOn = false
let genEventsOn = false

function registerInterceptorOnce() {
  if (interceptorOn || !hasPerm('interceptor')) return
  if (canRequire) spindle.registerInterceptor(interceptor, { priority: 1000, required: true })
  else spindle.registerInterceptor(interceptor, 1000)
  interceptorOn = true
}

// ---- 이벤트 ----
spindle.on('CHAT_SWITCHED', p => { currentChatId = (p && p.chatId) || null; pushState() })
// [수정] CHAT_CHANGED는 채팅 변경 알림이므로 현재 채팅방을 바꾸지 않고 화면만 갱신
spindle.on('CHAT_CHANGED', p => { if (p && p.chatId && p.chatId === currentChatId) pushState() })

function subscribeGenEventsOnce() {
  if (genEventsOn || !hasPerm('generation')) return
  genEventsOn = true
  spindle.on('GENERATION_STARTED', p => { if (p && p.generationId) genModel.set(p.generationId, p.model) })
  spindle.on('GENERATION_ENDED', onEnded)
  spindle.on('GENERATION_STOPPED', onStopped)
}

// [수정] 중지 후 ENDED가 이어서 오는 경우 등 같은 생성이 두 번 산정되지 않도록 확인
function firstCharge(generationId) {
  if (!generationId) return true
  if (charged.has(generationId)) return false
  charged.add(generationId)
  if (charged.size > 500) charged.delete(charged.values().next().value)
  return true
}

async function onEnded(p) {
  if (p && p.userId) lastUserId = p.userId
  await load()
  const chatId = p && p.chatId
  if (!chatId) return
  if (!p.error && !firstCharge(p.generationId)) return
  let model = genModel.get(p.generationId)
  genModel.delete(p.generationId)
  const pend = pending.get(chatId)
  pending.delete(chatId)
  if (p.error) return

  let inTok = null, outTok = null, exact = false
  if (p.messageId && spindle.generate && spindle.generate.getBreakdown) {
    try {
      // [수정] 운영자 범위 확장일 경우를 대비해 userId를 함께 전달
      const b = await spindle.generate.getBreakdown(p.messageId, lastUserId)
      const u = b && b.usage
      if (u) {
        const i = u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount
        let o = null
        if (typeof u.completion_tokens === 'number') o = u.completion_tokens
        else if (typeof u.output_tokens === 'number') o = u.output_tokens
        else if (typeof u.candidatesTokenCount === 'number') o = u.candidatesTokenCount + (u.thoughtsTokenCount || 0)
        if (typeof i === 'number' && typeof o === 'number') { inTok = i; outTok = o; exact = true }
      }
      if (b && b.model) model = b.model
      if (inTok == null && b && typeof b.totalTokens === 'number') inTok = b.totalTokens
    } catch (e) { spindle.log.warn('사용량 조회 실패: ' + e) }
  }
  if (inTok == null) inTok = (pend && pend.estIn) || 0
  if (outTok == null) outTok = estTokens(p.content)
  await charge(chatId, inTok, outTok, model, exact)
}

async function onStopped(p) {
  await load()
  const chatId = p && p.chatId
  if (!chatId) return
  if (!firstCharge(p.generationId)) return
  const model = genModel.get(p.generationId)
  genModel.delete(p.generationId)
  const pend = pending.get(chatId)
  pending.delete(chatId)
  await charge(chatId, (pend && pend.estIn) || 0, estTokens(p.content), model, false)
}

registerInterceptorOnce()
subscribeGenEventsOnce()
spindle.on('PERMISSION_CHANGED', p => {
  if (!p || !p.granted) return
  if (p.permission === 'interceptor') registerInterceptorOnce()
  if (p.permission === 'generation') subscribeGenEventsOnce()
})

// ---- 화면과 통신 ----
spindle.onFrontendMessage(async (msg, userId) => {
  if (userId) lastUserId = userId
  await load()
  await Promise.race([pullCharges(), new Promise(r => setTimeout(r, 1500))])
  const id = currentChatId
  const t = msg && msg.type

  if (t === 'set_limit' && id) {
    chatRec(id).limit = msg.value == null ? null : Math.max(0, Number(msg.value) || 0)
    warned.delete(id)
    await save()
  } else if (t === 'reset' && id) {
    const r = chatRec(id)
    r.spentUsd = 0; r.count = 0; r.estimated = 0
    warned.delete(id)
    await save()
  } else if (t === 'settings') {
    const s = msg.settings || {}
    if (Number(s.rate) > 0) state.settings.rate = Number(s.rate)
    if (Number(s.defaultLimit) >= 0) state.settings.defaultLimit = Number(s.defaultLimit)
    if (Number(s.perCallMax) >= 0) state.settings.perCallMax = Number(s.perCallMax)
    if (Number(s.expectOut) > 0) state.settings.expectOut = Number(s.expectOut)
    if (Array.isArray(s.prices)) state.settings.prices = s.prices
    if (s.fallback) state.settings.fallback = s.fallback
    await save()
  }
  pushState()
})

load().then(pushState)
