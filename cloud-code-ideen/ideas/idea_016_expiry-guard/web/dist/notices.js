// Which license owner is told what, and when. The planner is a pure function of (licenses, now, what was already sent):
// run it from a job every few minutes, send what it returns, record the keys. It never sends one stage twice, never sends
// more than one notice per license per run (a job that was down for days sends the current stage, not the backlog), and
// never talks about a license that never ends, is banned, or ended long ago.
import { DAY_MS, formatEnd, parseInstant, plainServerName, stageOf } from './expiry.js'
                                                     

                         
             
                   
                    
                     
                   
              
                
 

                              
                                                                                            
                            
 

export const noticeKey = (licenseId        , endMs        , stage       ) => `${licenseId}|${endMs}|${stage}`

const ALL_STAGES          = [14, 7, 3, 1, 0]

export function planNotices(licenses               , now      , sent                               , options              = {})           {
  const window = (options.expiredWindowDays ?? 7) * DAY_MS
  const notices           = []
  for (const license of licenses) {
    if (license.isBanned || license.expiresAt === null) continue
    const end = parseInstant(license.expiresAt)
    if (end === null) continue
    const msLeft = end - now.getTime()
    const stage = stageOf(msLeft)
    if (stage === null) continue
    if (stage === 0 && -msLeft > window) continue
    // already told at this stage or at a more urgent one (a smaller number): nothing new to say
    if (ALL_STAGES.some((s) => s <= stage && sent.has(noticeKey(license.id, end, s)))) continue
    notices.push({ key: noticeKey(license.id, end, stage), licenseId: license.id, serverName: license.serverName, licenseType: license.licenseType, expiresAt: license.expiresAt, stage, msLeft })
  }
  return notices.sort((a, b) => a.stage - b.stage || a.msLeft - b.msLeft || (a.licenseId < b.licenseId ? -1 : 1))
}

// ---- what the owner reads

/** A server name made safe to quote in a chat message: plain text first (no controls, no direction overrides, cut
 * between code points), then no way to open a mention, a link or markdown. The cut comes before the escaping: cutting an
 * escaped name could leave half a surrogate pair or a lone backslash. */
export function safeServerName(name        )         {
  const plain = plainServerName(name, 'your server')
  return plain.replace(/[\\`*_~|>\[\]()<]/g, (c) => `\\${c}`).replace(/@/g, '@\u200b').replace(/https?:\/\//gi, (m) => m.replace('://', '\u200b://'))
}

                                 
               
                     
                                                                                               
                                                                                                                                     
 

const COLOR = { 14: 0xf5a623, 7: 0xf5a623, 3: 0xe5484d, 1: 0xe5484d, 0: 0xe5484d }         

export function renderNotice(notice        , options                                               = {})                 {
  const name = safeServerName(notice.serverName)
  const when = formatEnd(notice.expiresAt, options.viewerZone ?? 'UTC')
  const title = notice.stage === 0
    ? `The Wails license for ${name} has expired`
    : notice.stage === 1
      ? `The Wails license for ${name} ends within 24 hours`
      : `The Wails license for ${name} ends within ${notice.stage} days`
  const where = options.discordUrl ? ` (${options.discordUrl})` : ''
  const lines = notice.stage === 0
    ? [`It ended on ${when}. Wails no longer protects this server, and players were disconnected when it ended.`, `To bring it back, open a ticket in our Discord${where}.`]
    : [`It ends on ${when}.`, 'When it ends, Wails stops protecting this server and connected players are disconnected.', `To keep it running, open a ticket in our Discord${where} before then.`]
  const description = lines.join('\n\n')
  return { title, description, webhook: { content: '', allowed_mentions: { parse: [] }, embeds: [{ title, description, color: COLOR[notice.stage] }] } }
}

export const DIGEST_MAX_LINES = 15

/** One message for an owner whose several licenses are due in the same run. The trial campaign ends every trial at the same
 * moment and one person may hold three of them: three separate messages would be three pings for one fact. */
export function renderDigest(notices          , options                                               = {})                 {
  if (notices.length === 0) throw new Error('renderDigest needs at least one notice')
  if (notices.length === 1) return renderNotice(notices[0], options)
  const zone = options.viewerZone ?? 'UTC'
  const where = options.discordUrl ? ` (${options.discordUrl})` : ''
  const shown = notices.slice(0, DIGEST_MAX_LINES)
  const lines = shown.map((n) => `• **${safeServerName(n.serverName)}**: ${n.stage === 0 ? 'ended' : 'ends'} on ${formatEnd(n.expiresAt, zone)}`)
  if (notices.length > shown.length) lines.push(`…and ${notices.length - shown.length} more.`)
  const title = `${notices.length} of your Wails licenses need attention`
  const description = [
    lines.join('\n'),
    'When a license ends, Wails stops protecting that server and connected players are disconnected.',
    `To keep a server running or bring it back, open a ticket in our Discord${where}.`,
  ].join('\n\n')
  const urgent = notices.some((n) => n.stage <= 3)
  return { title, description, webhook: { content: '', allowed_mentions: { parse: [] }, embeds: [{ title, description, color: urgent ? COLOR[1] : COLOR[7] }] } }
}
