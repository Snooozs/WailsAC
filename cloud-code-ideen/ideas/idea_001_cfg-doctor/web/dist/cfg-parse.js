                          
                                           
              
              
                                                               
              
                                                
                 
                
             
 

                            
               
                                                                                      
                                                                             
                                                
                       
 

                         
                        
                                                                                          
                                                                 
                                                                                   
                                                          
 

/**
 * Splits one physical line into commands (`;` separates commands outside quotes) and tokens.
 * Assumption (not verified against the FXServer tokenizer): a line whose first non-blank
 * character is `#` or that starts with `//` is a comment; `#` or `//` preceded by whitespace
 * outside quotes starts a trailing comment.
 */
export function tokenizeLine(line        )                                                  {
  const commands             = []
  let tokens           = []
  let current = ''
  let hasToken = false
  let inQuote = false
  const flushToken = () => {
    if (hasToken) tokens.push(current)
    current = ''
    hasToken = false
  }
  const flushCommand = () => {
    flushToken()
    if (tokens.length) commands.push(tokens)
    tokens = []
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (inQuote) {
      if (c === '"') inQuote = false
      else if (c === '\\' && line[i + 1] === '"') {
        current += '"'
        i++
      } else current += c
      continue
    }
    const atTokenStart = !hasToken && current === ''
    if (c === '"') {
      inQuote = true
      hasToken = true
    } else if (c === ';') {
      flushCommand()
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flushToken()
    } else if ((c === '#' && atTokenStart) || (c === '/' && line[i + 1] === '/' && atTokenStart)) {
      break
    } else {
      current += c
      hasToken = true
    }
  }
  const unterminated = inQuote
  flushCommand()
  return { commands, unterminated }
}

export function parseCfg(text        , options               = {})            {
  const result            = { commands: [], unresolvedExecs: [], malformed: [] }
  const maxDepth = options.maxExecDepth ?? 8
  const seen = new Set        ()

  const walk = (source        , file        , depth        ) => {
    const lines = source.replace(/^﻿/, '').split('\n')
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]
      const { commands, unterminated } = tokenizeLine(raw)
      if (unterminated) result.malformed.push({ file, line: index + 1, raw: raw.trim() })
      for (const tokens of commands) {
        const rawName = tokens[0]
        const command             = {
          line: index + 1,
          file,
          name: rawName.toLowerCase(),
          rawName,
          args: tokens.slice(1),
          raw: raw.trim(),
        }
        result.commands.push(command)
        if (command.name === 'exec' && command.args[0]) {
          const target = command.args[0]
          const loaded = options.resolveExec?.(target, file)
          const key = `${file}->${target}`
          if (typeof loaded === 'string' && depth < maxDepth && !seen.has(key)) {
            seen.add(key)
            walk(loaded, target, depth + 1)
          } else {
            result.unresolvedExecs.push({ path: target, file, line: index + 1 })
          }
        }
      }
    }
  }

  walk(text, options.file ?? 'server.cfg', 0)
  return result
}
