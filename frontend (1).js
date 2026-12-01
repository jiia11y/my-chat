export function setup(ctx) {
  const tab = ctx.ui.registerDrawerTab({
    id: 'budget',
    title: '채팅 이용금액 관리',
    shortName: '이용금액',
    description: '채팅방별 이용금액 및 한도 관리',
    keywords: ['budget', 'cost', '한도', '예산', '요금', '이용금액'],
    iconSvg: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="7.5"/><path d="M6.5 7l1.5 6 2-5 2 5 1.5-6M6 10h8"/></svg>'
  })

  const removeStyle = ctx.dom.addStyle(`
    .cb-root{padding:12px;display:flex;flex-direction:column;gap:12px;color:var(--lumiverse-text)}
    .cb-card{padding:12px;background:var(--lumiverse-fill-subtle);border:1px solid var(--lumiverse-border);border-radius:var(--lumiverse-radius)}
    .cb-big{font-size:24px;font-weight:700}
    .cb-muted{font-size:12px;color:var(--lumiverse-text-muted)}
    .cb-bar{height:8px;border-radius:4px;background:var(--lumiverse-fill);overflow:hidden;margin:8px 0}
    .cb-bar>div{height:100%;background:#3b9c6e}
    .cb-bar.warn>div{background:#d9a21b}
    .cb-bar.over>div{background:#d9534f}
    .cb-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
    .cb-root input,.cb-root textarea{padding:8px;background:var(--lumiverse-fill);border:1px solid var(--lumiverse-border);border-radius:var(--lumiverse-radius);color:var(--lumiverse-text);font-size:14px}
    .cb-root input{flex:1;min-width:100px}
    .cb-root textarea{width:100%;min-height:80px;box-sizing:border-box;font-family:monospace}
    .cb-root button{padding:8px 12px;border-radius:var(--lumiverse-radius);border:1px solid var(--lumiverse-border);background:var(--lumiverse-fill);color:var(--lumiverse-text);font-size:14px}
    .cb-root label{font-size:12px;color:var(--lumiverse-text-muted);display:block;margin:8px 0 4px}
    .cb-root summary{cursor:pointer;font-weight:600}
  `)

  const root = document.createElement('div')
  root.className = 'cb-root'
  tab.root.appendChild(root)
  let st = null

  const won = n => Math.round(n).toLocaleString('ko-KR')
  function el(tag, props, ...kids) {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') e.className = v
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
      else e.setAttribute(k, v)
    }
    for (const k of kids.flat()) {
      if (k == null || k === false) continue
      e.append(k instanceof Node ? k : String(k))
    }
    return e
  }

  function render() {
    root.replaceChildren()
    if (!st) { root.append(el('p', { class: 'cb-muted' }, '조회 중입니다.')); return }
    const s = st.settings

    if (!st.chatId || !st.chat) {
      tab.setBadge(null)
      root.append(el('p', { class: 'cb-muted' },
        '조회할 채팅방이 없습니다. 채팅방을 여시거나 메시지를 1회 전송하시면 내역이 표시됩니다.'))
    } else {
      const c = st.chat
      const lim = c.effLimit
      const ratio = lim > 0 ? c.spentKrw / lim : 0
      const over = lim > 0 && ratio >= 1
      tab.setBadge(over ? '제한' : (lim > 0 && ratio >= s.warnRatio ? Math.floor(ratio * 100) + '%' : null))

      const fill = el('div')
      fill.style.width = Math.min(100, ratio * 100) + '%'
      const bar = el('div', { class: 'cb-bar' + (over ? ' over' : ratio >= s.warnRatio ? ' warn' : '') }, fill)

      root.append(el('div', { class: 'cb-card' },
        el('div', { class: 'cb-muted' }, '당해 채팅방 누적 이용금액'),
        el('div', { class: 'cb-big' }, won(c.spentKrw) + '원'),
        lim > 0 ? bar : null,
        el('div', { class: 'cb-muted' },
          lim > 0 ? `이용 한도: ${won(lim)}원 (${c.custom ? '개별 설정' : '기본 설정'})` : '이용 한도: 미설정'),
        s.perCallMax > 0 ? el('div', { class: 'cb-muted' }, `1회 최대 이용금액: ${won(s.perCallMax)}원`) : null,
        el('div', { class: 'cb-muted' },
          `응답 건수: ${c.count || 0}건 / 미화 환산: 약 $${(c.spentUsd || 0).toFixed(4)}` +
          (c.estimated ? ` (추정 산정 ${c.estimated}건 포함)` : '')),
        c.extraCount ? el('div', { class: 'cb-muted' }, `기억 정리: ${c.extraCount}회 / 약 ${won((c.extraUsd || 0) * s.rate)}원 (누적 이용금액에 포함)`) : null,
        over ? el('div', { class: 'cb-muted' }, '※ 이용 한도 초과로 전송이 제한된 상태입니다.') : null
      ))

      const limitInput = el('input', { type: 'number', inputmode: 'numeric', placeholder: '한도 금액(원), 0 입력 시 무제한' })
      if (c.custom) limitInput.value = c.limit
      root.append(el('div', {},
        el('label', {}, '당해 채팅방 이용 한도 설정'),
        el('div', { class: 'cb-row' },
          limitInput,
          // [수정] 빈 칸으로 등록하면 무제한(0)으로 저장되던 문제 방지
          el('button', { onclick: () => {
            if (limitInput.value.trim() === '') return
            ctx.sendToBackend({ type: 'set_limit', value: Number(limitInput.value) || 0 })
          } }, '등록'),
          el('button', { onclick: () => ctx.sendToBackend({ type: 'set_limit', value: null }) }, '기본 설정 적용')
        ),
        el('div', { class: 'cb-row', style: 'margin-top:8px' },
          el('button', {
            onclick: async () => {
              const { confirmed } = await ctx.ui.showConfirm({
                title: '누적 이용금액 초기화',
                message: '당해 채팅방의 누적 이용금액을 0원으로 초기화합니다. 본 조치는 실제 청구 금액에는 영향을 미치지 않습니다.',
                variant: 'warning',
                confirmLabel: '초기화'
              })
              if (confirmed) ctx.sendToBackend({ type: 'reset' })
            }
          }, '누적금액 초기화')
        )
      ))
    }

    // 환경 설정
    const rate = el('input', { type: 'number', inputmode: 'decimal' }); rate.value = s.rate
    const defLim = el('input', { type: 'number', inputmode: 'numeric' }); defLim.value = s.defaultLimit
    const perCall = el('input', { type: 'number', inputmode: 'numeric' }); perCall.value = s.perCallMax || 0
    const expOut = el('input', { type: 'number', inputmode: 'numeric' }); expOut.value = s.expectOut || 1500
    const prices = el('textarea')
    prices.value = s.prices.map(p => `${p.match} ${p.input} ${p.output}`).join('\n') +
      `\n기타 ${s.fallback.input} ${s.fallback.output}`

    root.append(el('details', { class: 'cb-card' },
      el('summary', {}, '환경 설정'),
      el('label', {}, '적용 환율 (원/미화 1달러)'), rate,
      el('label', {}, '기본 이용 한도 (원, 0 입력 시 무제한) — 개별 한도 미설정 채팅방에 적용'), defLim,
      el('label', {}, '1회 최대 이용금액 (원, 0 입력 시 미적용)'), perCall,
      el('label', {}, '예상 출력 토큰 수 (사전 산정용)'), expOut,
      el('label', {}, '요금표: 모델명 일부, 입력 단가, 출력 단가 (미화 달러/100만 토큰). "기타"는 요금표에 없는 모델에 적용'),
      prices,
      el('div', { class: 'cb-row', style: 'margin-top:8px' },
        el('button', {
          onclick: () => {
            const list = []
            let fallback = s.fallback
            for (const line of prices.value.split('\n')) {
              const [name, i, o] = line.trim().split(/\s+/)
              if (!name || isNaN(Number(i)) || isNaN(Number(o))) continue
              const entry = { input: Number(i), output: Number(o) }
              if (name === '기타') fallback = entry
              else list.push({ match: name, ...entry })
            }
            ctx.sendToBackend({
              type: 'settings',
              settings: {
                rate: Number(rate.value),
                defaultLimit: Number(defLim.value) || 0,
                perCallMax: Number(perCall.value) || 0,
                expectOut: Number(expOut.value) || 1500,
                prices: list,
                fallback
              }
            })
          }
        }, '설정 등록')
      )
    ))
  }

  const unsub = ctx.onBackendMessage(p => { if (p && p.type === 'state') { st = p; render() } })
  const unAct = tab.onActivate(() => ctx.sendToBackend({ type: 'get' }))
  render()
  ctx.sendToBackend({ type: 'get' })

  return () => { unsub(); unAct(); removeStyle(); tab.destroy() }
}
