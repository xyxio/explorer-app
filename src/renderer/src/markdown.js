// 轻量 Markdown 渲染器(自研,零依赖)
// 用途:侧边栏预览 .md 文件时把 Markdown 渲染成 HTML。
//
// 安全设计:所有文本先做 HTML 转义,再套我们自己生成的标签 —— 输出里
// 不会出现用户原文里的任何标签,所以 v-html 是安全的(没有 XSS 面)。
// 链接/图片的 URL 还要额外过一遍协议白名单(javascript:、data: 一律拒绝)。
//
// 支持:标题(# ~ ######)、Setext 标题、段落、无序/有序列表(含嵌套、
// 任务列表)、代码块(带语言标记)、行内代码、粗体、斜体、删除线、
// 引用块、水平线、表格、链接、图片、反斜杠转义。

const escapeHtml = s => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

// URL 归一化:只放行 http/https/mailto 和可解析的本地相对路径。
// 返回 null 表示不安全,调用方应退化成纯文本。
const resolveUrl = (raw, baseDir) => {
  const url = String(raw || '').trim()
  if (!url) return null
  if (/^(javascript|data|vbscript|file):/i.test(url)) {
    // file: 只允许指向本地盘(预览本机 md 里的本地图片),但要绝对化
    if (!/^file:\/\/\//i.test(url)) return null
    return url
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    // 其它带协议的:只允许 http/https/mailto
    if (!/^(https?|mailto):/i.test(url)) return null
    return url
  }
  // 相对路径:相对 md 文件所在目录拼成 file:// 绝对地址
  if (!baseDir) return null
  const parts = baseDir.split(/[\\/]/).filter(Boolean)
  for (const seg of url.split(/[\\/]/)) {
    if (!seg || seg === '.') continue
    if (seg === '..') { parts.pop(); continue }
    parts.push(seg)
  }
  const full = parts.join('/')
  return 'file:///' + encodeURI(full).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

// 行内解析:先摘出行内代码(内容单独存,最后才转义,避免二次转义),
// 再处理图片/链接/强调,最后还原行内代码。
const renderInline = (text, ctx) => {
  const PH = '\uE000' // 行内代码占位符(私用区字符,原文里不会出现)
const BR = '\uE001' // 换行占位符
  const codes = []
  let s = String(text == null ? '' : text)
    .replace(/\n/g, BR) // 段落内软换行先占位,转义后还原成 <br>
    .replace(/`([^`\n]+)`/g, (m, c) => {
      codes.push(c)
      return PH + (codes.length - 1) + PH
    })

  s = escapeHtml(s).split(BR).join('<br>')

  // 图片:![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, alt, url) => {
    const src = resolveUrl(url, ctx.baseDir)
    if (!src) return escapeHtml(alt)
    return '<img class="md-img" src="' + escapeHtml(src) + '" alt="' + escapeHtml(alt) + '" loading="lazy">'
  })

  // 链接:[文字](url)
  s = s.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, label, url) => {
    const href = resolveUrl(url, ctx.baseDir)
    // 协议不安全:只留文字,链接语法整个丢掉(免得把 javascript: 之类的原文露出来)
    if (!href) return '<span class="md-link-bad">' + label + '</span>'
    return '<a class="md-link" href="' + escapeHtml(href) + '" target="_blank" rel="noreferrer">' + label + '</a>'
  })

  // 强调:粗斜 / 粗 / 斜 / 删除线
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(?<![\w*])_([^_\n]+)_(?![\w_])/g, '<em>$1</em>')
  s = s.replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, '<em>$1</em>')
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')

  // 反斜杠转义
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')

  // 还原行内代码(内容只在这里转义一次)
  s = s.replace(new RegExp(PH + '(\\d+)' + PH, 'g'), (m, i) => '<code class="md-inline-code">' + escapeHtml(codes[Number(i)]) + '</code>')
  return s
}

const isTableSep = line => /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes('-')

// 收集一个列表(从 lines[i] 开始),返回 { html, next }
const parseList = (lines, i, ctx) => {
  let ordered = false
  let baseIndent = null
  const items = []
  while (i < lines.length) {
    const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (!m) break
    const indent = m[1].length
    const thisOrdered = /\d/.test(m[2])
    if (baseIndent === null) {
      baseIndent = indent
      ordered = thisOrdered
    } else if (indent < baseIndent) {
      break
    } else if (indent > baseIndent) {
      break // 更深的列表由上层项自己收集(见下方 content 收集逻辑)
    } else if (thisOrdered !== ordered) {
      break // 列表类型变了(ul 接 ol):结束当前列表,外层另起一个
    }
    const content = [m[3]]
    i++
    // 收集该项的正文:缩进更深的行、续行、空行(后面仍属于本项)
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        const nxt = lines[i + 1]
        if (nxt && (nxt.match(/^\s*([-*+]|\d+[.)])\s+/) || /^\s{2,}\S/.test(nxt))) {
          content.push('')
          i++
          continue
        }
        break
      }
      const indentHere = l.match(/^\s*/)[0].length
      const isItem = /^(\s*)([-*+]|\d+[.)])\s+/.test(l)
      if (indentHere > baseIndent) {
        content.push(l.slice(baseIndent + 2))
        i++
        continue
      }
      if (isItem) break
      if (indentHere < baseIndent) break
      content.push(l.trim())
      i++
    }
    items.push(content)
  }
  const tag = ordered ? 'ol' : 'ul'
  const html = items.map(content => {
    let body = content.join('\n')
    let task = ''
    const tm = body.match(/^\[([ xX])\]\s+([\s\S]*)$/)
    if (tm) {
      task = '<input type="checkbox" disabled' + (tm[1] === ' ' ? '' : ' checked') + '> '
      body = tm[2]
    }
    let inner = renderMarkdown(body, ctx)
    const single = inner.match(/^<p class="md-p">([\s\S]*)<\/p>$/)
    if (single) inner = single[1]
    return '<li>' + task + inner + '</li>'
  }).join('\n')
  return { html: '<' + tag + ' class="md-list">' + html + '</' + tag + '>', next: i }
}

// 判断这一行是不是"块级结构的开头"(段落收集时遇到它就停)
const isBlockStart = line => {
  if (!line.trim()) return true
  if (/^\s*(```+|~~~+)/.test(line)) return true
  if (/^\s*#{1,6}\s+/.test(line)) return true
  if (/^\s*>\s?/.test(line)) return true
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return true
  if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) return true
  return false
}

// 主入口:Markdown 文本 -> HTML 字符串
// opts.baseDir:md 文件所在目录(用来解析相对链接/图片),可省略
export const renderMarkdown = (src, opts = {}) => {
  const ctx = { baseDir: opts.baseDir || '' }
  const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) { i++; continue }

    // 代码块
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/)
    if (fence) {
      const marker = fence[1][0]
      const lang = fence[2] || ''
      const buf = []
      const closeRe = new RegExp('^\\s*' + marker + '{3,}\\s*$')
      i++
      while (i < lines.length && !closeRe.test(lines[i])) { buf.push(lines[i]); i++ }
      i++ // 跳过结束栅栏(没有也不影响)
      out.push('<pre class="md-code"' + (lang ? ' data-lang="' + escapeHtml(lang) + '"' : '') + '><code>' + escapeHtml(buf.join('\n')) + '</code></pre>')
      continue
    }

    // 水平线
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr class="md-hr">'); i++; continue }

    // ATX 标题
    const h = line.match(/^\s*(#{1,6})\s+(.*)$/)
    if (h) {
      const level = h[1].length
      out.push('<h' + level + ' class="md-h md-h' + level + '">' + renderInline(h[2].trim(), ctx) + '</h' + level + '>')
      i++
      continue
    }

    // 引用块
    if (/^\s*>\s?/.test(line)) {
      const buf = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      out.push('<blockquote class="md-quote">' + renderMarkdown(buf.join('\n'), ctx) + '</blockquote>')
      continue
    }

    // 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const splitRow = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
      const head = splitRow(line)
      const aligns = splitRow(lines[i + 1]).map(c => {
        const left = c.startsWith(':')
        const right = c.endsWith(':')
        if (left && right) return 'center'
        if (right) return 'right'
        if (left) return 'left'
        return ''
      })
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]))
        i++
      }
      const th = head.map((c, ci) => '<th' + (aligns[ci] ? ' style="text-align:' + aligns[ci] + '"' : '') + '>' + renderInline(c, ctx) + '</th>').join('')
      const tb = rows.map(r => '<tr>' + head.map((_, ci) => '<td' + (aligns[ci] ? ' style="text-align:' + aligns[ci] + '"' : '') + '>' + renderInline(r[ci] || '', ctx) + '</td>').join('') + '</tr>').join('')
      out.push('<div class="md-table-wrap"><table class="md-table"><thead><tr>' + th + '</tr></thead><tbody>' + tb + '</tbody></table></div>')
      continue
    }

    // 列表
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const r = parseList(lines, i, ctx)
      out.push(r.html)
      i = r.next
      continue
    }

    // 段落(Setext 标题:下一行是 === 或 ---)
    const buf = []
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !/^\s*=+\s*$/.test(lines[i])) {
      buf.push(lines[i])
      i++
    }
    if (i < lines.length) {
      const setext = lines[i].match(/^\s*(=+|-+)\s*$/)
      if (setext && buf.length && setext[1][0] === '=') {
        const level = setext[1][0] === '=' ? 1 : 2
        out.push('<h' + level + ' class="md-h md-h' + level + '">' + renderInline(buf.join(' ').trim(), ctx) + '</h' + level + '>')
        i++
        continue
      }
    }
    if (buf.length) out.push('<p class="md-p">' + renderInline(buf.join('\n'), ctx) + '</p>')
  }
  return out.join('\n')
}
