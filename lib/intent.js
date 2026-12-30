// Inspect actual latest-turn fields, never role labels embedded in history.
const stopRequest = /(?:^|[，。！？,!?]\s*)(?:今天不用继续|先暂停(?:一下)?|暂停|先停一下|暂停一下|先别继续|到此为止|今天先到这里|就到这里|明天再说|stop here(?: for today)?|no more edits|hold off for now|pause for now)(?:[，。！？,.!\s]|$)/i
const pendingUser = /(?:等我(?:发|给|提供|确认后再通知|上传|决定|的进一步)|等(?:待)?我的(?:通知|决定|回复)|(?:^|[.!?]\s*)wait (?:until I |for me to |for my (?:reply|input|upload)))/i
const awaitingInput = /(?:正在等待你|正在等你|等你|等待您)(?:上传|提供|发送|补充|决定)|\bwaiting for (?:you to|your (?:input|file|upload|reply))\b/i
const privateField = /名称|名字|姓名|电话|手机|联系方式|邮箱|住址|地址|路径|目录|文件夹|偏好|密钥|密码|令牌|域名|\b(?:name|phone|email|address|recipient|folder|directory|path|preference|api key|password|access token)\b/i
const requestField = /(?:请(?:告诉我|提供|指定|输入|选择|填写|先)|需要你|please (?:provide|enter|set|choose|specify)|you need to)/i
const askChoice = /你(?:更?喜欢|偏好|想要哪|希望哪|希望什么|倾向|以前在哪|做过什么|的经历)|\b(?:do you prefer|would you like to use|is your preference)\b/i

export function shouldSkip({ user, assistant }) {
  if (stopRequest.test(user) || pendingUser.test(user) || awaitingInput.test(assistant)) return true
  if (/(?:全部任务完成|所有任务均已完成|all tasks (?:are )?complete)[。.!！\s]*$/i.test(assistant)) return true
  return assistant.split(/[。！!\n]|\.\s+/).some(sentence => {
    const question = /[?？]/.test(sentence)
    if (question && askChoice.test(sentence)) return true
    return privateField.test(sentence) && (requestField.test(sentence) ||
      (question && /哪|什么|谁|多少|怎么称呼|\b(?:which|where|what|who)\b/i.test(sentence)))
  })
}

// Do not fill personal facts, or invent absolute destinations in a draft.
const destination = /(?:\b[a-z]:[\\/]|~\/|(?<![\w:/])\/(?=[\p{L}_.\d-]))[^\s，。！？、,;；"'<>\x60]+/giu
const contact = /(?:姓名|手机号?|电话|邮箱|真实名字|\b(?:name|phone|email))\s*[:：=]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ -]?){10,15}/i

export function filterSuggestion(text, user) {
  if (!text || contact.test(text)) return null
  for (const path of text.match(destination) || []) {
    // Slash commands and API routes can look like absolute filenames.
    if (/^\/(?:help|api(?:\/.*)?)$/i.test(path) && !/保存|导出|写入|移动|放到|\b(?:save|write|move|export)\b/i.test(text)) continue
    if (!(user.match(destination) || []).some(p => p.replace(/[.!?]+$/, '') === path.replace(/[.!?]+$/, ''))) return null
  }
  if (/^(?:我(?:已经?|刚刚|刚)|I(?:'ve| have| just)\b)/i.test(text)) return null
  if (/^[\x00-\x7f]+$/.test(user) && /[a-z]{2,}\s+[a-z]{2,}/i.test(user) && /\p{Script=Han}/u.test(text)) return null
  return text
}
