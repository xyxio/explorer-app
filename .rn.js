const http = require('node:http')
const getJSON = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let d = ''; r.on('data', c => d += c)
    r.on('end', () => { try { res(JSON.parse(d)) } catch (e) { rej(e) } })
  }).on('error', rej)
})
const main = async () => {
  const t = await getJSON('/json')
  const page = t.find(x => x.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0; const pending = new Map()
  ws.onmessage = m => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) } }
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  await new Promise(r => ws.onopen = r)
  const ev = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
    if (r.result?.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)
    return r.result?.result?.value
  }
  const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: o.button || 'left', buttons: o.buttons ?? (type === 'mouseMoved' ? 1 : 0), clickCount: 1, modifiers: o.modifiers || 0 })
  const clickAt = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await new Promise(r => setTimeout(r, 1000)) }
  const goTo = async p => {
    await ev(`document.querySelector('.path-crumbs')?.click(); 'ok'`)
    await new Promise(r => setTimeout(r, 400))
    await ev(`(()=>{const i=document.querySelector('.path-bar input');if(!i)return 'no';i.value='${p}';i.dispatchEvent(new Event('input',{bubbles:true}));return 'ok'})()`)
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await new Promise(r => setTimeout(r, 2500))
  }

  await send('Page.enable'); await send('Page.reload'); await new Promise(r => setTimeout(r, 6000))
  await goTo('D:\\\\DSH\\\\重命名测试')
  console.log('地址栏:', await ev(`JSON.stringify(Array.from(document.querySelectorAll('.crumb')).map(b=>b.textContent.trim()))`))
  console.log('列表:', await ev(`JSON.stringify(Array.from(document.querySelectorAll('.file-list .name-text')).map(e=>e.textContent))`))

  console.log('\n=== 右键文件 → 找"重命名" ===')
  const item = JSON.parse(await ev(`(()=>{const l=document.querySelector('.file-list li[data-path]');if(!l)return 'null';const r=l.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+80),y:Math.round(r.y+r.height/2)})})()`))
  if (!item) { console.log('列表为空'); ws.close(); return }
  await mouse('mousePressed', item.x, item.y, { button: 'right', buttons: 2 })
  await new Promise(r => setTimeout(r, 150))
  await mouse('mouseReleased', item.x, item.y, { button: 'right', buttons: 0 })
  await new Promise(r => setTimeout(r, 1200))
  console.log('菜单项:', await ev(`JSON.stringify(Array.from(document.querySelectorAll('.menu > .item')).map(i=>i.textContent.trim()))`))

  console.log('\n=== 点"重命名" ===')
  const rn = JSON.parse(await ev(`(()=>{const b=Array.from(document.querySelectorAll('.menu .item')).find(i=>i.textContent.trim()==='重命名');if(!b)return 'null';const r=b.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)})})()`))
  if (!rn) { console.log('找不到重命名'); ws.close(); return }
  await clickAt(rn.x, rn.y)
  console.log('  弹框:', await ev(`!!document.querySelector('.dialog')`))
  console.log('  标题:', await ev(`document.querySelector('.title')?.textContent`))
  console.log('  输入框:', await ev(`document.querySelector('.input')?.value`))

  ws.close()
}
main().catch(e => console.error('ERR:', e.message))
